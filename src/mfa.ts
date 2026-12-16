import type { MFAOptions, MFAReturn } from './types'
import { consola } from 'consola'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isatty } from 'node:tty'
import { exec } from './utils/aws-cli'
import {
  checkProfileFilesReadable,
  DestinationProfileConflictError,
  recoverProfileFiles,
  updateCredentials,
  updateProfileConfig,
} from './utils/credentials'
import { writeProfileCredentials } from './utils/credentials-file'

/** プロファイル選択に伴う想定内の終了を表す */
export class ProfileSelectionError extends Error {}

/** 対話端末なしで認証するために必要な引数を案内する */
export class InteractiveInputRequiredError extends Error {
  constructor(flags: string[]) {
    super(
      `Cannot prompt without an interactive terminal. Specify ${flags.join(', ')}.`,
    )
  }
}

export const mfa = async (options: MFAOptions): Promise<MFAReturn> => {
  await recoverProfileFiles()
  /** 設定済みプロファイルリスト */
  const profiles = (await getProfiles()).filter(
    (profile) => !profile.endsWith('-mfa'),
  )
  /** 使用するプロファイル名 */
  let profile = options.profile
  /** 明示されたリージョン */
  const requestedRegion = options.region
  /** 明示されたコードは対話前に検証する */
  const requestedCode =
    options.code === '' || options.code === undefined
      ? undefined
      : validateMfaCode(options.code)

  if (profile) {
    // 指定されたプロファイルが存在するか確認
    if (!profiles.find((item) => item === profile)) {
      throw new Error('Specified profile not found.')
    }
  } else {
    if (!profiles.length) {
      throw new ProfileSelectionError(
        'No eligible AWS profiles found. Run aws configure to set up a source profile.',
      )
    }
    if (!isatty(0)) {
      throw new InteractiveInputRequiredError(
        requestedCode ? ['--profile'] : ['--profile', '--code'],
      )
    }
    // プロファイルを選択
    const input = await consola.prompt('Select a profile', {
      type: 'select',
      options: profiles,
      cancel: 'undefined',
    })
    if (input === undefined) {
      throw new ProfileSelectionError('Profile selection cancelled.')
    }
    profile = input
  }

  /** 作成するプロファイル名 */
  const mfaProfile = getNewProfileName(profile)

  /** プロファイルに保存された値は、対話や保存を始める前に読み取る */
  const configuredRegion =
    requestedRegion || (await getProfileSetting(profile, 'region'))
  const serialNumberInput =
    options.serialNumber === '' || options.serialNumber === undefined
      ? await getProfileSetting(profile, 'mfa_serial')
      : options.serialNumber
  const configuredSerialNumber =
    serialNumberInput === '' ? '' : validateMfaSerialNumber(serialNumberInput)

  if (!configuredRegion || !configuredSerialNumber) {
    await checkProfileFilesReadable()
  }
  if (!isatty(0)) {
    const missing = []
    if (!configuredRegion) missing.push('--region')
    if (!configuredSerialNumber) missing.push('--serialNumber')
    if (!requestedCode) missing.push('--code')
    if (missing.length) throw new InteractiveInputRequiredError(missing)
  }
  const region = configuredRegion || (await promptForProfileSetting('region'))
  const serialNumber =
    configuredSerialNumber || (await promptForProfileSetting('mfa_serial'))

  const code =
    requestedCode ??
    validateMfaCode(
      await consola.prompt('Enter your MFA code', {
        type: 'text',
        placeholder: '123456',
      }),
    )

  // MFA 入力がそろってから、対話で補った設定を元のプロファイルに保存する
  if (!configuredRegion || !configuredSerialNumber) {
    await updateProfileConfig(async (env) => {
      if (!configuredRegion)
        await saveMissingSetting(profile, 'region', region, env)
      if (!configuredSerialNumber)
        await saveMissingSetting(profile, 'mfa_serial', serialNumber, env)
    })
  }

  /** AWS STS による一時的な認証情報 */
  const token = await getToken(profile, serialNumber, code, requestedRegion)

  await updateCredentials(async (env) => {
    await checkDestinationProfile(mfaProfile, env)
    const file = env.AWS_SHARED_CREDENTIALS_FILE
    if (!file) throw new Error('Missing staged credentials file.')
    await writeProfileCredentials(file, mfaProfile, {
      aws_access_key_id: token.AccessKeyId,
      aws_secret_access_key: token.SecretAccessKey,
      aws_session_token: token.SessionToken,
    })
    for (const [key, value] of Object.entries({
      region: configuredRegion || region.trim(),
      output: 'json',
    })) {
      await exec(['configure', 'set', key, value, '--profile', mfaProfile], {
        allowStderr: true,
        env,
      })
    }
  })

  return { profile: mfaProfile, expiration: token.Expiration }
}

/** AWS CLI が参照する設定と認証情報からプロファイル名を取得する */
const getProfiles = async (env?: NodeJS.ProcessEnv) => {
  const stdout = env
    ? await exec(['configure', 'list-profiles'], { env })
    : await exec(['configure', 'list-profiles'])
  return stdout.split(/\r?\n/).filter(Boolean)
}

