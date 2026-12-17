import { lstatSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ProfileLockBusyError, withProfileLock } from './credentials.ts'

/** 回収対象を現在のユーザー専用の作業領域に限定する */
const codeRoot = async (create = false) => {
  const uid = process.getuid?.()
  const root = resolve(tmpdir(), `aws-mfa-codes-${uid ?? 'user'}`)
  if (create) await mkdir(root, { recursive: true, mode: 0o700 })
  const info = lstatSync(root, { throwIfNoEntry: false })
  if (!info) return undefined
  if (
    !info.isDirectory() ||
    (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))
  )
    throw new Error('MFA code directory is not private.')
  return root
}

/** プロセス終了直後のファイルハンドル解放を待って削除する */
const removeRun = (directory: string) =>
  rm(directory, { recursive: true, force: true, maxRetries: 3 })

/** 別プロセスがロックを保持していれば、回収を見送る */
const withIdleLock = <T>(file: string, run: () => Promise<T>) =>
  withProfileLock(file, run, 0).catch((error: unknown) => {
    if (!(error instanceof ProfileLockBusyError)) throw error
  })

/** 生存中の実行や、CLI が読んでいる可能性のあるファイルを保持する */
export const recoverMfaCodeFiles = async () => {
  const root = await codeRoot()
  if (!root) return
  await withIdleLock(join(root, 'cleanup'), async () => {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^run-[a-z\d]{6}$/i.test(entry.name))
        continue
      const directory = join(root, entry.name)
      const removable = await withIdleLock(join(directory, 'run'), async () => {
        const files = await readdir(directory)
        return (
          !files.includes('token') &&
          (files.includes('prepared') || files.includes('finished'))
        )
      })
      if (removable) await removeRun(directory)
    }
  })
}

/** ファイル名を切り替えて、CLI の起動前・使用中・終了後を区別する */
export const withMfaCodeFile = async <T>(
  code: string,
  run: (file: string) => Promise<T>,
) => {
  const root = await codeRoot(true)
  if (!root) throw new Error('MFA code directory disappeared.')
  const directory = await mkdtemp(join(root, 'run-'))
  const prepared = join(directory, 'prepared')
  const token = join(directory, 'token')
  try {
    return await withProfileLock(join(directory, 'run'), async () => {
      await writeFile(prepared, code, { mode: 0o600, flag: 'wx' })
      await rename(prepared, token)
      try {
        return await run(token)
      } finally {
        await rename(token, join(directory, 'finished'))
      }
    })
  } finally {
    // 回収側が実行ロックを開いている間はディレクトリを削除しない
    await withProfileLock(join(root, 'cleanup'), () => removeRun(directory))
  }
}
