import type { DatabaseSync } from 'node:sqlite'
import type { ProfileJournal } from './profile-journal.ts'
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
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import {
  discardStagedProfile,
  fingerprint,
  finishJournal,
  hasJournalReference,
  hasStagingRegistration,
  ProfileRestoreError,
  publishJournal,
  readJournalReference,
  readProfileFile,
  recordConfigRollback,
  recordJournalCommit,
  recoverJournal,
  recoverStagedProfile,
  registerStagedProfile,
} from './profile-journal.ts'

/** ファイルシステムのエラーコードを確認する */
const hasCode = (error: unknown, code: string) =>
  error instanceof Error && 'code' in error && error.code === code

/** AWS CLI と同様にホームからのパスを展開し、既存のシンボリックリンクをたどる */
const resolveFile = async (path: string): Promise<string> => {
  const file = resolve(path.replace(/^~(?=$|[/\\])/, () => homedir()))
  try {
    await lstat(file)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
    const parent = dirname(file)
    return parent === file
      ? file
      : join(await resolveFile(parent), basename(file))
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

/** 保存ロックの競合を他の保存エラーから区別する */
class ProfileLockError extends Error {}
export class ProfileLockBusyError extends ProfileLockError {}

/** 専用ファイル上の SQLite 排他トランザクションで OS のロックを取得する */
const acquireLock = async (lock: DatabaseSync, timeout: number) => {
  const deadline = Date.now() + timeout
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
        throw new ProfileLockBusyError(
          'AWS profile files are locked by another process.',
          { cause: error },
        )
      }
      await setTimeout(50)
    }
  }
}

/** ロック用ファイルは同じパスを使い続け、接続を閉じてロックを解放する */
export const withProfileLock = async <T>(
  file: string,
  update: () => Promise<T>,
  timeout = 3000,
) => {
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
    await acquireLock(lock, timeout)
    return await update()
  } finally {
    lock.close()
  }
}

/** ファイルの組み合わせを変更して起動しても、元の組み合わせで復旧する */
const withRecoveredProfiles = async (
  files: string[],
  update?: () => Promise<void>,
) => {
  const required = new Set(files)
  for (;;) {
    const locked = [...required].sort()
    const visit = async ([file, ...rest]: string[]): Promise<void> => {
      if (file !== undefined) {
        await withProfileLock(file, () => visit(rest))
        return
      }
      const journals = new Map<string, ProfileJournal>()
      for (const path of locked) {
        const journal = await readJournalReference(path)
        if (!journal) continue
        required.add(journal.config.file)
        required.add(journal.credentials.file)
        journals.set(journal.config.directory, journal)
      }
      // 追加のパスが見つかった場合は、一度解放してから同じパス順で取り直す
      if (required.size !== locked.length) return
      for (const journal of journals.values()) await recoverJournal(journal)
      for (const path of locked) await recoverStagedProfile(path)
      await update?.()
    }
    await visit(locked)
    if (required.size === locked.length) return
  }
}

/** AWS CLI に設定を読ませる前に、前回の保存を復旧する */
export const recoverProfileFiles = async () => {
  try {
    const files = await Promise.all(
      Object.values(profilePaths()).map(resolveFile),
    )
    for (const file of new Set(files)) {
      if (!(await hasStagingRegistration(file))) continue
      try {
        await withProfileLock(file, () => recoverStagedProfile(file), 0)
      } catch (error) {
        // 保存中なら起動時の回収は見送り、次回の起動や保存時に再確認する
        if (!(error instanceof ProfileLockBusyError)) throw error
      }
    }
    if ((await Promise.all(files.map(hasJournalReference))).some(Boolean))
      await withRecoveredProfiles(files)
  } catch (error) {
    if (
      error instanceof ProfileLockError ||
      error instanceof ProfileRestoreError
    )
      throw error
    throw new ProfileRestoreError('Failed to recover AWS profile files.', {
      cause: error,
    })
  }
}

/** 置き換え先に外部からの変更を検出した場合のエラー */
class ProfileFileChangedError extends Error {}

type StagedFile = {
  file: string
  directory: string
  path: string
  retainForRecovery: boolean
  isUnchanged: () => Promise<boolean>
  prepare: () => Promise<{
    original: Buffer | undefined
    before: string | null
    after: string | null
    mode: number | null
  }>
}

/** 置き換え先と同じファイルシステムに、実行ごとの作業用コピーを作成する */
const withStagedFile = async (
  file: string,
  update: (staged: StagedFile) => Promise<void>,
  preserveMode = false,
) => {
  const directory = await mkdtemp(join(dirname(file), '.aws-mfa-'))
  let staged: StagedFile | undefined
  try {
    const original = await readProfileFile(file)
    if (original) await access(file, constants.W_OK)
    const originalMode = original ? (await stat(file)).mode & 0o777 : null
    const isUnchanged = async () => {
      const info = await lstat(file).catch((error: unknown) => {
        if (!hasCode(error, 'ENOENT')) throw error
      })
      if (!original) return info === undefined
      return (
        info?.isFile() === true &&
        (info.mode & 0o777) === originalMode &&
        (await readProfileFile(file))?.equals(original) === true
      )
    }
    const path = join(directory, 'profile')
    await registerStagedProfile({ file, directory })
    await writeFile(path, original ?? '', { mode: 0o600, flag: 'wx' })
    staged = {
      file,
      directory,
      path,
      retainForRecovery: false,
      isUnchanged,
      prepare: async () => {
        const contents = await readFile(path)
        if (!(await isUnchanged())) {
          throw new ProfileFileChangedError('AWS profile file was modified.')
        }
        const mode = preserveMode ? originalMode : null
        if (mode !== null) await chmod(path, mode)
        return {
          original,
          before: fingerprint(original),
          after: fingerprint(
            original || contents.length ? contents : undefined,
          ),
          mode,
        }
      },
    }
    await update(staged)
  } finally {
    if (!staged?.retainForRecovery)
      await discardStagedProfile({ file, directory }).catch(() => {})
  }
}

