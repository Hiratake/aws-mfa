import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { exec } from '../aws-cli'
import { withMfaCodeFile } from '../mfa-code-file'

const mocks = vi.hoisted(() => ({
  /** 子プロセス実行の Promise 版をモックする */
  execFile: vi.fn<() => Promise<{ stdout: string; stderr: string }>>(),
}))

vi.mock('node:child_process', () => ({
  execFile: Object.assign(() => {}, {
    [Symbol.for('nodejs.util.promisify.custom')]: mocks.execFile,
  }),
}))

// ----------------------------------------
// exec
// ----------------------------------------
describe('exec', () => {
  beforeEach(() => vi.resetAllMocks())

  test('設定取得が終了コード1で出力なしの場合、未登録として扱われる', async () => {
    // 準備
    mocks.execFile.mockRejectedValueOnce(
      Object.assign(new Error(), {
        code: 1,
        stdout: '',
        stderr: '',
      }),
    )
    // 実行・検証
    await expect(exec(['configure', 'get', 'region'])).resolves.toBe('')
  })

  test('設定取得が終了コード1で標準エラーを返す場合、読み取りエラーになる', async () => {
    // 準備
    mocks.execFile.mockRejectedValueOnce(
      Object.assign(new Error(), {
        code: 1,
        stdout: '',
        stderr: 'example-private-diagnostic',
      }),
    )
    // 実行・検証
    await expect(exec(['configure', 'get', 'region'])).rejects.toHaveProperty(
      'message',
      'aws configure get region failed (exit code 1).',
    )
  })

  test('STS の実行エラーが先に届いても、子プロセスが閉じるまでコードファイルが保持される', async () => {
    // 準備
    const directory = await mkdtemp(join(tmpdir(), 'aws-mfa-sts-test-'))
    for (const key of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(key, directory)
    const code = '012345'
    const child = new EventEmitter()
    const command = Promise.withResolvers<{ stdout: string; stderr: string }>()
    const started = Promise.withResolvers<string>()
    mocks.execFile.mockReturnValueOnce(
      Object.assign(command.promise, { child }),
    )
    let settled = false

    // 実行
    const running = withMfaCodeFile(code, (file) => {
      started.resolve(file)
      return exec([
        'sts',
        'get-session-token',
        '--token-code',
        `file://${file}`,
      ]).finally(() => {
        settled = true
      })
    })
    const result = running.catch((error: unknown) => error)
    try {
      const file = await Promise.race([started.promise, running])
      command.reject(
        Object.assign(new Error(`Example STS failure: ${code}`), {
          code: 42,
          stderr: code,
        }),
      )
      // 拒否を処理するマイクロタスクが終わっても、close は通知しない。
      await setImmediate()

      // 検証
      expect(settled).toBe(false)
      await expect(readFile(file, 'utf8')).resolves.toBe('012345')
      child.emit('close', 42, null)
      const error = await result
      expect(error).toHaveProperty(
        'message',
        'aws sts get-session-token failed (exit code 42).',
      )
      expect(String(error)).not.toContain(code)
      await expect(stat(dirname(file))).rejects.toHaveProperty('code', 'ENOENT')
    } finally {
      child.emit('close', 42, null)
      await result
      vi.unstubAllEnvs()
      await rm(directory, { recursive: true, force: true, maxRetries: 3 })
    }
  })
})
