import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFile,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { recoverProfileFiles, updateCredentials } from '../credentials'

const mocks = vi.hoisted(() => ({
  /** 認証情報ファイルの置き換えだけを失敗させるためのモック */
  rename: vi.fn<typeof import('node:fs/promises').rename>(),
  /** 復旧記録の片付けを中断するためのモック */
  rm: vi.fn<typeof import('node:fs/promises').rm>(),
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rename: mocks.rename,
  rm: mocks.rm,
}))

/** 更新前の架空の認証情報 */
const original = '[existing]\naws_access_key_id = example-existing-key\n'

/** 子プロセスが途中で終了した場合も待機を打ち切る */
const receiveMessage = (child: ReturnType<typeof spawn>) =>
  Promise.race([
    once(child, 'message').then(([message]) => message),
    once(child, 'exit').then(([code, signal]) => {
      throw new Error(
        `Child exited before reporting its state: ${code ?? signal}`,
      )
    }),
  ])

// ----------------------------------------
// updateCredentials
// ----------------------------------------
describe('updateCredentials', () => {
  /** AWS CLI の実際のファイルから隔離した作業ディレクトリ */
  let directory: string
  /** 更新対象の認証情報ファイル */
  let credentialsFile: string

  beforeEach(async () => {
    vi.resetAllMocks()
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises',
      )
    mocks.rename.mockImplementation(fs.rename)
    mocks.rm.mockImplementation(fs.rm)
    directory = await realpath(
      await mkdtemp(join(tmpdir(), 'aws-mfa-credentials-')),
    )
    credentialsFile = join(directory, 'credentials')
    vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', credentialsFile)
    vi.stubEnv('AWS_CONFIG_FILE', join(directory, 'config'))
    await writeFile(credentialsFile, original)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  })

  test('保存後の片付けが中断しても、外部変更を保持して回収を再試行できる', async () => {
    // 準備
    const config = join(directory, 'config')
    const savedConfig = '[profile example-mfa]\noutput = json\n'
    const savedCredentials = original + '# saved\n'
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises',
      )
    let blocked = 'journal'
    mocks.rm.mockImplementation(async (path, options) => {
      if (basename(String(path)) === blocked) throw new Error('Cleanup failed.')
      await fs.rm(path, options)
    })

    // 実行・検証
    await expect(
      updateCredentials(async (env) => {
        assert(env.AWS_CONFIG_FILE && env.AWS_SHARED_CREDENTIALS_FILE)
        await writeFile(env.AWS_CONFIG_FILE, savedConfig)
        await writeFile(env.AWS_SHARED_CREDENTIALS_FILE, savedCredentials)
      }),
    ).resolves.toBe(true)
    expect(await readFile(config, 'utf8')).toBe(savedConfig)
    expect(await readFile(credentialsFile, 'utf8')).toBe(savedCredentials)

    const externalConfig = savedConfig + '# external edit\n'
    await writeFile(config, externalConfig)
    // 認証情報が更新前と同じ内容に戻っても、設定の復元は行わない。
    await writeFile(credentialsFile, original)
    blocked = 'original'
    await expect(recoverProfileFiles()).rejects.toThrow(
      'Failed to recover AWS profile files.',
    )
    expect(await readFile(config, 'utf8')).toBe(externalConfig)
    expect(await readFile(credentialsFile, 'utf8')).toBe(original)
    expect(await readdir(directory)).toContain('config.aws-mfa.recovery')

    blocked = ''
    await expect(recoverProfileFiles()).resolves.toBeUndefined()
    expect(await readdir(directory)).not.toContain('config.aws-mfa.recovery')
    expect(await readdir(directory)).not.toContain(
      'credentials.aws-mfa.recovery',
    )
    expect(await readdir(directory)).not.toContain(
      'credentials.aws-mfa.staging',
    )
    expect(await readFile(config, 'utf8')).toBe(externalConfig)
    expect(await readFile(credentialsFile, 'utf8')).toBe(original)
  })

  test('保存完了を記録できなくても、反映済みのファイルを保持して回収される', async () => {
    // 準備
    const config = join(directory, 'config')
    const { rename } =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises',
      )
    let journalWrites = 0
    mocks.rename.mockImplementation(async (from, to) => {
      if (basename(String(to)) === 'journal' && ++journalWrites === 2)
        throw new Error('Failed to record completion.')
      await rename(from, to)
    })

    // 実行・検証
    await expect(
      updateCredentials(async (env) => {
        assert(env.AWS_CONFIG_FILE && env.AWS_SHARED_CREDENTIALS_FILE)
        await writeFile(
          env.AWS_CONFIG_FILE,
          '[profile example-mfa]\noutput = json\n',
        )
        await appendFile(env.AWS_SHARED_CREDENTIALS_FILE, '# saved\n')
      }),
    ).resolves.toBe(true)
    await expect(recoverProfileFiles()).resolves.toBeUndefined()
    expect(await readFile(config, 'utf8')).toBe(
      '[profile example-mfa]\noutput = json\n',
    )
    expect(await readFile(credentialsFile, 'utf8')).toBe(original + '# saved\n')
    await expect(stat(`${config}.aws-mfa.recovery`)).rejects.toHaveProperty(
      'code',
      'ENOENT',
    )
  })

  test('置き換えに失敗すると、元のファイルが保持されて再試行できる', async () => {
    // 準備
    const replacement =
      '[replacement]\naws_access_key_id = example-replacement-key\n'
    // 実行・検証
    await expect(
      updateCredentials(async ({ AWS_SHARED_CREDENTIALS_FILE: staged }) => {
        assert(staged)
        await writeFile(staged, replacement)
        // 作業用ファイルが失われると、認証情報を反映できない
        await unlink(staged)
      }),
    ).rejects.toThrow('Failed to save temporary credentials.')
    expect(await readFile(credentialsFile, 'utf8')).toBe(original)

    await updateCredentials(async ({ AWS_SHARED_CREDENTIALS_FILE: staged }) => {
      assert(staged)
      await writeFile(staged, replacement)
    })
    expect(await readFile(credentialsFile, 'utf8')).toBe(replacement)
  })

  test.each([
    { state: '存在していた', exists: true },
    { state: '存在していなかった', exists: false },
  ])(
    '認証情報の rename に失敗すると、設定ファイルが $state 状態に戻る',
    async ({ exists }) => {
      // 準備
      const configFile = join(directory, 'config')
      const originalCredentials = `[example-mfa]
aws_access_key_id = example-old-key
aws_secret_access_key = example-old-secret
aws_session_token = example-old-token

${original}`
      const originalConfig = `[profile example-mfa]
region = ap-northeast-1
output = text

[profile other]
# ほかのプロファイルの設定
region = us-east-1
`
      const updatedConfig = originalConfig
        .replace('ap-northeast-1', 'ap-northeast-3')
        .replace('output = text', 'output = json')
      await writeFile(credentialsFile, originalCredentials)
      if (exists) await writeFile(configFile, originalConfig, { mode: 0o640 })
      const originalMode = exists ? (await stat(configFile)).mode : undefined
      const fs =
        await vi.importActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        )
      const failure = new Error('Example credentials rename failure.')
      mocks.rename.mockImplementation(async (from, to) => {
        if (to === credentialsFile) {
          expect(await readFile(configFile, 'utf8')).toBe(updatedConfig)
          throw failure
        }
        await fs.rename(from, to)
      })

      // 実行・検証
      await expect(
        updateCredentials(async (env) => {
          assert(env.AWS_CONFIG_FILE)
          assert(env.AWS_SHARED_CREDENTIALS_FILE)
          await writeFile(env.AWS_CONFIG_FILE, updatedConfig)
          await writeFile(
            env.AWS_SHARED_CREDENTIALS_FILE,
            originalCredentials.replace('example-old-key', 'example-new-key'),
          )
        }),
      ).rejects.toHaveProperty('cause', failure)
      expect(await readFile(credentialsFile, 'utf8')).toBe(originalCredentials)
      if (exists) {
        expect(await readFile(configFile, 'utf8')).toBe(originalConfig)
        expect((await stat(configFile)).mode).toBe(originalMode)
      } else {
        await expect(stat(configFile)).rejects.toHaveProperty('code', 'ENOENT')
      }
    },
  )

  test('復元前に外部で設定が変更されると、その変更が保持される', async () => {
    // 準備
    const configFile = join(directory, 'config')
    const externalConfig = '[profile other]\nregion = us-east-1\n'
    await writeFile(configFile, '[profile example-mfa]\noutput = text\n')
    const fs =
      await vi.importActual<typeof import('node:fs/promises')>(
        'node:fs/promises',
      )
    mocks.rename.mockImplementation(async (from, to) => {
      if (to === credentialsFile) {
        await writeFile(configFile, externalConfig)
        throw new Error('Example credentials rename failure.')
      }
      await fs.rename(from, to)
    })

    // 実行・検証
    await expect(
      updateCredentials(async (env) => {
        assert(env.AWS_CONFIG_FILE)
        assert(env.AWS_SHARED_CREDENTIALS_FILE)
        await writeFile(
          env.AWS_CONFIG_FILE,
          '[profile example-mfa]\noutput = json\n',
        )
        await appendFile(
          env.AWS_SHARED_CREDENTIALS_FILE,
          '[example-mfa]\naws_access_key_id = example-new-key\n',
        )
      }),
    ).rejects.toThrow(
      'The AWS config file changed before it could be restored.',
    )
    expect(await readFile(configFile, 'utf8')).toBe(externalConfig)
  })

  test.each([
    { state: '設定が元に戻る', missing: false, external: false },
    {
      state: '元から存在しない設定が削除される',
      missing: true,
      external: false,
    },
    {
      state: '外部で変更された設定が保持される',
      missing: false,
      external: true,
    },
  ])(
    '認証情報の置き換え前に競合すると、$state',
    async ({ missing, external }) => {
      // 準備
      const config = join(directory, 'config')
      const before = '[profile existing]\noutput = text\n'
      const outside = '[profile other]\noutput = table\n'
      if (!missing) await writeFile(config, before)
      const externalCredentials = original + '# external update\n'
      const { rename } =
        await vi.importActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        )
      mocks.rename.mockImplementation(async (from, to) => {
        await rename(from, to)
        if (to !== config || basename(String(from)) !== 'profile') return
        await writeFile(credentialsFile, externalCredentials)
        if (external) await writeFile(config, outside)
      })

      // 実行・検証
      await expect(
        updateCredentials(async (env) => {
          assert(env.AWS_CONFIG_FILE && env.AWS_SHARED_CREDENTIALS_FILE)
          await writeFile(
            env.AWS_CONFIG_FILE,
            '[profile existing]\noutput = json\n',
          )
          await appendFile(env.AWS_SHARED_CREDENTIALS_FILE, '# staged update\n')
        }),
      ).rejects.toThrow(
        external
          ? 'The recovery journal was retained.'
          : 'AWS credentials file was modified before replacement.',
      )
      expect(await readFile(credentialsFile, 'utf8')).toBe(externalCredentials)
      if (missing)
        await expect(stat(config)).rejects.toHaveProperty('code', 'ENOENT')
      else
        expect(await readFile(config, 'utf8')).toBe(external ? outside : before)
      const references = (await readdir(directory)).filter((file) =>
        file.endsWith('.aws-mfa.recovery'),
      )
      expect(references).toHaveLength(external ? 2 : 0)
    },
  )

  test('同じファイルを同時に更新すると、両方の変更が保持される', async () => {
    // 準備
    const profiles = [
      '[first]\naws_access_key_id = example-first-key\n',
      '[second]\naws_access_key_id = example-second-key\n',
    ]
    // 実行
    await Promise.all(
      profiles.map((profile) =>
        updateCredentials(async ({ AWS_SHARED_CREDENTIALS_FILE: staged }) => {
          assert(staged)
          // もう一方の更新が進行中のロックに到達できるようにする
          await setTimeout(75)
          await appendFile(staged, profile)
        }),
      ),
    )
    // 検証
    const saved = await readFile(credentialsFile, 'utf8')
    expect(saved.split(/(?=^\[)/m).sort()).toEqual(
      [original, ...profiles].sort(),
    )
  })

  test('先行プロセスの強制終了後は、後続プロセスが既存の認証情報を保持して保存できる', async () => {
    // 準備
    const config = join(directory, 'config')
    const originalConfig = '[profile existing]\noutput = json\n'
    await writeFile(config, originalConfig)
    const unregistered = await mkdtemp(join(directory, '.aws-mfa-'))
    await writeFile(join(unregistered, 'profile'), 'unregistered')
    const module = new URL('../credentials.ts', import.meta.url).href
    const script = `
      import { appendFile } from 'node:fs/promises'
      import { once } from 'node:events'
      import { recoverProfileFiles, updateCredentials } from ${JSON.stringify(module)}
      const role = process.argv[1]
      if (role === 'recovery') {
        await recoverProfileFiles()
        process.exit(0)
      }
      const save = () => updateCredentials(async (env) => {
        const file = env.AWS_SHARED_CREDENTIALS_FILE
        await appendFile(file, '[' + role + ']\\naws_access_key_id = example-new-key\\n')
        await appendFile(env.AWS_CONFIG_FILE, '[profile ' + role + ']\\noutput = json\\n')
        process.send({ staged: file, config: env.AWS_CONFIG_FILE })
        if (role === 'holder') await once(process, 'message')
      })
      try {
        await save()
      } catch (error) {
        process.send({ blocked: error.message })
        await once(process, 'message')
        await save()
      }
    `
    const start = (role: string) =>
      spawn(process.execPath, ['--input-type=module', '--eval', script, role], {
        env: {
          AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
          AWS_CONFIG_FILE: config,
          SystemRoot: process.env.SystemRoot,
        },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      })
    const holder = start('holder')
    const children = [holder]
    try {
      // 実行
      const held = await receiveMessage(holder)
      expect(held).toHaveProperty('staged', expect.any(String))
      const assertStartupRecovery = async () => {
        const recovery = start('recovery')
        children.push(recovery)
        expect(await once(recovery, 'exit')).toEqual([0, null])
      }
      await assertStartupRecovery()
      expect(await readFile(held.staged, 'utf8')).toContain('[holder]')
      expect(await readFile(held.config, 'utf8')).toContain('[profile holder]')
      await expect(stat(`${config}.aws-mfa.recovery`)).rejects.toHaveProperty(
        'code',
        'ENOENT',
      )
      const follower = start('follower')
      children.push(follower)
      expect(await receiveMessage(follower)).toEqual({
        blocked: 'AWS profile files are locked by another process.',
      })
      expect(await readFile(credentialsFile, 'utf8')).toBe(original)
      expect(await readFile(config, 'utf8')).toBe(originalConfig)

      const holderExit = once(holder, 'exit')
      expect(holder.kill('SIGKILL')).toBe(true)
      await holderExit
      await assertStartupRecovery()
      for (const path of [
        held.staged,
        held.config,
        `${config}.aws-mfa.staging`,
        `${credentialsFile}.aws-mfa.staging`,
      ])
        await expect(stat(path)).rejects.toHaveProperty('code', 'ENOENT')
      expect(await readFile(join(unregistered, 'profile'), 'utf8')).toBe(
        'unregistered',
      )
      expect(await readFile(config, 'utf8')).toBe(originalConfig)
      expect(await readFile(credentialsFile, 'utf8')).toBe(original)
      const resumed = receiveMessage(follower)
      const followerExit = once(follower, 'exit')
      follower.send('retry')

      // 検証
      const saved = await resumed
      expect(saved).toHaveProperty('staged', expect.any(String))
      expect(saved.staged).not.toBe(held.staged)
      expect(saved.config).not.toBe(held.config)
      expect(await followerExit).toEqual([0, null])
      expect(await readFile(credentialsFile, 'utf8')).toBe(
        original + '[follower]\naws_access_key_id = example-new-key\n',
      )
      expect(await readFile(config, 'utf8')).toBe(
        originalConfig + '[profile follower]\noutput = json\n',
      )
    } finally {
      for (const child of children) {
        if (child.exitCode !== null || child.signalCode !== null) continue
        const exit = once(child, 'exit')
        if (child.kill('SIGKILL')) await exit
      }
    }
  }, 10000)

  test.each([
    {
      expected:
        '復旧記録の作成中は、元のファイルが保持されて作業用ファイルが片付く',
      publishing: true,
    },
    { expected: '設定の反映直後は、元の設定と認証情報が保持される' },
    {
      expected: '両ファイルの反映直後は、反映済みの設定と認証情報が保持される',
      committed: true,
    },
    {
      expected: '設定ファイルがもともと存在しなければ、復旧時に削除される',
      missing: true,
    },
    {
      expected:
        '強制終了後に外部で設定が変更されると、現在のファイルと復旧記録が保持される',
      external: true,
    },
    {
      expected: '認証情報側だけを指定しても、元の組み合わせで復旧される',
      shared: 'credentials',
    },
    {
      expected: '設定側だけを指定しても、元の組み合わせで復旧される',
      shared: 'config',
    },
    {
      expected: '競合の記録直後に強制終了すると、次回起動で設定が復元される',
      rollback: 'before',
    },
    {
      expected: '設定の復元直後に強制終了すると、次回起動で復旧記録が片付く',
      rollback: 'after',
    },
  ])(
    '$expected',
    async ({ publishing, committed, missing, external, shared, rollback }) => {
      // 準備
      const config = join(directory, 'config')
      const before = '[profile existing]\noutput = text\n'
      const after = '[profile existing]\noutput = json\n'
      const externalConfig = '[profile other]\nregion = us-east-1\n'
      const updated =
        original + '[example-mfa]\naws_access_key_id = example-new-key\n'
      const externalCredentials = original + '# external update\n'
      if (!missing) await writeFile(config, before, { mode: 0o640 })
      const mode = missing ? undefined : (await stat(config)).mode
      const module = new URL('../credentials.ts', import.meta.url).href
      const env = {
        AWS_CONFIG_FILE: config,
        AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
        SystemRoot: process.env.SystemRoot,
      }
      const stopAt = publishing
        ? `${config}.aws-mfa.recovery`
        : committed
          ? credentialsFile
          : config
      const writer = spawn(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
      import fs from 'node:fs/promises'
      import { syncBuiltinESMExports } from 'node:module'
      import { basename } from 'node:path'
      const rename = fs.rename
      const [stopAt, rollback] = process.argv.slice(1)
      let configApplied = false
      fs.rename = async (from, to) => {
        await rename(from, to)
        if (rollback && to === stopAt && basename(from) === 'profile') {
          await fs.writeFile(process.env.AWS_SHARED_CREDENTIALS_FILE, ${JSON.stringify(externalCredentials)})
          configApplied = true
        }
        if ((!rollback && to === stopAt) || (configApplied && (
          rollback === 'before' ? basename(to) === 'journal' : basename(from) === 'original'
        ))) {
          process.send('renamed')
          await new Promise((resolve) => process.once('message', resolve))
        }
      }
      syncBuiltinESMExports()
      const { updateCredentials } = await import(${JSON.stringify(module)})
      await updateCredentials(async (env) => {
        await fs.writeFile(env.AWS_CONFIG_FILE, ${JSON.stringify(after)})
        await fs.writeFile(env.AWS_SHARED_CREDENTIALS_FILE, ${JSON.stringify(updated)})
      })
    `,
          stopAt,
          rollback ?? '',
        ],
        {
          env,
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        },
      )
      try {
        expect(await receiveMessage(writer)).toBe('renamed')
        expect(await readFile(config, 'utf8')).toBe(
          publishing || rollback === 'after' ? before : after,
        )
        expect(await readFile(credentialsFile, 'utf8')).toBe(
          rollback ? externalCredentials : committed ? updated : original,
        )
      } finally {
        if (writer.exitCode === null && writer.signalCode === null) {
          const exited = once(writer, 'exit')
          expect(writer.kill('SIGKILL')).toBe(true)
          await exited
        }
      }
      if (external) await writeFile(config, externalConfig)
      const other = join(directory, 'other')

      // 実行
      const next = spawn(
        process.execPath,
        [
          '--input-type=module',
          '--eval',
          `
      import { recoverProfileFiles } from ${JSON.stringify(module)}
      try {
        await recoverProfileFiles()
        await recoverProfileFiles()
        process.send('recovered')
      } catch (error) {
        process.send(error.message)
        process.exitCode = 1
      }
    `,
        ],
        {
          env: {
            ...env,
            AWS_CONFIG_FILE: shared === 'credentials' ? other : config,
            AWS_SHARED_CREDENTIALS_FILE:
              shared === 'config' ? other : credentialsFile,
          },
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
          timeout: 5000,
        },
      )
      const exit = once(next, 'exit')
      const message = await receiveMessage(next)

      // 検証
      expect(await exit, String(message)).toEqual([external ? 1 : 0, null])
      expect(message).toBe(
        external
          ? 'The AWS config file changed before it could be restored. The recovery journal was retained.'
          : 'recovered',
      )
      expect(await readFile(credentialsFile, 'utf8')).toBe(
        rollback ? externalCredentials : committed ? updated : original,
      )
      if (missing) {
        await expect(stat(config)).rejects.toHaveProperty('code', 'ENOENT')
      } else {
        expect(await readFile(config, 'utf8')).toBe(
          external ? externalConfig : committed ? after : before,
        )
        expect((await stat(config)).mode).toBe(mode)
      }
      const files = await readdir(directory)
      const recoveryFiles = files.filter(
        (file) =>
          file.endsWith('.aws-mfa.recovery') ||
          file.endsWith('.aws-mfa.staging') ||
          file.startsWith('.aws-mfa-'),
      )
      expect(recoveryFiles).toHaveLength(external ? 6 : 0)
      await expect(stat(other)).rejects.toHaveProperty('code', 'ENOENT')
    },
    10000,
  )
})
