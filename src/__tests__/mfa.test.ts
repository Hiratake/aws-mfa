import { readFile } from 'node:fs/promises'
import { beforeEach, describe, expect, test, vi } from 'vitest'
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
  /** 前回の保存を復旧する処理をモックする */
  recoverProfileFiles: vi.fn<() => Promise<void>>(),
  /** 作業用ファイルへの認証情報の書き込みをモックする */
  writeProfileCredentials: vi.fn(),
  /** 作業用の認証情報ファイルを使う更新処理をモックする */
  updateCredentials:
    vi.fn<
      (update: (env: NodeJS.ProcessEnv) => Promise<void>) => Promise<boolean>
    >(),
  /** 作業用の設定ファイルを使う更新処理をモックする */
  updateProfileConfig:
    vi.fn<
      (update: (env: NodeJS.ProcessEnv) => Promise<void>) => Promise<void>
    >(),
  /** ユーザーの対話入力を受け取る consola.prompt をモックする */
  prompt: vi.fn(),
}))

vi.mock('../utils/aws-cli', () => ({ exec: mocks.exec }))
vi.mock('../utils/credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/credentials')>()),
  checkProfileFilesReadable: mocks.checkProfileFilesReadable,
  recoverProfileFiles: mocks.recoverProfileFiles,
  updateCredentials: mocks.updateCredentials,
  updateProfileConfig: mocks.updateProfileConfig,
}))
vi.mock('../utils/credentials-file', () => ({
  writeProfileCredentials: mocks.writeProfileCredentials,
}))
vi.mock('consola', () => ({ consola: { prompt: mocks.prompt } }))
vi.mock('node:tty', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:tty')>()),
  isatty: () => true,
}))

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
    mocks.updateCredentials.mockImplementation(async (update) => {
      await update({ AWS_SHARED_CREDENTIALS_FILE: 'staged-credentials' })
      return false
    })
    mocks.updateProfileConfig.mockImplementation((update) =>
      update({ AWS_CONFIG_FILE: 'staged-config' }),
    )
  })

  test('復旧できない場合、AWS CLI と入力を呼ばずに終了する', async () => {
    // 準備
    const failure = new Error('Failed to recover AWS profile files.')
    mocks.recoverProfileFiles.mockRejectedValueOnce(failure)

    // 実行・検証
    await expect(mfa(mfaOptions)).rejects.toBe(failure)
    expect(mocks.exec).not.toHaveBeenCalled()
    expect(mocks.prompt).not.toHaveBeenCalled()
    expect(mocks.updateCredentials).not.toHaveBeenCalled()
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
      {
        allowStderr: true,
        env: { AWS_SHARED_CREDENTIALS_FILE: 'staged-credentials' },
      },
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
    expect(mocks.writeProfileCredentials).toHaveBeenCalledExactlyOnceWith(
      'staged-credentials',
      'example-mfa',
      {
        aws_access_key_id: credentials.AccessKeyId,
        aws_secret_access_key: credentials.SecretAccessKey,
        aws_session_token: credentials.SessionToken,
      },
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

  test.each([
    { label: '一覧が空の場合', profiles: '' },
    { label: 'MFA 用プロファイルしかない場合', profiles: 'example-mfa\n' },
  ])('$label、設定の案内が表示されるエラーになる', async ({ profiles }) => {
    // 準備
    mocks.exec.mockResolvedValueOnce(profiles)
    // 実行・検証
    await expect(
      mfa({
        ...mfaOptions,
        profile: '',
        region: '',
        serialNumber: '',
        code: '',
      }),
    ).rejects.toThrow('No eligible AWS profiles found. Run aws configure')
    expect(mocks.prompt).not.toHaveBeenCalled()
    expect(mocks.exec).toHaveBeenCalledExactlyOnceWith([
      'configure',
      'list-profiles',
    ])
    expect(mocks.checkProfileFilesReadable).not.toHaveBeenCalled()
    expect(mocks.updateCredentials).not.toHaveBeenCalled()
  })

  test('プロファイルの選択をキャンセルすると、認証処理に進む前に終了する', async () => {
    // 準備
    mocks.exec.mockResolvedValueOnce('example\n')
    mocks.prompt.mockResolvedValueOnce(undefined)
    // 実行・検証
    await expect(
      mfa({
        ...mfaOptions,
        profile: '',
        region: '',
        serialNumber: '',
        code: '',
      }),
    ).rejects.toThrow('Profile selection cancelled.')
    expect(mocks.prompt).toHaveBeenCalledExactlyOnceWith('Select a profile', {
      type: 'select',
      options: ['example'],
      cancel: 'undefined',
    })
    expect(mocks.exec).toHaveBeenCalledExactlyOnceWith([
      'configure',
      'list-profiles',
    ])
    expect(mocks.checkProfileFilesReadable).not.toHaveBeenCalled()
    expect(mocks.updateCredentials).not.toHaveBeenCalled()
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
      expect(mocks.exec).toHaveBeenCalledWith(lookupCommand, undefined)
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
        .mockResolvedValueOnce('')
        .mockResolvedValueOnce(JSON.stringify(credentials))
        .mockResolvedValue('')
      mocks.prompt.mockResolvedValueOnce(input)
      // 実行
      await mfa({ ...mfaOptions, [option]: '' })

      // 検証
      expect(mocks.prompt).toHaveBeenCalledOnce()
      expect(mocks.exec).toHaveBeenCalledWith(
        ['configure', 'set', setting, input, '--profile', 'example'],
        { env: { AWS_CONFIG_FILE: 'staged-config' } },
      )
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

  test.each(
    ['引数', '対話', '保存済み設定'].flatMap((source) =>
      [mfaOptions.serialNumber, 'GAHT12345678'].map((serialNumber) => ({
        source,
        serialNumber,
      })),
    ),
  )(
    '$source の有効な MFA 入力は空白を除き先頭のゼロを保持して STS に渡される',
    async ({ source, serialNumber }) => {
      // 準備
      const input = `  ${serialNumber}\t`
      const code = ' 012345\t'
      mocks.exec.mockResolvedValueOnce('example\n')
      if (source === '保存済み設定')
        mocks.exec.mockResolvedValueOnce(`${input}\n`)
      if (source === '対話') {
        mocks.exec
          .mockResolvedValueOnce('')
          .mockResolvedValueOnce('')
          .mockResolvedValueOnce('')
        mocks.prompt.mockResolvedValueOnce(input).mockResolvedValueOnce(code)
      }
      mocks.exec
        .mockImplementationOnce(async (args) => {
          const argument = args[args.indexOf('--token-code') + 1]
          expect(argument).toMatch(/^file:\/\//)
          expect(await readFile(argument.slice('file://'.length), 'utf8')).toBe(
            '012345',
          )
          return JSON.stringify(credentials)
        })
        .mockResolvedValue('')
      // 実行
      await mfa({
        ...mfaOptions,
        serialNumber: source === '引数' ? input : '',
        code: source === '対話' ? '' : code,
      })
      // 検証
      expect(mocks.exec).toHaveBeenCalledWith(
        expect.arrayContaining([
          'sts',
          'get-session-token',
          '--serial-number',
          serialNumber,
          '--token-code',
          expect.stringMatching(/^file:\/\//),
        ]),
      )
      if (source === '対話')
        expect(mocks.exec).toHaveBeenCalledWith(
          [
            'configure',
            'set',
            'mfa_serial',
            serialNumber,
            '--profile',
            'example',
          ],
          { env: { AWS_CONFIG_FILE: 'staged-config' } },
        )
    },
  )

  test.each([
    ['引数', 'code', '12a45'],
    ['引数', 'serialNumber', 'GAHT 12345678'],
    ['保存済み設定', 'serialNumber', 'short123'],
    ['対話', 'code', '12345'],
    ['対話', 'serialNumber', '*'.repeat(10)],
  ] as const)(
    '%s の不正な %s は入力値を表示せず保存前に拒否される',
    async (source, field, input) => {
      // 準備
      mocks.exec.mockResolvedValueOnce('example\n').mockResolvedValueOnce('')
      if (field === 'serialNumber' && source !== '引数')
        mocks.exec.mockResolvedValueOnce(source === '保存済み設定' ? input : '')
      if (source === '対話')
        mocks.prompt
          .mockResolvedValueOnce('ap-northeast-1')
          .mockResolvedValueOnce(input)
      // 実行・検証
      await expect(
        mfa({
          ...mfaOptions,
          region: '',
          [field]: source === '引数' ? input : '',
        }),
      ).rejects.toHaveProperty(
        'message',
        field === 'code' ? 'Invalid MFA code.' : 'Invalid MFA serial number.',
      )
      expect(
        mocks.exec.mock.calls.every(
          ([args]) => args[0] === 'configure' && args[1] !== 'set',
        ),
      ).toBe(true)
      expect(mocks.updateCredentials).not.toHaveBeenCalled()
    },
  )
})
