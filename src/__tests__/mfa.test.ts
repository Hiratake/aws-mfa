import type { MFAInput, MFAOptions, MFAReturn } from '../index'
import { beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest'
import { credentials, mfaOptions, profileSettings } from './fixtures/mfa'
import { mfa } from '../index'

/** 認証処理と外部との入出力を置き換えるモック */
const mocks = vi.hoisted(() => ({
  /** AWS CLI コマンドを実行する exec をモックする */
  exec: vi.fn<
    (
      args: string[],
      options?: { allowStderr: boolean; env: NodeJS.ProcessEnv },
    ) => Promise<string>
  >(),
  /** プロファイルファイルの読み取り可否をモックする */
  checkProfileFilesReadable: vi.fn<() => Promise<void>>(),
  /** 作業用の認証情報ファイルを使う更新処理をモックする */
  updateCredentials:
    vi.fn<
      (update: (env: NodeJS.ProcessEnv) => Promise<void>) => Promise<void>
    >(),
  /** ユーザーの対話入力を受け取る consola.prompt をモックする */
  prompt: vi.fn(),
}))

vi.mock('../utils/aws-cli', () => ({ exec: mocks.exec }))
vi.mock('../utils/credentials', () => ({
  checkProfileFilesReadable: mocks.checkProfileFilesReadable,
  updateCredentials: mocks.updateCredentials,
}))
vi.mock('consola', () => ({ consola: { prompt: mocks.prompt } }))

/** AWS CLI がプロファイル一覧と一時認証情報を返し、設定の保存に成功する */
const mockSuccessfulAuthentication = (profiles = 'example\n') => {
  mocks.exec
    .mockResolvedValueOnce(profiles)
    .mockResolvedValueOnce(JSON.stringify(credentials))
    .mockResolvedValue('')
}

// ----------------------------------------
// mfa
// ----------------------------------------
describe('mfa', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.checkProfileFilesReadable.mockResolvedValue(undefined)
    mocks.updateCredentials.mockImplementation((update) => update({}))
  })

  test.each([
    { label: 'LF', newline: '\n' },
    { label: 'CRLF', newline: '\r\n' },
  ])(
    'プロファイル一覧が $label 区切りでも、指定したプロファイルで認証できる',
    async ({ newline }) => {
      // 準備
      mockSuccessfulAuthentication(
        `other${newline}${mfaOptions.profile}${newline}`,
      )
      // 実行
      const result = await mfa(mfaOptions)
      // 検証
      expect(result).toEqual({
        profile: 'example-mfa',
        expiration: '2026-01-01T12:00:00Z',
      })
    },
  )

  test.each([
    { label: '項目を省略した場合', options: {} },
    {
      label: '空文字と quiet を指定した場合',
      options: { profile: '', serialNumber: '', code: '', quiet: true },
    },
  ] satisfies { label: string; options: MFAInput }[])(
    '$label、プロファイルの選択と MFA コード入力で認証できる',
    async ({ options }) => {
      // 準備
      const { profile, region, serialNumber } = mfaOptions
      mocks.exec
        .mockResolvedValueOnce(`${profile}\n`)
        .mockResolvedValueOnce(`${region}\n`)
        .mockResolvedValueOnce(`${serialNumber}\n`)
        .mockResolvedValueOnce(JSON.stringify(credentials))
        .mockResolvedValue('')
      mocks.prompt
        .mockResolvedValueOnce(profile)
        .mockResolvedValueOnce('012345')
      // 実行
      const result = await mfa(options)
      // 検証
      expectTypeOf<MFAOptions>().toEqualTypeOf<{
        profile: string
        region?: string
        serialNumber: string
        code: string
        quiet: boolean
      }>()
      expectTypeOf(result).toEqualTypeOf<MFAReturn>()
      expect(mocks.prompt.mock.calls.map(([message]) => message)).toEqual([
        'Select a profile',
        'Enter your MFA code',
      ])
      expect(mocks.exec).toHaveBeenCalledWith(
        expect.arrayContaining([
          'sts',
          'get-session-token',
          '--profile',
          profile,
          '--serial-number',
          serialNumber,
          '--token-code',
          '012345',
        ]),
      )
      expect(result.profile).toBe('example-mfa')
    },
  )

  test('リージョンを明示すると、STS と保存先の両方に適用される', async () => {
    // 準備
    mockSuccessfulAuthentication()
    // 実行
    await mfa(mfaOptions)
    // 検証
    expect(mocks.exec).toHaveBeenCalledWith(
      expect.arrayContaining([
        'sts',
        'get-session-token',
        '--region',
        mfaOptions.region,
      ]),
    )
    expect(mocks.exec).toHaveBeenCalledWith(
      [
        'configure',
        'set',
        'region',
        mfaOptions.region,
        '--profile',
        'example-mfa',
      ],
      { allowStderr: true, env: {} },
    )
  })

  test('リージョンを省略すると、リージョン引数なしで STS が呼び出される', async () => {
    // 準備
    const { profile, serialNumber, code, quiet } = mfaOptions
    mocks.exec
      .mockResolvedValueOnce('example\n')
      .mockResolvedValueOnce('ap-northeast-3\n')
      .mockResolvedValueOnce(JSON.stringify(credentials))
      .mockResolvedValue('')
    // 実行
    await mfa({ profile, serialNumber, code, quiet })
    // 検証
    const stsCall = mocks.exec.mock.calls.find(([args]) => args[0] === 'sts')
    expect(stsCall?.[0]).toEqual(
      expect.arrayContaining(['sts', 'get-session-token']),
    )
    expect(stsCall?.[0]).not.toContain('--region')
  })

  test('認証に成功すると、一時認証情報が MFA 用のプロファイルに保存される', async () => {
    // 準備
    mockSuccessfulAuthentication()
    // 実行
    await mfa(mfaOptions)
    // 検証
    expect(mocks.exec).toHaveBeenCalledWith(
      [
        'configure',
        'set',
        'aws_access_key_id',
        'example-access-key',
        '--profile',
        'example-mfa',
      ],
      { allowStderr: true, env: {} },
    )
    expect(mocks.exec).toHaveBeenCalledWith(
      [
        'configure',
        'set',
        'aws_secret_access_key',
        'example-secret-key',
        '--profile',
        'example-mfa',
      ],
      { allowStderr: true, env: {} },
    )
    expect(mocks.exec).toHaveBeenCalledWith(
      [
        'configure',
        'set',
        'aws_session_token',
        'example-session-token',
        '--profile',
        'example-mfa',
      ],
      { allowStderr: true, env: {} },
    )
  })

  test('指定したプロファイルが存在しない場合、STS を呼び出す前にエラーになる', async () => {
    // 準備
    mocks.exec.mockResolvedValueOnce('other\n')
    // 実行・検証
    await expect(mfa(mfaOptions)).rejects.toThrow(
      'Specified profile not found.',
    )
    expect(mocks.exec).not.toHaveBeenCalledWith(
      expect.arrayContaining(['sts', 'get-session-token']),
    )
  })

  test('一時認証情報にセッショントークンがない場合、設定が保存されずエラーになる', async () => {
    // 準備
    mocks.exec
      .mockResolvedValueOnce('example\n')
      .mockResolvedValueOnce(
        JSON.stringify({ ...credentials, SessionToken: undefined }),
      )
    // 実行・検証
    await expect(mfa(mfaOptions)).rejects.toThrow(
      'Failed to get temporary credentials.',
    )
    expect(mocks.exec).not.toHaveBeenCalledWith(
      expect.arrayContaining(['configure', 'set']),
    )
  })

  test.each(profileSettings)(
    '$labelが設定済みの場合、対話入力なしで設定値が使われる',
    async ({ option, input, lookupCommand, expectedArguments }) => {
      // 準備
      mocks.exec
        .mockResolvedValueOnce('example\n')
        .mockResolvedValueOnce(`${input}\n`)
        .mockResolvedValueOnce(JSON.stringify(credentials))
        .mockResolvedValue('')
      // 実行
      await mfa({ ...mfaOptions, [option]: '' })
      // 検証
      expect(mocks.prompt).not.toHaveBeenCalled()
      expect(mocks.exec).toHaveBeenCalledWith(lookupCommand)
      expect(mocks.exec.mock.calls.map(([args]) => args)).toContainEqual(
        expect.arrayContaining([...expectedArguments]),
      )
    },
  )

  test.each(
    profileSettings.flatMap((setting) => [
      { ...setting, state: '未登録', output: '' },
      { ...setting, state: '空欄', output: ' \t\n' },
    ]),
  )(
    '$labelが$stateの場合、入力した値が元のプロファイルに保存される',
    async ({ option, setting, input, output }) => {
      // 準備
      mocks.exec
        .mockResolvedValueOnce('example\n')
        .mockResolvedValueOnce(output)
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce(JSON.stringify(credentials))
        .mockResolvedValue('')
      mocks.prompt.mockResolvedValueOnce(input)
      // 実行
      await mfa({ ...mfaOptions, [option]: '' })

      // 検証
      expect(mocks.prompt).toHaveBeenCalledOnce()
      expect(mocks.exec).toHaveBeenCalledWith([
        'configure',
        'set',
        setting,
        input,
        '--profile',
        'example',
      ])
    },
  )

  test.each(profileSettings)(
    '無効な$labelを入力すると、設定が保存されずエラーになる',
    async ({ option, invalidInput, validationError }) => {
      // 準備
      mocks.exec.mockResolvedValueOnce('example\n').mockResolvedValueOnce('')
      mocks.prompt.mockResolvedValueOnce(invalidInput)
      // 実行・検証
      await expect(mfa({ ...mfaOptions, [option]: '' })).rejects.toThrow(
        validationError,
      )
      expect(mocks.exec).not.toHaveBeenCalledWith(
        expect.arrayContaining(['configure', 'set']),
      )
    },
  )

  test.each(profileSettings)(
    '$labelの保存に失敗すると、STS を呼び出す前にエラーになる',
    async ({ option, input }) => {
      // 準備
      mocks.exec
        .mockResolvedValueOnce('example\n')
        .mockResolvedValueOnce('')
        .mockRejectedValueOnce(new Error('aws configure set failed.'))
      mocks.prompt.mockResolvedValueOnce(input)
      // 実行・検証
      await expect(mfa({ ...mfaOptions, [option]: '' })).rejects.toThrow(
        'aws configure set failed.',
      )
      expect(mocks.exec).not.toHaveBeenCalledWith(
        expect.arrayContaining(['sts', 'get-session-token']),
      )
    },
  )

  test('リージョンが未登録でも、MFA シリアル番号の読み取りに失敗すると入力も保存も行われずエラーになる', async () => {
    // 準備
    const error = new Error(
      'aws configure get mfa_serial failed (exit code 1).',
    )
    mocks.exec
      .mockResolvedValueOnce('example\n')
      .mockResolvedValueOnce('')
      .mockRejectedValueOnce(error)
    // 実行・検証
    await expect(
      mfa({ ...mfaOptions, region: '', serialNumber: '' }),
    ).rejects.toBe(error)
    expect(mocks.prompt).not.toHaveBeenCalled()
    expect(mocks.exec).toHaveBeenCalledTimes(3)
    expect(mocks.updateCredentials).not.toHaveBeenCalled()
  })

  test('先頭がゼロの MFA コードを入力すると、ゼロを保持したまま STS に渡される', async () => {
    // 準備
    mockSuccessfulAuthentication()
    mocks.prompt.mockResolvedValueOnce('012345')
    // 実行
    await mfa({ ...mfaOptions, code: '' })
    // 検証
    expect(mocks.exec).toHaveBeenCalledWith(
      expect.arrayContaining([
        'sts',
        'get-session-token',
        '--token-code',
        '012345',
      ]),
    )
  })

  test('桁数が足りない MFA コードを入力すると、STS を呼び出す前にエラーになる', async () => {
    // 準備
    mocks.exec.mockResolvedValueOnce('example\n')
    mocks.prompt.mockResolvedValueOnce('12345')
    // 実行・検証
    await expect(mfa({ ...mfaOptions, code: '' })).rejects.toThrow(
      'Invalid MFA code.',
    )
    expect(mocks.exec).not.toHaveBeenCalledWith(
      expect.arrayContaining(['sts', 'get-session-token']),
    )
  })
})
