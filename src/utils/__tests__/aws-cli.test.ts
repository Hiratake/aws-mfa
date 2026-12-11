import { beforeEach, describe, expect, test, vi } from 'vitest'
import { exec } from '../aws-cli'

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
})
