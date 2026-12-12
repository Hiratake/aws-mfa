export type MFAOptions = {
  /** 使用するプロファイル名 */
  profile: string
  /** 明示すると STS 呼び出しと保存先プロファイルの両方に適用するリージョン */
  region?: string
  /** シリアルナンバー */
  serialNumber: string
  /** MFAコード */
  code: string
  /** @deprecated 互換性のため受け付けます。CLI の出力制御には `--quiet` を使用してください。 */
  quiet: boolean
}

/** mfa() に渡す入力。省略した項目は元のプロファイルまたは対話入力から取得します。 */
export type MFAInput = Partial<Omit<MFAOptions, 'quiet'>> & {
  /** @deprecated 互換性のため受け付けます。CLI の出力制御には `--quiet` を使用してください。 */
  quiet?: boolean
}

export type MFAReturn = {
  /** 作成されたプロファイル名 */
  profile: string
  /** 有効期限 */
  expiration: string
}
