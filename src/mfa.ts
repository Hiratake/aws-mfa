import type { MFAOptions, MFAReturn } from './types'
import { consola } from 'consola'
import { exec } from './utils/aws-cli'
import {
  checkProfileFilesReadable,
  recoverProfileFiles,
  updateCredentials,
} from './utils/credentials'
import { writeProfileCredentials } from './utils/credentials-file'

/** プロファイル選択に伴う想定内の終了を表す */
export class ProfileSelectionError extends Error {}

export const mfa = async (options: MFAOptions): Promise<MFAReturn> => {
  await recoverProfileFiles()
  /** 設定済みプロファイルリスト */
  const profiles = await getProfiles()
  /** 使用するプロファイル名 */
  let profile = options.profile
  /** 明示されたリージョン */
  const requestedRegion = options.region
  /** 明示されたシリアルナンバー */
  const requestedSerialNumber = options.serialNumber
  /** MFAコード */
  let code = options.code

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
  const configuredSerialNumber =
    requestedSerialNumber || (await getProfileSetting(profile, 'mfa_serial'))

  if (!configuredRegion || !configuredSerialNumber) {
    await checkProfileFilesReadable()
  }
  const region =
    configuredRegion || (await promptForProfileSetting(profile, 'region'))
  const serialNumber =
    configuredSerialNumber ||
    (await promptForProfileSetting(profile, 'mfa_serial'))

  if (!code) {
    code = await (async () => {
      const input = await consola.prompt('Enter your MFA code', {
        type: 'text',
        placeholder: '123456',
      })
      if (!/^\d{6}$/.test(input)) {
        throw new Error('Invalid MFA code.')
      }
      return input.trim()
    })()
  }

  /** AWS STS による一時的な認証情報 */
  const token = await getToken(profile, serialNumber, code, requestedRegion)

  await updateCredentials(async (env) => {
    const file = env.AWS_SHARED_CREDENTIALS_FILE
    if (!file) throw new Error('Missing staged credentials file.')
    await writeProfileCredentials(file, mfaProfile, {
      aws_access_key_id: token.AccessKeyId,
      aws_secret_access_key: token.SecretAccessKey,
      aws_session_token: token.SessionToken,
    })
    for (const [key, value] of Object.entries({
      region,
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

/**
 * プロファイルの一覧を取得する
 * @returns ~/.aws/credentials に設定されているプロファイルの配列
 */
const getProfiles = async () => {
  const stdout = await exec(['configure', 'list-profiles'])
  return stdout
    .split(/\r?\n/)
    .filter((profile) => profile)
    .filter((profile) => !/-mfa$/.test(profile))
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
    error: 'Invalid region.',
  },
  mfa_serial: {
    message: 'Enter your MFA serial number',
    placeholder: 'arn:aws:iam::123456789012:mfa/user',
    error: 'Invalid MFA serial number.',
  },
}

/** プロファイルの値を取得し、未登録や空欄は空文字として扱う */
const getProfileSetting = async (
  profile: string,
  setting: keyof typeof profileSettingPrompts,
) => {
  const stdout = await exec([
    'configure',
    'get',
    setting,
    '--profile',
    profile,
    '--output',
    'text',
  ])
  return stdout.trim()
}

/** 不足している値の対話入力を検証し、元のプロファイルに保存する */
const promptForProfileSetting = async (
  profile: string,
  setting: keyof typeof profileSettingPrompts,
) => {
  const prompt = profileSettingPrompts[setting]
  const input = await consola.prompt(prompt.message, {
    type: 'text',
    placeholder: prompt.placeholder,
  })
  const value = input?.trim()
  if (
    !value ||
    (setting === 'mfa_serial' && !/^arn:aws:iam::\d{12}:mfa\//.test(input))
  ) {
    throw new Error(prompt.error)
  }
  await exec(['configure', 'set', setting, input, '--profile', profile])
  return value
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
  const stdout = await exec([
    'sts',
    'get-session-token',
    '--serial-number',
    serialNumber,
    '--token-code',
    code,
    '--query',
    'Credentials',
    '--profile',
    profile,
    '--output',
    'json',
    ...(region ? ['--region', region] : []),
  ])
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
