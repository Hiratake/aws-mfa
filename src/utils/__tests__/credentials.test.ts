import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFile,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { updateCredentials } from '../credentials'

const mocks = vi.hoisted(() => ({
  /** 認証情報ファイルの置き換えだけを失敗させるためのモック */
  rename: vi.fn<typeof import('node:fs/promises').rename>(),
}))

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  rename: mocks.rename,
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
    await rm(directory, { recursive: true, force: true })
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
    const module = new URL('../credentials.ts', import.meta.url).href
    const script = `
      import { appendFile } from 'node:fs/promises'
      import { once } from 'node:events'
      import { updateCredentials } from ${JSON.stringify(module)}
      const role = process.argv[1]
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
})
