import type { MFAOptions } from '../../index'

/** すべての認証オプションを指定した場合の入力 */
export const mfaOptions = {
  profile: 'example',
  region: 'ap-northeast-1',
  serialNumber: 'arn:aws:iam::123456789012:mfa/example',
  code: '123456',
  quiet: false,
} satisfies MFAOptions

/** AWS STS が返す架空の一時認証情報 */
export const credentials = {
  AccessKeyId: 'example-access-key',
  SecretAccessKey: 'example-secret-key',
  SessionToken: 'example-session-token',
  Expiration: '2026-01-01T12:00:00Z',
}

/** リージョンと MFA シリアル番号の取得・入力・保存に使うテストデータ */
export const profileSettings = [
  {
    label: 'リージョン',
    option: 'region',
    setting: 'region',
    input: 'ap-northeast-3',
    lookupCommand: [
      'configure',
      'get',
      'region',
      '--profile',
      'example',
      '--output',
      'text',
    ],
    expectedArguments: [
      'configure',
      'set',
      'region',
      'ap-northeast-3',
      '--profile',
      'example-mfa',
    ],
    invalidInput: '',
    validationError: 'Invalid region.',
  },
  {
    label: 'MFA シリアル番号',
    option: 'serialNumber',
    setting: 'mfa_serial',
    input: 'arn:aws:iam::123456789012:mfa/another-device',
    lookupCommand: [
      'configure',
      'get',
      'mfa_serial',
      '--profile',
      'example',
      '--output',
      'text',
    ],
    expectedArguments: [
      'sts',
      'get-session-token',
      '--serial-number',
      'arn:aws:iam::123456789012:mfa/another-device',
    ],
    invalidInput: 'invalid-serial-number',
    validationError: 'Invalid MFA serial number.',
  },
] as const
