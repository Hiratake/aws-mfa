import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

type StagedProfile = { file: string; directory: string }
export type ProfileJournal = {
  config: StagedProfile
  credentials: StagedProfile
}
type Fingerprint = string | null
type Change = { before: Fingerprint; after: Fingerprint }
type Changes = {
  config: Change
  credentials: Change
  configMode: number | null
  configModeAfter?: number
  rollbackConfig?: true
  committed?: true
}

/** ファイル未作成とその他のエラーを区別する */
const ifPresent = async <T>(operation: () => Promise<T>) => {
  try {
    return await operation()
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT'))
      throw error
  }
}

export const readProfileFile = (file: string) => ifPresent(() => readFile(file))

/** 内容をジャーナルに複製せず、更新前後の状態を判定する */
export const fingerprint = (contents: Buffer | undefined) =>
  contents ? createHash('sha256').update(contents).digest('hex') : null

/** 設定・認証情報のどちらからでも同じ更新を見つける */
const referencePath = (file: string) => `${file}.aws-mfa.recovery`

/** ジャーナル公開前の作業ディレクトリを対象ファイルから見つける */
const stagingPath = (file: string) => `${file}.aws-mfa.staging`

export const hasStagingRegistration = async (file: string) =>
  (await ifPresent(() => lstat(stagingPath(file)))) !== undefined

/** 復旧記録がない通常の起動では、ロック用ファイルを作成しない */
export const hasJournalReference = async (file: string) =>
  (await ifPresent(() => lstat(referencePath(file)))) !== undefined

/** 設定側の作業ディレクトリに反映開始を示す記録を置く */
const journalPath = ({ config }: ProfileJournal) =>
  join(config.directory, 'journal')

export class ProfileRestoreError extends Error {}

/** ジャーナルの形式が不正な場合は、安全のため復元を中止する */
const invalidJournal = () =>
  new ProfileRestoreError('Invalid AWS profile recovery journal.')

/** ファイルに書かれた値は形式を確認してから使用する */
const parse = (
  contents: Buffer,
  invalid = invalidJournal,
): Record<string, unknown> => {
  let value: unknown
  try {
    value = JSON.parse(contents.toString())
  } catch {
    throw invalid()
  }
  if (!value || typeof value !== 'object') throw invalid()
  return value as Record<string, unknown>
}

/** 作業ディレクトリが対象ファイルの隣にあることを確認する */
const isStagedProfile = (value: unknown): value is StagedProfile => {
  if (!value || typeof value !== 'object') return false
  const { file, directory } = value as Record<string, unknown>
  return (
    typeof file === 'string' &&
    isAbsolute(file) &&
    file === normalize(file) &&
    typeof directory === 'string' &&
    directory === join(dirname(file), basename(directory)) &&
    /^\.aws-mfa-[A-Za-z0-9]{6}$/.test(basename(directory))
  )
}

/** 認証情報のコピーを作る前に、同じファイルシステム上で登録を確定する */
export const registerStagedProfile = async (profile: StagedProfile) => {
  const pending = join(profile.directory, 'staging')
  await writeFile(pending, JSON.stringify(profile), { mode: 0o600, flag: 'wx' })
  await rename(pending, stagingPath(profile.file))
}

/** 対象ファイルのロック下で登録内容を確認する */
const readStagingRegistration = async (file: string) => {
  const invalid = () =>
    new ProfileRestoreError('Invalid AWS profile staging registration.')
  const path = stagingPath(file)
  const info = await ifPresent(() => lstat(path))
  if (!info) return
  if (!info.isFile()) throw invalid()
  const profile = parse(await readFile(path), invalid)
  if (!isStagedProfile(profile) || profile.file !== file) throw invalid()
  return profile
}

/** 作業ディレクトリを削除してから対応する登録を外す */
export const discardStagedProfile = async ({
  file,
  directory,
}: StagedProfile) => {
  const registration = await readStagingRegistration(file)
  const info = await ifPresent(() => lstat(directory))
  if (info && !info.isDirectory())
    throw new ProfileRestoreError('Invalid AWS profile staging directory.')
  await rm(directory, { recursive: true, force: true })
  if (registration?.directory === directory) await unlink(stagingPath(file))
}

/** ロック取得後、復旧ジャーナルから参照されない作業用コピーを回収する */
export const recoverStagedProfile = async (file: string) => {
  const registration = await readStagingRegistration(file)
  if (registration && !(await readJournalReference(file)))
    await discardStagedProfile(registration)
}

/** 対象ファイルに対応する復旧記録への参照を読み取る */
export const readJournalReference = async (
  file: string,
): Promise<ProfileJournal | undefined> => {
  const contents = await readProfileFile(referencePath(file))
  if (!contents) return
  const { config, credentials } = parse(contents)
  if (
    !isStagedProfile(config) ||
    !isStagedProfile(credentials) ||
    config.file === credentials.file ||
    config.directory === credentials.directory ||
    (config.file !== file && credentials.file !== file)
  )
    throw invalidJournal()
  return { config, credentials }
}

/** 別の更新に属する復旧記録を区別する */
const matchesReference = (
  reference: ProfileJournal | undefined,
  journal: ProfileJournal,
) =>
  reference?.config.file === journal.config.file &&
  reference.config.directory === journal.config.directory &&
  reference.credentials.file === journal.credentials.file &&
  reference.credentials.directory === journal.credentials.directory

