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
import { fileURLToPath } from 'node:url'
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

/** 代替 aws を使って、ビルド済み CLI を独立したプロセスで起動する */
const runCli = async (
  entry: string,
  {
    failure,
    quiet = false,
    profile = mfaOptions.profile,
    availableProfiles = mfaOptions.profile,
    region = mfaOptions.region,
    code = mfaOptions.code,
    serialNumber = mfaOptions.serialNumber,
    initialCredentials = originalCredentials,
  }: {
    failure?: 'sts' | 'save'
    quiet?: boolean
    profile?: string
    availableProfiles?: string
    region?: string
    code?: string
    serialNumber?: string
    initialCredentials?: string
  } = {},
) => {
  /** AWS コマンドと設定ファイルを隔離する一時ディレクトリ */
  const directory = mkdtempSync(join(tmpdir(), 'aws-mfa-cli-'))

  try {
    const tempDirectory = join(directory, 'temporary files')
    mkdirSync(tempDirectory)
    const credentialsFile = join(directory, 'credentials')
    writeFileSync(credentialsFile, initialCredentials, { mode: 0o600 })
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

    /** ビルド済み CLI の子プロセス */
    const child = spawn(
      process.execPath,
      [
        entry,
        ...(quiet ? ['--quiet'] : []),
        ...(profile ? ['--profile', profile] : []),
        ...(region ? ['--region', region] : []),
        '--serialNumber',
        serialNumber,
        '--code',
        code,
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
          AWS_CONFIG_FILE: join(directory, 'config'),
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
    {
      label: '明示したリージョンが STS に渡される',
      region: mfaOptions.region,
      expected: `--region ${mfaOptions.region}`,
    },
    {
      label: 'リージョンを省略すると、リージョン引数なしで STS が呼び出される',
      region: '',
      expected: '',
    },
  ])('$label', async ({ region, expected }) => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, { region })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.stsRegionArgs).toBe(expected)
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
    const result = await runCli(entry, { initialCredentials })
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.savedCredentials).toBe(`${initialCredentials}
[example-mfa]
aws_access_key_id = ${credentials.AccessKeyId}
aws_secret_access_key = ${credentials.SecretAccessKey}
aws_session_token = ${credentials.SessionToken}
`)
  })

  test('作業用の設定ファイルへの書き込みに失敗すると、元の認証情報が保持される', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, { failure: 'save' })
    // 検証
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Failed to save temporary credentials.')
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
