import { beforeEach, describe, expect, test, vi } from 'vitest'
import { credentials, mfaOptions } from './fixtures/mfa'
import { mfa } from '../index'

/** 認証処理と外部との入出力を置き換えるモック */
const mocks = vi.hoisted(() => ({
  /** AWS CLI コマンドを実行する exec をモックする */
  exec: vi.fn<
    (command: string) => Promise<{ stdout: string; stderr: string }>
  >(),
  /** ユーザーの対話入力を受け取る consola.prompt をモックする */
  prompt: vi.fn(),
}))

vi.mock('../utils', () => ({ exec: mocks.exec }))
vi.mock('consola', () => ({ consola: { prompt: mocks.prompt } }))

/** AWS CLI がプロファイル一覧と一時認証情報を返し、設定の保存に成功する */
const mockSuccessfulAuthentication = () => {
  mocks.exec
    .mockResolvedValueOnce({ stdout: 'example\n', stderr: '' })
    .mockResolvedValueOnce({ stdout: JSON.stringify(credentials), stderr: '' })
    .mockResolvedValue({ stdout: '', stderr: '' })
}

// ----------------------------------------
// mfa
// ----------------------------------------
describe('mfa', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  test('認証に成功すると、MFA 用のプロファイル名と有効期限が返る', async () => {
    // 準備
    mockSuccessfulAuthentication()

    // 実行
    const result = await mfa(mfaOptions)

    // 検証
    expect(result).toEqual({
      profile: 'example-mfa',
      expiration: '2026-01-01T12:00:00Z',
    })
  })

  test('認証に成功すると、一時認証情報が MFA 用のプロファイルに保存される', async () => {
    // 準備
    mockSuccessfulAuthentication()

    // 実行
    await mfa(mfaOptions)

    // 検証
    expect(mocks.exec).toHaveBeenCalledWith(
      'aws configure set aws_access_key_id "example-access-key" --profile "example-mfa"',
    )
    expect(mocks.exec).toHaveBeenCalledWith(
      'aws configure set aws_secret_access_key "example-secret-key" --profile "example-mfa"',
    )
    expect(mocks.exec).toHaveBeenCalledWith(
      'aws configure set aws_session_token "example-session-token" --profile "example-mfa"',
    )
  })

  test('指定したプロファイルが存在しない場合、STS を呼び出す前にエラーになる', async () => {
    // 準備
    mocks.exec.mockResolvedValueOnce({ stdout: 'other\n', stderr: '' })

    // 実行・検証
    await expect(mfa(mfaOptions)).rejects.toThrow(
      'Specified profile not found.',
    )
    expect(mocks.exec).not.toHaveBeenCalledWith(
      expect.stringMatching(/^aws sts /),
    )
  })

  test('一時認証情報にセッショントークンがない場合、設定が保存されずエラーになる', async () => {
    // 準備
    mocks.exec
      .mockResolvedValueOnce({ stdout: 'example\n', stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify({ ...credentials, SessionToken: undefined }),
        stderr: '',
      })

    // 実行・検証
    await expect(mfa(mfaOptions)).rejects.toThrow(
      'Failed to get temporary credentials.',
    )
    expect(mocks.exec).not.toHaveBeenCalledWith(
      expect.stringMatching(/^aws configure set /),
    )
  })

  test.each([
    {
      label: 'リージョン',
      option: 'region',
      setting: 'region',
      input: 'ap-northeast-1',
    },
    {
      label: 'MFA シリアル番号',
      option: 'serialNumber',
      setting: 'mfa_serial',
      input: 'arn:aws:iam::123456789012:mfa/example',
    },
  ] as const)(
    '未設定の$labelを入力すると、元のプロファイルに保存される',
    async ({ option, setting, input }) => {
      // 準備
      mocks.exec
        .mockResolvedValueOnce({ stdout: 'example\n', stderr: '' })
        .mockRejectedValueOnce(new Error('Setting not found.'))
        .mockResolvedValueOnce({ stdout: '', stderr: '' })
        .mockResolvedValueOnce({
          stdout: JSON.stringify(credentials),
          stderr: '',
        })
        .mockResolvedValue({ stdout: '', stderr: '' })
      mocks.prompt.mockResolvedValueOnce(input)

      // 実行
      await mfa({ ...mfaOptions, [option]: '' })

      // 検証
      expect(mocks.exec).toHaveBeenCalledWith(
        `aws configure set ${setting} "${input}" --profile "example"`,
      )
    },
  )

  test('先頭がゼロの MFA コードを入力すると、ゼロを保持したまま STS に渡される', async () => {
    // 準備
    mockSuccessfulAuthentication()
    mocks.prompt.mockResolvedValueOnce('012345')

    // 実行
    await mfa({ ...mfaOptions, code: '' })

    // 検証
    expect(mocks.exec).toHaveBeenCalledWith(
      expect.stringMatching(
        /^aws sts get-session-token .*--token-code "012345"/,
      ),
    )
  })

  test('桁数が足りない MFA コードを入力すると、STS を呼び出す前にエラーになる', async () => {
    // 準備
    mocks.exec.mockResolvedValueOnce({ stdout: 'example\n', stderr: '' })
    mocks.prompt.mockResolvedValueOnce('12345')

    // 実行・検証
    await expect(mfa({ ...mfaOptions, code: '' })).rejects.toThrow(
      'Invalid MFA code.',
    )
    expect(mocks.exec).not.toHaveBeenCalledWith(
      expect.stringMatching(/^aws sts /),
    )
  })
})