/** 共有認証情報より先に使われる認証方式が保存先に設定されていないか確認する */
const checkDestinationProfile = async (
  profile: string,
  env: NodeJS.ProcessEnv,
) => {
  if (!(await getProfiles(env)).includes(profile)) return

  const keys = [
    'role_arn',
    'web_identity_token_file',
    'sso_account_id',
    'sso_role_name',
  ] as const
  for (const key of keys) {
    const output = await exec(
      ['configure', 'get', key, '--profile', profile, '--output', 'text'],
      { env },
    )
    // 未登録は出力なし。空欄で登録されている場合は AWS CLI が改行を返す
    if (output !== '') {
      throw new DestinationProfileConflictError(
        `Cannot save temporary credentials to profile "${profile}": ${key} is configured. Choose a source profile with a different destination.`,
      )
    }
  }
}

/**
 * 新たに作成するプロファイル名を生成する
 * @param profile プロファイル名
 * @returns プロファイル名に `-mfa` を付与したプロファイル名
 */
const getNewProfileName = (
  profile: MFAOptions['profile'],
): MFAOptions['profile'] => {
  return `${profile}-mfa`
}

/** 未設定の項目を入力する際の表示文言 */
const profileSettingPrompts = {
  region: {
    message: 'Enter your region',
    placeholder: 'ap-northeast-1',
  },
  mfa_serial: {
    message: 'Enter your MFA serial number',
    placeholder: 'arn:aws:iam::123456789012:mfa/user',
  },
}

/** 先頭のゼロを保持し、STS が受け付ける半角数字6桁にそろえる */
const validateMfaCode = (input: unknown) => {
  const code = typeof input === 'string' ? input.trim() : ''
  if (!/^[0-9]{6}$/.test(code)) throw new Error('Invalid MFA code.')
  return code
}

/** STS の文字種と長さの制約を、仮想デバイスの ARN とハードウェアの番号に適用する */
const validateMfaSerialNumber = (input: unknown) => {
  const serialNumber = typeof input === 'string' ? input.trim() : ''
  if (!/^[A-Za-z0-9_+=/:,.@-]{9,256}$/.test(serialNumber))
    throw new Error('Invalid MFA serial number.')
  return serialNumber
}

/** プロファイルの値を取得し、未登録や空欄は空文字として扱う */
const getProfileSetting = async (
  profile: string,
  setting: keyof typeof profileSettingPrompts,
  env?: NodeJS.ProcessEnv,
) => {
  const stdout = await exec(
    ['configure', 'get', setting, '--profile', profile, '--output', 'text'],
    env && { env },
  )
  return stdout.trim()
}

/** ロック取得後の作業用コピーを確認し、対話中に保存された値を保護する */
const saveMissingSetting = async (
  profile: string,
  setting: keyof typeof profileSettingPrompts,
  value: string,
  env: NodeJS.ProcessEnv,
) => {
  const current = await getProfileSetting(profile, setting, env)
  if (!current) {
    await exec(['configure', 'set', setting, value, '--profile', profile], {
      env,
    })
  } else if (current !== value.trim()) {
    throw new Error(
      'AWS profile settings changed during input. Run aws-mfa again.',
    )
  }
}

/** 不足している値を対話で受け取り、検証する */
const promptForProfileSetting = async (
  setting: keyof typeof profileSettingPrompts,
) => {
  const prompt = profileSettingPrompts[setting]
  const input = await consola.prompt(prompt.message, {
    type: 'text',
    placeholder: prompt.placeholder,
  })
  if (setting === 'mfa_serial') return validateMfaSerialNumber(input)
  if (typeof input !== 'string' || !input.trim())
    throw new Error('Invalid region.')
  return input
}

/** AWS CLI が読み込む MFA コードのファイルを呼び出し中だけ保持する */
const withMfaCodeFile = async (
  code: string,
  run: (file: string) => Promise<string>,
) => {
  const directory = await mkdtemp(resolve(tmpdir(), 'aws-mfa-code-'))
  try {
    const file = join(directory, 'token')
    await writeFile(file, code, { mode: 0o600, flag: 'wx' })
    return await run(file)
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 })
  }
}

/**
 * AWS STS から一時的な認証情報を取得する
 * @param profile 使用するプロファイル名
 * @param serialNumber シリアルナンバー
 * @param code MFAコード
 * @param region 明示的に指定された場合に STS へ渡すリージョン
 * @returns 一時的な認証情報
 */
const getToken = async (
  profile: MFAOptions['profile'],
  serialNumber: string,
  code: string,
  region?: string,
) => {
  const stdout = await withMfaCodeFile(code, (file) =>
    exec([
      'sts',
      'get-session-token',
      '--serial-number',
      serialNumber,
      '--token-code',
      `file://${file}`,
      '--query',
      'Credentials',
      '--profile',
      profile,
      '--output',
      'json',
      ...(region ? ['--region', region] : []),
    ]),
  )
  /** AWS CLI の応答を、エラーに応答本文が含まれないように読み取る */
  let token: unknown
  try {
    token = JSON.parse(stdout)
  } catch {
    throw new Error('Failed to read temporary credentials.')
  }
  if (!token || typeof token !== 'object') {
    throw new Error('Failed to get temporary credentials.')
  }
  const { AccessKeyId, SecretAccessKey, SessionToken, Expiration } =
    token as Record<string, unknown>
  if (
    typeof AccessKeyId !== 'string' ||
    !AccessKeyId ||
    typeof SecretAccessKey !== 'string' ||
    !SecretAccessKey ||
    typeof SessionToken !== 'string' ||
    !SessionToken ||
    typeof Expiration !== 'string' ||
    !Expiration
  ) {
    throw new Error('Failed to get temporary credentials.')
  }
  return { AccessKeyId, SecretAccessKey, SessionToken, Expiration }
}
