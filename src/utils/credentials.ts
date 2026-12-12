import type { DatabaseSync } from 'node:sqlite'
import { constants } from 'node:fs'
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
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

/** AWS CLI が参照する設定ファイルと認証情報ファイルのパス */
const profilePaths = () => ({
  config: process.env.AWS_CONFIG_FILE ?? '~/.aws/config',
  credentials: process.env.AWS_SHARED_CREDENTIALS_FILE ?? '~/.aws/credentials',
})

/** ファイル未作成と、ファイルが存在しても読み取れない状態を区別する */
export const checkProfileFilesReadable = async () => {
  for (const path of Object.values(profilePaths())) {
    try {
      const file = await resolveFile(path)
      if (!(await stat(file)).isFile()) {
        throw new Error('AWS profile path is not a regular file.')
      }
      await access(file, constants.R_OK)
    } catch (error) {
      if (!hasCode(error, 'ENOENT'))
        throw new Error('Failed to read AWS profile files.', { cause: error })
    }
  }
}

/** ファイルが未作成なら空の更新元として扱う */
const readCredentials = async (file: string) => {
  try {
    return await readFile(file)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
}

/** 保存ロックの競合を他の保存エラーから区別する */
class ProfileLockError extends Error {}

/** 設定を復元できなかった場合は通常の保存エラーと区別する */
class ProfileRestoreError extends Error {}

/** 専用ファイル上の SQLite 排他トランザクションで OS のロックを取得する */
const acquireLock = async (lock: DatabaseSync) => {
  const deadline = Date.now() + 3000
  for (;;) {
    try {
      lock.exec('BEGIN EXCLUSIVE')
      return
    } catch (error) {
      // SQLite の SQLITE_BUSY は他の接続がロックを保持している状態
      if (!(
        error instanceof Error &&
        'errcode' in error &&
        error.errcode === 5
      ))
        throw error
      if (Date.now() >= deadline) {
        throw new ProfileLockError(
          'AWS profile files are locked by another process.',
          { cause: error },
        )
      }
      await setTimeout(50)
    }
  }
}

/** ロック用ファイルは同じパスを使い続け、接続を閉じてロックを解放する */
const withProfileLock = async (file: string, update: () => Promise<void>) => {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const path = `${file}.aws-mfa.lock`
  try {
    if ((await lstat(path)).isDirectory()) {
      throw new ProfileLockError(
        'A legacy AWS MFA lock directory exists. Check that all aws-mfa processes have stopped before removing it.',
      )
    }
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
  const { DatabaseSync } = await import('node:sqlite')
  const lock = new DatabaseSync(path, { timeout: 0 })
  try {
    await acquireLock(lock)
    await update()
  } finally {
    lock.close()
  }
}

/** 置き換え先と同じファイルシステムに、実行ごとの作業用コピーを作成する */
const withStagedFile = async (
  file: string,
  update: (staged: {
    path: string
    checkUnchanged: () => Promise<void>
    commit: (options?: {
      restoreOnFailure: boolean
    }) => Promise<(() => Promise<boolean>) | undefined>
  }) => Promise<void>,
  preserveMode = false,
) => {
  const directory = await mkdtemp(join(dirname(file), '.aws-mfa-'))
  try {
    const original = await readCredentials(file)
    if (original) await access(file, constants.W_OK)
    const path = join(directory, 'profile')
    await writeFile(path, original ?? '', { mode: 0o600, flag: 'wx' })
    await update({
      path,
      checkUnchanged: async () => {
        const current = await readCredentials(file)
        if (original ? !current?.equals(original) : current !== undefined) {
          throw new Error('AWS profile file was modified.')
        }
      },
      commit: async ({ restoreOnFailure } = { restoreOnFailure: false }) => {
        const contents = await readFile(path)
        if (original ? contents.equals(original) : contents.length === 0) return
        const mode =
          preserveMode && original ? (await stat(file)).mode & 0o777 : undefined
        if (mode !== undefined) await chmod(path, mode)

        // 復元用コピーの準備が完了してから設定を置き換える
        const backup = join(directory, 'original')
        if (restoreOnFailure && original) {
          await writeFile(backup, original, { mode: 0o600, flag: 'wx' })
          if (mode !== undefined) await chmod(backup, mode)
        }
        await rename(path, file)
        if (!restoreOnFailure) return

        return async () => {
          const current = await readCredentials(file)
          if (!current?.equals(contents)) return false
          if (original) await rename(backup, file)
          else await unlink(file)
          return true
        }
      },
    })
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
  }
}

/** AWS CLI に作業用のコピーを渡し、全書き込みが成功した場合に置き換える */
export const updateCredentials = async (
  update: (env: NodeJS.ProcessEnv) => Promise<void>,
) => {
  try {
    const paths = profilePaths()
    const file = await resolveFile(paths.credentials)
    const config = await resolveFile(paths.config)
    // 同じ設定ファイルを使う場合も、パス順でロックして待ち合わせを避ける
    const [first, second] = [...new Set([file, config])].sort()
    const save = () =>
      withStagedFile(file, async (credentials) => {
        const saveFiles = async (settings: typeof credentials) => {
          await update({
            ...process.env,
            AWS_SHARED_CREDENTIALS_FILE: credentials.path,
            AWS_CONFIG_FILE: settings.path,
          })
          await credentials.checkUnchanged()
          if (settings === credentials) {
            await credentials.commit()
            return
          }
          await settings.checkUnchanged()
          const restoreSettings = await settings.commit({
            restoreOnFailure: true,
          })
          try {
            await credentials.commit()
          } catch (error) {
            const restored = await restoreSettings?.().catch(
              (restoreError: unknown) => {
                throw new ProfileRestoreError(
                  'Failed to save temporary credentials and restore the AWS config file.',
                  { cause: new AggregateError([error, restoreError]) },
                )
              },
            )
            if (restored === false) {
              throw new ProfileRestoreError(
                'Failed to save temporary credentials. The AWS config file changed before it could be restored.',
                { cause: error },
              )
            }
            throw error
          }
        }
        if (second) await withStagedFile(config, saveFiles, true)
        else await saveFiles(credentials)
      })
    await withProfileLock(
      first,
      second ? () => withProfileLock(second, save) : save,
    )
  } catch (error) {
    if (
      error instanceof ProfileLockError ||
      error instanceof ProfileRestoreError
    )
      throw error
    throw new Error('Failed to save temporary credentials.', { cause: error })
  }
}
