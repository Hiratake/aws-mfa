import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { credentials, mfaOptions } from '../../src/__tests__/fixtures/mfa.ts'

/** チェックアウトの外に、配布物をインストールする一時プロジェクトを作る */
const directory = await mkdtemp(join(tmpdir(), 'aws-mfa-package-'))
try {
  console.log(`Testing the npm tarball on Node.js ${process.version}`)
  execFileSync('npm', ['pack', '--pack-destination', directory], {
    cwd: new URL('../../', import.meta.url),
    stdio: 'inherit',
  })
  const tarballs = (await readdir(directory)).filter((file) =>
    file.endsWith('.tgz'),
  )
  assert.equal(tarballs.length, 1, 'Expected one npm tarball.')
  await writeFile(join(directory, 'package.json'), '{"private":true}\n')
  execFileSync(
    'npm',
    ['install', '--no-audit', '--no-fund', join(directory, tarballs[0])],
    {
      cwd: directory,
      stdio: 'inherit',
    },
  )

  /** AWS CLI と認証情報をテスト用に隔離し、同じ Node.js で子プロセスを起動する */
  const aws = join(directory, 'aws')
  await copyFile(
    new URL('../../src/__tests__/fixtures/fake-aws.mjs', import.meta.url),
    aws,
  )
  await chmod(aws, 0o700)
  const credentialsFile = join(directory, 'credentials')
  await writeFile(
    credentialsFile,
    `[${mfaOptions.profile}]\naws_access_key_id = example-source-key\n`,
  )
  const env = {
    PATH: [directory, dirname(process.execPath)].join(delimiter),
    AWS_CONFIG_FILE: join(directory, 'config'),
    AWS_SHARED_CREDENTIALS_FILE: credentialsFile,
    AWS_MFA_TEST_PROFILE: mfaOptions.profile,
    AWS_MFA_TEST_CREDENTIALS: JSON.stringify(credentials),
  }

  const help = execFileSync(
    join(directory, 'node_modules', '.bin', 'aws-mfa'),
    ['--help'],
    {
      cwd: directory,
      env,
      encoding: 'utf8',
    },
  )
  assert.match(help, /--profile\b/)
  console.log('Verified aws-mfa --help.')

  /** インストールした公開 API を読み込み、実際の保存経路を通す */
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict'
    import { mfa } from '@hiratake/aws-mfa'
    const result = await mfa(${JSON.stringify(mfaOptions)})
    assert.deepEqual(result, ${JSON.stringify({ profile: `${mfaOptions.profile}-mfa`, expiration: credentials.Expiration })})
  `,
    ],
    { cwd: directory, env, stdio: 'inherit' },
  )
  assert.equal(
    await readFile(join(directory, 'sts-called'), 'utf8'),
    `--region ${mfaOptions.region}`,
  )
  const saved = await readFile(credentialsFile, 'utf8')
  const [, mfaSection] = saved.split(`[${mfaOptions.profile}-mfa]\n`)
  assert.equal(
    mfaSection?.trim(),
    [
      `aws_access_key_id = ${credentials.AccessKeyId}`,
      `aws_secret_access_key = ${credentials.SecretAccessKey}`,
      `aws_session_token = ${credentials.SessionToken}`,
    ].join('\n'),
  )
  console.log('Verified the mfa() import and credential storage.')
} finally {
  await rm(directory, { recursive: true, force: true })
}
