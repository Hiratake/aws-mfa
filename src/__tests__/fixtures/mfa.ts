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
