import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  appendFile,
  mkdtemp,
  readFile,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { updateCredentials } from '../credentials'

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
    directory = await mkdtemp(join(tmpdir(), 'aws-mfa-credentials-'))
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
        // 置き換えの直前に作業用ファイルを消し、rename を失敗させる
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
