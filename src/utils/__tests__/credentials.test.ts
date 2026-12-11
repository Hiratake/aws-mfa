import assert from 'node:assert/strict'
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
})
