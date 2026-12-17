import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

type ProfileSetting =
  | 'region'
  | 'mfa_serial'
  | 'role_arn'
  | 'web_identity_token_file'
  | 'sso_account_id'
  | 'sso_role_name'

/** AWS CLI の実行結果を受け取るための Promise 版 execFile */
const execFileAsync = promisify(execFile)

/** AWS CLI を直接実行し、引数や出力を含まないエラーに置き換える */
export const exec = async (
  args:
    | ['configure', 'list-profiles' | 'set', ...string[]]
    | ['configure', 'get', ProfileSetting, ...string[]]
    | ['sts', 'get-session-token', ...string[]],
  {
    allowStderr = false,
    env,
  }: { allowStderr?: boolean; env?: NodeJS.ProcessEnv } = {},
) => {
  /** エラー表示用の固定サブコマンド名 */
  const operation =
    args[1] === 'get'
      ? `aws configure get ${args[2]}`
      : `aws ${args[0]} ${args[1]}`
  const command = execFileAsync('aws', args, { env })
  // 実行エラーが先に通知されても、STS がコードファイルを使い終えるまで待つ
  if (args[0] === 'sts') {
    const closed = new Promise((resolve) =>
      command.child.once('close', resolve),
    )
    await Promise.allSettled([command, closed])
  }
  const { stdout, stderr } = await command.catch((error: unknown) => {
    /** 秘密値を含まない終了コード */
    const details = typeof error === 'object' && error ? error : {}
    const code = 'code' in details ? details.code : undefined
    if (
      args[1] === 'get' &&
      code === 1 &&
      'stdout' in details &&
      details.stdout === '' &&
      'stderr' in details &&
      details.stderr === ''
    ) {
      return { stdout: '', stderr: '' }
    }
    if (code === 'ENOENT') {
      throw new Error('AWS CLI executable not found.')
    }
    const status = typeof code === 'number' ? ` (exit code ${code})` : ''
    throw new Error(`${operation} failed${status}.`)
  })
  if (stderr && !allowStderr) {
    throw new Error(`${operation} reported an error.`)
  }
  return stdout
}
