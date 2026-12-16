import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/** AWS CLI が参照するファイルと、その子プロセスの環境を隔離する */
const directory = await mkdtemp(join(tmpdir(), 'aws-mfa-cli-compat-'))
const config = join(directory, 'config')
const credentials = join(directory, 'credentials')
const execute = promisify(execFile)

/** シェルを介さず、テスト用に指定した環境変数だけを渡す */
const aws = (args, dataPath) =>
  execute('aws', args, {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      AWS_CONFIG_FILE: config,
      AWS_SHARED_CREDENTIALS_FILE: credentials,
      AWS_DATA_PATH: dataPath,
      AWS_EC2_METADATA_DISABLED: 'true',
      AWS_CLI_AUTO_PROMPT: 'off',
      AWS_PAGER: '',
    },
    timeout: 15000,
  })

try {
  const { stdout: version, stderr: versionStderr } = await aws(['--version'])
  const reportedVersion = (version || versionStderr).trim()
  assert.match(reportedVersion, /^aws-cli\/2\./)
  console.log(reportedVersion)

  const otherProfile = '[profile other]\nregion = us-west-2\n'
  await writeFile(config, otherProfile + '\n[profile example-mfa]\n')
  await writeFile(credentials, '')

  /** 明示したプロファイル内で、未登録と空欄を区別する */
  const get = (key) =>
    aws([
      'configure',
      'get',
      key,
      '--profile',
      'example-mfa',
      '--output',
      'text',
    ])
  const set = (key, value) =>
    aws(['configure', 'set', key, value, '--profile', 'example-mfa'])

  await assert.rejects(get('mfa_serial'), { code: 1, stdout: '', stderr: '' })
  await set('mfa_serial', '')
  assert.equal((await get('mfa_serial')).stdout, '\n')

  for (const [key, value] of Object.entries({
    region: 'ap-northeast-1',
    mfa_serial: 'GAHT12345678',
    output: 'json',
  })) {
    await set(key, value)
    assert.equal((await get(key)).stdout, `${value}\n`)
  }
  assert.ok((await readFile(config, 'utf8')).startsWith(otherProfile))
  assert.equal(await readFile(credentials, 'utf8'), '')
  console.log('Verified configure get and set.')

  /** スケルトンで入力を検証する。接続先もループバックに限定する */
  const getSessionToken = (file, dataPath) =>
    aws(
      [
        'sts',
        'get-session-token',
        '--profile',
        'example-mfa',
        '--region',
        'ap-northeast-1',
        '--serial-number',
        'GAHT12345678',
        '--token-code',
        `file://${file}`,
        '--output',
        'json',
        '--query',
        'Credentials',
        '--no-sign-request',
        '--endpoint-url',
        'http://127.0.0.1:9',
        '--generate-cli-skeleton',
        'output',
      ],
      dataPath,
    )

  const codeFile = join(directory, 'MFA code.txt')
  await writeFile(codeFile, '012345', { mode: 0o600, flag: 'wx' })
  await assert.rejects(getSessionToken(join(directory, 'missing code.txt')), {
    stderr: /Unable to load paramfile/,
  })

  // AWS CLI が作る応答例の "AccessKeyId" は、実際の応答モデルの最小長を満たさない。
  // テスト用モデルで応答のこのフィールドだけを調整し、リクエストの検証はそのまま使う。
  const models = join(directory, 'models')
  const stsModel = join(models, 'sts', '2011-06-15')
  await mkdir(stsModel, { recursive: true })
  await writeFile(
    join(stsModel, 'service-2.sdk-extras.json'),
    JSON.stringify({
      merge: {
        shapes: {
          Credentials: {
            members: { AccessKeyId: { shape: 'SkeletonAccessKeyId' } },
          },
          SkeletonAccessKeyId: { type: 'string' },
        },
      },
    }),
  )
  const { stdout } = await getSessionToken(codeFile, models)
  assert.equal(typeof JSON.parse(stdout).SessionToken, 'string')

  await writeFile(codeFile, '01234')
  await assert.rejects(getSessionToken(codeFile, models), {
    stderr: /Invalid length for parameter TokenCode/,
  })
  console.log('Verified STS file arguments with the output skeleton.')
} finally {
  await rm(directory, { recursive: true, force: true })
}
