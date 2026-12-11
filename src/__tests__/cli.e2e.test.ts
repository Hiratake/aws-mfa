import { spawn } from 'node:child_process'
import {
  existsSync,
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

/** 代替 aws を使って、ビルド済み CLI を独立したプロセスで起動する */
const runCli = async (entry: string, authentication: 'accept' | 'reject') => {
  /** AWS コマンドと設定ファイルを隔離する一時ディレクトリ */
  const directory = mkdtempSync(join(tmpdir(), 'aws-mfa-cli-'))

  try {
    /** 代替 aws の実行スクリプト */
    const fakeAws = readFileSync(
      new URL('./fixtures/fake-aws.mjs', import.meta.url),
    )
    if (process.platform === 'win32') {
      writeFileSync(join(directory, 'aws.mjs'), fakeAws)
      writeFileSync(
        join(directory, 'aws.cmd'),
        '@echo off\r\nnode "%~dp0aws.mjs" %*\r\n',
      )
    } else {
      writeFileSync(join(directory, 'aws'), fakeAws, { mode: 0o755 })
    }

    /** ビルド済み CLI の子プロセス */
    const child = spawn(
      process.execPath,
      [
        entry,
        '--quiet',
        '--profile',
        mfaOptions.profile,
        '--region',
        mfaOptions.region,
        '--serialNumber',
        mfaOptions.serialNumber,
        '--code',
        mfaOptions.code,
      ],
      {
        cwd: directory,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 5000,
        env: {
          PATH: [directory, dirname(process.execPath)].join(delimiter),
          SystemRoot: process.env.SystemRoot,
          ComSpec: process.env.ComSpec,
          PATHEXT: '.EXE;.CMD',
          AWS_CONFIG_FILE: join(directory, 'config'),
          AWS_SHARED_CREDENTIALS_FILE: join(directory, 'credentials'),
          AWS_MFA_TEST_PROFILE: mfaOptions.profile,
          AWS_MFA_TEST_CREDENTIALS: JSON.stringify(credentials),
          AWS_MFA_TEST_REJECT_AUTHENTICATION:
            authentication === 'reject' ? '1' : '0',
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
    return {
      status,
      stdout,
      stderr,
      stsCalled: existsSync(join(directory, 'sts-called')),
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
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

  test('quiet オプションを指定して認証に成功すると、成功メッセージが非表示になる', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, 'accept')
    // 検証
    expect(result.status, result.stderr).toBe(0)
    expect(result.stsCalled).toBe(true)
    expect(result.stdout + result.stderr).not.toContain(
      'Authentication successful.',
    )
  })

  test('quiet オプションを指定して認証に失敗すると、終了コードが 1 になる', async () => {
    // 準備
    const entry = join(buildDirectory, 'cli.mjs')
    // 実行
    const result = await runCli(entry, 'reject')
    // 検証
    expect(result.stsCalled, result.stderr).toBe(true)
    expect(result.status).toBe(1)
  })
})
