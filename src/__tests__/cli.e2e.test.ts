import { spawn } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'tsdown'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { credentials, mfaOptions } from './fixtures/mfa'

/** 更新対象の前後に別プロファイルがある認証情報ファイル */
const originalCredentials = `[example]
aws_access_key_id = source-key

[example-mfa]
aws_access_key_id = old-access-key
AWS_SECRET_ACCESS_KEY : old-secret-key
aws_session_token = old-session-token
  old-token-continuation

[other]
# 維持される設定
aws_access_key_id = other-key
`

/** 元のプロファイルと更新対象外のプロファイルの設定 */
const sourceConfig = `[profile example]
region = ap-northeast-3
output = table
`
const otherConfig = `[profile other]
# 維持される設定
region = us-east-1
output = yaml
role_arn = arn:aws:iam::123456789012:role/other-profile
`

/** 更新対象にも保持すべき別の設定がある場合の設定ファイル */
const originalConfig = `${sourceConfig}
[profile example-mfa]
region = us-west-2
output = text
cli_pager =

${otherConfig}`

/** 代替 aws を使って、ビルド済み CLI を独立したプロセスで起動する */
const runCli = async (
  entry: string,
  {
    failure,
    quiet = false,
    profile = mfaOptions.profile,
    availableProfiles,
    region = mfaOptions.region,
    code = mfaOptions.code,
    serialNumber = mfaOptions.serialNumber,
    initialCredentials = originalCredentials,
    initialConfig = originalConfig,
  }: {
    failure?: 'sts' | 'save' | 'destination-read' | 'cleanup'
    quiet?: boolean
    profile?: string
    availableProfiles?: string
    region?: string
    code?: string
    serialNumber?: string
    initialCredentials?: string
    initialConfig?: string
  } = {},
) => {
  /** AWS コマンドと設定ファイルを隔離する一時ディレクトリ */
  const directory = mkdtempSync(join(tmpdir(), 'aws-mfa-cli-'))

  try {
    const tempDirectory = join(directory, 'temporary files')
    mkdirSync(tempDirectory)
    const credentialsFile = join(directory, 'credentials')
    writeFileSync(credentialsFile, initialCredentials, { mode: 0o600 })
    const configFile = join(directory, 'config')
    writeFileSync(configFile, initialConfig, { mode: 0o600 })
    /** 代替 aws の実行スクリプト */
    const fakeAws = readFileSync(
      new URL('./fixtures/fake-aws.mjs', import.meta.url),
    )
    if (process.platform === 'win32') {
      // シェルを使わず起動できるように Node.js を代替 aws の実行ファイルにする
      copyFileSync(process.execPath, join(directory, 'aws.exe'))
      writeFileSync(join(directory, 'aws.mjs'), fakeAws)
      writeFileSync(join(directory, 'configure'), "require('./aws.mjs')")
      writeFileSync(join(directory, 'sts'), "require('./aws.mjs')")
    } else {
      writeFileSync(join(directory, 'aws'), fakeAws, { mode: 0o755 })
    }

    const preload = join(directory, 'cleanup-failure.mjs')
    if (failure === 'cleanup') {
      writeFileSync(
        preload,
        `
        import fs from 'node:fs/promises'
        import { syncBuiltinESMExports } from 'node:module'
        import { basename } from 'node:path'
        const rm = fs.rm
        fs.rm = async (path, options) => {
          if (basename(path) === 'journal') throw new Error('Cleanup failed.')
          await rm(path, options)
        }
        syncBuiltinESMExports()
      `,
      )
    }

    /** ビルド済み CLI の子プロセス */
    const child = spawn(
      process.execPath,
      [
        ...(failure === 'cleanup'
          ? ['--import', pathToFileURL(preload).href]
          : []),
        entry,
        ...(quiet ? ['--quiet'] : []),
        ...(profile ? ['--profile', profile] : []),
        ...(region ? ['--region', region] : []),
        ...(serialNumber ? ['--serialNumber', serialNumber] : []),
        ...(code ? ['--code', code] : []),
      ],
      {
        cwd: directory,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
        env: {
          PATH: [directory, dirname(process.execPath)].join(delimiter),
          SystemRoot: process.env.SystemRoot,
          TEMP: tempDirectory,
          TMP: tempDirectory,
          TMPDIR: tempDirectory,
          AWS_CONFIG_FILE: configFile,
          AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
          AWS_MFA_TEST_PROFILE: availableProfiles,
          AWS_MFA_TEST_CREDENTIALS: JSON.stringify(credentials),
          AWS_MFA_TEST_FAILURE: failure,
        },
      },
    )

    /** CLI の標準出力 */
    let stdout = ''
    /** CLI の標準エラー出力 */
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', (output: string) => {
      stdout += output
    })
    child.stderr.setEncoding('utf8').on('data', (output: string) => {
      stderr += output
    })

    /** 出力の読み取りが完了した時点の終了コード */
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    const stsCallFile = join(directory, 'sts-called')
    const stsCalled = existsSync(stsCallFile)
    const codeFile = stsCalled
      ? readFileSync(join(directory, 'sts-code-file'), 'utf8')
      : undefined
    const failedConfigFile = join(directory, 'config-before-output-failure')
    return {
      status,
      stdout,
      stderr,
      stsCalled,
      codeDirectoryExists: codeFile && existsSync(dirname(codeFile)),
      stsMfaArgs: stsCalled
        ? readFileSync(join(directory, 'sts-mfa-args'), 'utf8')
        : undefined,
      settingsWritten: existsSync(join(directory, 'settings-written')),
      stsRegionArgs: stsCalled ? readFileSync(stsCallFile, 'utf8') : undefined,
      savedCredentials: readFileSync(credentialsFile, 'utf8'),
      savedConfig: readFileSync(configFile, 'utf8'),
      configBeforeOutputFailure: existsSync(failedConfigFile)
        ? readFileSync(failedConfigFile, 'utf8')
        : undefined,
    }
  } finally {
    // Windows では子プロセスの終了直後に一時ディレクトリの削除が失敗することがある
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

// ----------------------------------------
// aws-mfa
// ----------------------------------------
describe('aws-mfa', () => {
  /** パッケージの依存関係を解決できる場所に作成したビルド出力先 */
  let buildDirectory: string

  beforeAll(async () => {
    /** tsdown 設定とソースがあるリポジトリのルート */
    const root = fileURLToPath(new URL('../../', import.meta.url))
    buildDirectory = mkdtempSync(join(root, 'node_modules', '.aws-mfa-e2e-'))
    await build({ cwd: root, config: true, outDir: buildDirectory })
  })

  afterAll(() => {
    if (buildDirectory) {
      rmSync(buildDirectory, { recursive: true, force: true })
    }
  })

  test.each([false, true])(
    '回収の延期を通常表示だけで案内する（quiet: %s）',
    async (quiet) => {
      // 実行
      const result = await runCli(join(buildDirectory, 'cli.mjs'), {
        failure: 'cleanup',
        quiet,
      })

      // 検証
      expect(result.status).toBe(0)
      expect(result.savedCredentials).toContain(credentials.AccessKeyId)
      expect(result.savedConfig).toContain('output = json')
      expect(
        (result.stdout + result.stderr).includes(
          'AWS profile recovery file cleanup was deferred until the next run.',
        ),
      ).toBe(!quiet)
    },
  )

  test('前後に空白のある MFA 引数でも認証でき、quiet では成功メッセージが非表示になる', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, {
      quiet: true,
      code: ' 012345 ',
      serialNumber: ' GAHT12345678 ',
    })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.stsCalled).toBe(true)
    expect(result.stsMfaArgs).toBe(JSON.stringify(['GAHT12345678', '012345']))
    expect(result.codeDirectoryExists).toBe(false)
    expect(result.stdout + result.stderr).not.toContain(
      'Authentication successful.',
    )
  })

  test('quiet オプションを指定して認証に失敗すると、終了コードが 1 になる', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, { failure: 'sts', quiet: true })
    // 検証
    expect(result.stsCalled, result.stderr).toBe(true)
    expect(result.status).toBe(1)
  })

  test('選択候補がない場合は、AWS プロファイルの設定が案内される', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, { profile: '', availableProfiles: '' })
    // 検証
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'No eligible AWS profiles found. Run aws configure',
    )
    expect(result.stdout).not.toContain('Select a profile')
    expect(result.stsCalled).toBe(false)
  })

  test.each([
    { flags: '--profile', options: { profile: '' } },
    { flags: '--code', options: { code: '', quiet: true } },
    {
      flags: '--region, --serialNumber, --code',
      options: {
        region: '',
        serialNumber: '',
        code: '',
        initialConfig: '[profile example]\noutput = table\n',
      },
    },
  ])(
    '対話端末がない場合は $flags を案内して終了する',
    async ({ flags, options }) => {
      // 実行
      const result = await runCli(join(buildDirectory, 'cli.mjs'), options)
      // 検証
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(`Specify ${flags}.`)
      expect(result.stsCalled || result.settingsWritten).toBe(false)
      expect(result.savedConfig).toBe(options.initialConfig ?? originalConfig)
      expect(result.savedCredentials).toBe(originalCredentials)
    },
  )

  test('必要な値がそろっていれば、対話端末がなくても保存される', async () => {
    // 準備
    const initialConfig = originalConfig.replace(
      'output = table',
      `output = table\nmfa_serial = ${mfaOptions.serialNumber}`,
    )
    // 実行
    const result = await runCli(join(buildDirectory, 'cli.mjs'), {
      initialConfig,
      region: '',
      serialNumber: '',
    })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.stsMfaArgs).toBe(
      JSON.stringify([mfaOptions.serialNumber, mfaOptions.code]),
    )
    expect(result.savedConfig).toBe(
      initialConfig
        .replace('region = us-west-2', 'region = ap-northeast-3')
        .replace('output = text', 'output = json'),
    )
    expect(result.savedCredentials).toContain(
      `aws_session_token = ${credentials.SessionToken}`,
    )
  })

  test.each([
    {
      label:
        '明示したリージョンが STS に渡され、既存の保存先の設定が更新される',
      region: mfaOptions.region,
      expected: `--region ${mfaOptions.region}`,
      initialConfig: originalConfig,
      expectedConfig: originalConfig
        .replace('region = us-west-2', `region = ${mfaOptions.region}`)
        .replace('output = text', 'output = json'),
    },
    {
      label:
        'リージョンを省略すると、STS には指定せず元のリージョンで保存先の設定が追加される',
      region: '',
      expected: '',
      initialConfig: `${sourceConfig}\n${otherConfig}`,
      expectedConfig: `${sourceConfig}
${otherConfig}
[profile example-mfa]
region = ap-northeast-3
output = json
`,
    },
  ])('$label', async ({ region, expected, initialConfig, expectedConfig }) => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, { region, initialConfig })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.stsRegionArgs).toBe(expected)
    expect(result.savedConfig).toBe(expectedConfig)
  })

  test('CRLF の認証情報を更新すると、他のプロファイルと改行が保持される', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    const initialCredentials = originalCredentials.replaceAll('\n', '\r\n')
    // 実行
    const result = await runCli(entry, { initialCredentials })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.savedCredentials).toBe(
      initialCredentials
        .replace('old-access-key', credentials.AccessKeyId)
        .replace('old-secret-key', credentials.SecretAccessKey)
        .replace(
          'old-session-token\r\n  old-token-continuation',
          credentials.SessionToken,
        ),
    )
  })

  test('保存先が未登録の場合、一時認証情報のプロファイルが追加される', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    const initialCredentials = '[example]\naws_access_key_id = source-key'
    // 実行
    const result = await runCli(entry, {
      initialCredentials,
      initialConfig: `${sourceConfig}\n${otherConfig}`,
    })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.savedCredentials).toBe(`${initialCredentials}
[example-mfa]
aws_access_key_id = ${credentials.AccessKeyId}
aws_secret_access_key = ${credentials.SecretAccessKey}
aws_session_token = ${credentials.SessionToken}
`)
  })

  test('作業用ファイルの出力形式の書き込みに失敗すると、元の設定と認証情報が保持される', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, { failure: 'save' })
    // 検証
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Failed to save temporary credentials.')
    expect(result.configBeforeOutputFailure).toBe(
      originalConfig.replace(
        'region = us-west-2',
        `region = ${mfaOptions.region}`,
      ),
    )
    expect(result.savedConfig).toBe(originalConfig)
    expect(result.savedCredentials).toBe(originalCredentials)
  })

  test.each([
    {
      setting: 'role_arn',
      value: 'arn:aws:iam::123456789012:role/example-role',
    },
    { setting: 'role_arn', value: '' },
    { setting: 'web_identity_token_file', value: '/example/token' },
    { setting: 'sso_account_id', value: '123456789012' },
    { setting: 'sso_role_name', value: 'example-sso-role' },
  ])(
    '保存先に $setting があると、両ファイルが保持される',
    async ({ setting, value }) => {
      // 準備
      const initialConfig = originalConfig.replace(
        'cli_pager =',
        `cli_pager =\n${setting} = ${value}`,
      )
      // 実行
      const result = await runCli(join(buildDirectory, 'cli.mjs'), {
        initialConfig,
      })
      // 検証
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(
        `profile "example-mfa": ${setting} is configured`,
      )
      if (value) expect(result.stdout + result.stderr).not.toContain(value)
      expect(result.settingsWritten).toBe(false)
      expect(result.savedConfig).toBe(initialConfig)
      expect(result.savedCredentials).toBe(originalCredentials)
    },
  )

  test('保存先の設定の読み取りに失敗すると、両ファイルが保持される', async () => {
    // 実行
    const result = await runCli(join(buildDirectory, 'cli.mjs'), {
      failure: 'destination-read',
    })
    // 検証
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'aws configure get role_arn failed (exit code 1).',
    )
    expect(result.stdout + result.stderr).not.toContain('example-setting-value')
    expect(result.settingsWritten).toBe(false)
    expect(result.savedConfig).toBe(originalConfig)
    expect(result.savedCredentials).toBe(originalCredentials)
  })

  test.each([
    {
      failure: 'sts',
      message: 'aws sts get-session-token failed (exit code 42).',
    },
    { failure: 'save', message: 'Failed to save temporary credentials.' },
  ] as const)(
    '$failure 処理が失敗すると、出力に MFA コードと一時認証情報が含まれない',
    async ({ failure, message }) => {
      // 準備
      const entry = join(buildDirectory, 'cli.mjs')
      // 実行
      const result = await runCli(entry, { failure })
      // 検証
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(message)
      expect(result.codeDirectoryExists).toBe(false)
      for (const secret of [
        mfaOptions.code,
        credentials.AccessKeyId,
        credentials.SecretAccessKey,
        credentials.SessionToken,
      ]) {
        expect(result.stdout + result.stderr).not.toContain(secret)
      }
    },
  )

  test('不正な MFA コードを CLI で指定すると、入力値を表示せず保存前に拒否される', async () => {
    // 準備
    const code = '12345x'
    // 実行
    const result = await runCli(join(buildDirectory, 'cli.mjs'), { code })
    // 検証
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Invalid MFA code.')
    expect(result.stdout + result.stderr).not.toContain(code)
    expect(result.stsCalled || result.settingsWritten).toBe(false)
  })
})