/** ジャーナルが不要な反映も、直前に置き換え先を確認する */
const replaceStagedFile = async (staged: StagedFile) => {
  if (!(await staged.isUnchanged()))
    throw new ProfileFileChangedError('AWS profile file was modified.')
  await rename(staged.path, staged.file)
}

/** 両方を更新する場合だけジャーナルを使い、設定から順に反映する */
const commitProfiles = async (config: StagedFile, credentials: StagedFile) => {
  const configChange = await config.prepare()
  const credentialsChange =
    config === credentials ? configChange : await credentials.prepare()
  if (config === credentials || configChange.before === configChange.after) {
    if (credentialsChange.before !== credentialsChange.after)
      await replaceStagedFile(credentials)
    return false
  }
  if (credentialsChange.before === credentialsChange.after) {
    await replaceStagedFile(config)
    return false
  }

  if (configChange.original)
    await writeFile(join(config.directory, 'original'), configChange.original, {
      mode: 0o600,
      flag: 'wx',
    })
  const journal = {
    config: { file: config.file, directory: config.directory },
    credentials: { file: credentials.file, directory: credentials.directory },
  }
  const changes = {
    config: { before: configChange.before, after: configChange.after },
    credentials: {
      before: credentialsChange.before,
      after: credentialsChange.after,
    },
    configMode: configChange.mode,
    configModeAfter: (await stat(config.path)).mode & 0o777,
  }
  config.retainForRecovery = true
  credentials.retainForRecovery = true
  let configReplaced = false
  try {
    await publishJournal(journal, changes)
    await replaceStagedFile(config)
    configReplaced = true
    if (!(await credentials.isUnchanged())) {
      await recordConfigRollback(journal, changes)
      throw new ProfileFileChangedError(
        'AWS credentials file was modified before replacement.',
      )
    }
    await rename(credentials.path, credentials.file)
  } catch (error) {
    if (error instanceof ProfileRestoreError) throw error
    try {
      if (configReplaced) await recoverJournal(journal)
      else await finishJournal(journal)
    } catch (restoreError) {
      if (restoreError instanceof ProfileRestoreError) throw restoreError
      throw new ProfileRestoreError(
        'Failed to save temporary credentials and restore the AWS config file.',
        { cause: new AggregateError([error, restoreError]) },
      )
    }
    throw error
  }
  try {
    await recordJournalCommit(journal, changes)
    await finishJournal(journal)
    return false
  } catch {
    // 両ファイルの反映は完了しているので、残った記録から次回起動時に再試行する。
    return true
  }
}

/** 設定ファイルの作業用コピーに対する書き込みを一度の置き換えで反映する */
export const updateProfileConfig = async (
  update: (env: NodeJS.ProcessEnv) => Promise<void>,
) => {
  const config = await resolveFile(profilePaths().config)
  await withRecoveredProfiles([config], () =>
    withStagedFile(
      config,
      async (settings) => {
        await update({ ...process.env, AWS_CONFIG_FILE: settings.path })
        await commitProfiles(settings, settings)
      },
      true,
    ),
  )
}

/** 保存先で別の認証方式が設定されている場合のエラー */
export class DestinationProfileConflictError extends Error {}

/** 作業用のコピーを更新し、すべての書き込みが成功した場合に置き換える */
export const updateCredentials = async (
  update: (env: NodeJS.ProcessEnv) => Promise<void>,
) => {
  try {
    const paths = profilePaths()
    const file = await resolveFile(paths.credentials)
    const config = await resolveFile(paths.config)
    let cleanupDeferred = false
    await withRecoveredProfiles([file, config], () =>
      withStagedFile(file, async (credentials) => {
        const saveFiles = async (settings: StagedFile) => {
          await update({
            ...process.env,
            AWS_SHARED_CREDENTIALS_FILE: credentials.path,
            AWS_CONFIG_FILE: settings.path,
          })
          cleanupDeferred = await commitProfiles(settings, credentials)
        }
        if (file !== config) await withStagedFile(config, saveFiles, true)
        else await saveFiles(credentials)
      }),
    )
    return cleanupDeferred
  } catch (error) {
    if (
      error instanceof ProfileLockError ||
      error instanceof ProfileRestoreError ||
      error instanceof DestinationProfileConflictError ||
      error instanceof ProfileFileChangedError
    )
      throw error
    throw new Error('Failed to save temporary credentials.', { cause: error })
  }
}