/** 両方の参照が公開されてから、反映開始を示す記録を確定させる */
export const publishJournal = async (
  journal: ProfileJournal,
  changes: Changes,
) => {
  for (const { file, directory } of Object.values(journal)) {
    const pending = join(directory, 'reference')
    await writeFile(pending, JSON.stringify(journal), {
      mode: 0o600,
      flag: 'wx',
    })
    await rename(pending, referencePath(file))
  }
  await writeJournal(journal, changes)
}

/** メタデータを書き終えてから復旧記録を一度に切り替える */
const writeJournal = async (journal: ProfileJournal, changes: Changes) => {
  const pending = join(journal.config.directory, 'pending')
  await writeFile(pending, JSON.stringify(changes), { mode: 0o600, flag: 'wx' })
  await rename(pending, journalPath(journal))
}

/** 両ファイルの反映後は、次回起動時も回収だけを行う */
export const recordJournalCommit = (
  journal: ProfileJournal,
  changes: Changes,
) => writeJournal(journal, { ...changes, committed: true })

/** 認証情報の置き換え前に中止したことを、設定を戻す前に確定する */
export const recordConfigRollback = async (
  journal: ProfileJournal,
  changes: Changes,
) => {
  try {
    await writeJournal(journal, { ...changes, rollbackConfig: true })
  } catch (error) {
    throw new ProfileRestoreError(
      'Failed to record AWS config rollback. The recovery journal was retained.',
      { cause: error },
    )
  }
}

/** 復旧記録に保存できるファイルモードを確認する */
const isFileMode = (mode: unknown): mode is number =>
  typeof mode === 'number' &&
  Number.isInteger(mode) &&
  mode >= 0 &&
  mode <= 0o777

/** 復旧記録が想定する変更前後のハッシュを検証する */
const isChange = (value: unknown): value is Change => {
  if (!value || typeof value !== 'object') return false
  const { before, after } = value as Record<string, unknown>
  return (
    (before === null ||
      (typeof before === 'string' && /^[a-f0-9]{64}$/.test(before))) &&
    typeof after === 'string' &&
    /^[a-f0-9]{64}$/.test(after) &&
    before !== after
  )
}

/** 両方のロックを保持したまま、反映済みの状態を確定するか設定を復元する */
export const recoverJournal = async (journal: ProfileJournal) => {
  const { config, credentials } = journal
  for (const { directory } of Object.values(journal)) {
    const info = await ifPresent(() => lstat(directory))
    if (info && !info.isDirectory()) throw invalidJournal()
  }
  const contents = await readProfileFile(journalPath(journal))
  if (contents) {
    for (const { file } of Object.values(journal)) {
      if (!matchesReference(await readJournalReference(file), journal))
        throw invalidJournal()
    }
    const {
      config: configChange,
      credentials: credentialsChange,
      configMode,
      configModeAfter,
      rollbackConfig,
      committed,
    } = parse(contents)
    if (
      !isChange(configChange) ||
      !isChange(credentialsChange) ||
      (configModeAfter !== undefined && !isFileMode(configModeAfter)) ||
      (rollbackConfig !== undefined && rollbackConfig !== true) ||
      (committed !== undefined && (committed !== true || rollbackConfig)) ||
      (configChange.before === null
        ? configMode !== null
        : !isFileMode(configMode))
    )
      throw invalidJournal()

    if (committed) return finishJournal(journal)

    const currentConfig = fingerprint(await readProfileFile(config.file))
    const currentCredentials = rollbackConfig
      ? undefined
      : fingerprint(await readProfileFile(credentials.file))
    const credentialsUncommitted =
      rollbackConfig || currentCredentials === credentialsChange.before
    if (currentConfig === configChange.after && credentialsUncommitted) {
      const backup = join(config.directory, 'original')
      if (typeof configMode === 'number') {
        if (fingerprint(await readProfileFile(backup)) !== configChange.before)
          throw invalidJournal()
        await chmod(backup, configMode)
      }
      const info = await ifPresent(() => lstat(config.file))
      const expectedMode = configModeAfter ?? configMode
      if (
        !info?.isFile() ||
        (expectedMode !== null && (info.mode & 0o777) !== expectedMode) ||
        fingerprint(await readProfileFile(config.file)) !== currentConfig
      )
        throw new ProfileRestoreError(
          'The AWS config file changed before it could be restored. The recovery journal was retained.',
        )
      if (configMode === null) await unlink(config.file)
      else await rename(backup, config.file)
    } else if (
      !(currentConfig === configChange.before && credentialsUncommitted) &&
      !(
        !rollbackConfig &&
        currentConfig === configChange.after &&
        currentCredentials === credentialsChange.after
      )
    ) {
      const message =
        currentConfig !== configChange.before &&
        currentConfig !== configChange.after
          ? 'The AWS config file changed before it could be restored.'
          : 'AWS profile files changed before they could be restored.'
      throw new ProfileRestoreError(
        `${message} The recovery journal was retained.`,
      )
    }
  }
  await finishJournal(journal)
}

/** 復元または反映が済んでから、記録と作業ディレクトリを片付ける */
export const finishJournal = async (journal: ProfileJournal) => {
  await rm(journalPath(journal), { force: true })
  // 反映開始前や片付けの途中で止まった場合も、残った参照から再開できる
  for (const { file, directory } of Object.values(journal)) {
    const reference = await readJournalReference(file)
    for (const name of ['profile', 'original', 'pending', 'reference'])
      await rm(join(directory, name), { force: true })
    await ifPresent(() => rmdir(directory))
    if (matchesReference(reference, journal)) await unlink(referencePath(file))
    if ((await readStagingRegistration(file))?.directory === directory)
      await unlink(stagingPath(file))
  }
}
