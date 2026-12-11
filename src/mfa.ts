import type { MFAOptions, MFAReturn } from './types'
import { consola } from 'consola'
import { exec } from './utils/aws-cli'
import { updateCredentials } from './utils/credentials'

export const mfa = async (options: MFAOptions): Promise<MFAReturn> => {
  /** 設定済みプロファイルリスト */
  const profiles = await getProfiles()
  /** 使用するプロファイル名 */
  let profile = options.profile
  /** 明示されたリージョン */
  const requestedRegion = options.region
  /** シリアルナンバー */
  let serialNumber = options.serialNumber
  /** MFAコード */
  let code = options.code

  if (profile) {
    // 指定されたプロファイルが存在するか確認
    if (!profiles.find((item) => item === profile)) {
      throw new Error('Specified profile not found.')
    }
  } else {
    // プロファイルを選択
    const input = await consola.prompt('Select a profile', {
      type: 'select',
      options: profiles,
    })
    profile = input
  }

  /** 作成するプロファイル名 */
  const mfaProfile = getNewProfileName(profile)

  /** 保存先プロファイルに設定するリージョン */
  const region = requestedRegion || (await resolveRegion(profile))

  if (!serialNumber) {
    serialNumber = await resolveMFASerialNumber(profile)
  }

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
    for (const [key, value] of Object.entries({
      aws_access_key_id: token.AccessKeyId,
      aws_secret_access_key: token.SecretAccessKey,
      aws_session_token: token.SessionToken,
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
    .split('\n')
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

/**
 * リージョンを取得し、取得できない場合は入力された値をプロファイルに保存する
 * @param profile プロファイル名
 * @returns 使用するリージョン
 */
const resolveRegion = async (
  profile: MFAOptions['profile'],
): Promise<string> => {
  try {
    return await getRegion(profile)
  } catch {
    // リージョンを設定
    const input = await consola.prompt('Enter your region', {
      type: 'text',
      placeholder: 'ap-northeast-1',
    })
    if (!input) {
      throw new Error('Invalid region.')
    }
    await exec(['configure', 'set', 'region', input, '--profile', profile])
    return input.trim()
  }
}

/**
 * 指定したプロファイルに設定されたリージョンを取得する
 * @param profile プロファイル名
 * @returns 設定済みのリージョン
 */
const getRegion = async (profile: MFAOptions['profile']): Promise<string> => {
  const stdout = await exec([
    'configure',
    'get',
    'region',
    '--profile',
    profile,
    '--output',
    'text',
  ])
  return stdout.trim()
}

/**
 * MFA シリアル番号を取得し、取得できない場合は入力された値をプロファイルに保存する
 * @param profile プロファイル名
 * @returns 使用する MFA シリアル番号
 */
const resolveMFASerialNumber = async (
  profile: MFAOptions['profile'],
): Promise<string> => {
  try {
    return await getMFASerialNumber(profile)
  } catch {
    // シリアルナンバーを設定
    const input = await consola.prompt('Enter your MFA serial number', {
      type: 'text',
      placeholder: 'arn:aws:iam::123456789012:mfa/user',
    })
    if (!/^arn:aws:iam::\d{12}:mfa\//.test(input)) {
      throw new Error('Invalid MFA serial number.')
    }
    await exec(['configure', 'set', 'mfa_serial', input, '--profile', profile])
    return input.trim()
  }
}

/**
 * 指定したプロファイルに設定されたシリアルナンバーを取得する
 * @param profile プロファイル名
 * @returns 設定済みのシリアルナンバー
 */
const getMFASerialNumber = async (
  profile: MFAOptions['profile'],
): Promise<string> => {
  const stdout = await exec([
    'configure',
    'get',
    'mfa_serial',
    '--profile',
    profile,
  ])
  return stdout.trim()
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
