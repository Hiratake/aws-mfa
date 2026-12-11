import { constants } from 'node:fs'
import {
  access,
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'

/** ファイルシステムのエラーコードを確認する */
const hasCode = (error: unknown, code: string) =>
  error instanceof Error && 'code' in error && error.code === code

/** AWS CLI と同様にホームからのパスを展開し、既存のシンボリックリンクをたどる */
const resolveFile = async (path: string) => {
  const file = resolve(path.replace(/^~(?=$|[/\\])/, () => homedir()))
  try {
    await lstat(file)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    return file
  }
  return realpath(file)
}

/** ファイルが未作成なら空の更新元として扱う */
const readCredentials = async (file: string) => {
  try {
    return await readFile(file)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
}

/** 同じ認証情報ファイルを更新する aws-mfa の実行を直列化する */
const acquireLock = async (directory: string) => {
  const deadline = Date.now() + 3000
  for (;;) {
    try {
      await mkdir(directory, { mode: 0o700 })
      return
    } catch (error) {
      if (!hasCode(error, 'EEXIST') || Date.now() >= deadline) throw error
      await setTimeout(50)
    }
  }
}

/** AWS CLI に作業用のコピーを渡し、全書き込みが成功した場合に置き換える */
export const updateCredentials = async (
  update: (env: NodeJS.ProcessEnv) => Promise<void>,
) => {
  try {
    const file = await resolveFile(
      process.env.AWS_SHARED_CREDENTIALS_FILE ?? '~/.aws/credentials',
    )
    const config = await resolveFile(
      process.env.AWS_CONFIG_FILE ?? '~/.aws/config',
    )
    const directory = `${file}.aws-mfa.lock`
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await acquireLock(directory)
    try {
      const original = await readCredentials(file)
      if (original) await access(file, constants.W_OK)
      const staged = join(directory, 'credentials')
      await writeFile(staged, original ?? '', { mode: 0o600, flag: 'wx' })
      await update({
        ...process.env,
        AWS_SHARED_CREDENTIALS_FILE: staged,
        ...(config === file ? { AWS_CONFIG_FILE: staged } : {}),
      })
      const current = await readCredentials(file)
      if (original ? !current?.equals(original) : current !== undefined) {
        throw new Error('Credentials file was modified.')
      }
      await rename(staged, file)
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
  } catch {
    throw new Error('Failed to save temporary credentials.')
  }
}
