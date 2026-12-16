# テストと配布物の検証

開発環境の準備は [CONTRIBUTING.md](../.github/CONTRIBUTING.md) を参照してください。依存関係のインストール後、リポジトリのルートで実行します。

```sh
pnpm test
pnpm test --project unit
pnpm test --project e2e
pnpm lint
pnpm typecheck
```

`pnpm test` は単体テストと E2E テストの両方を実行します。プロジェクトごとの対象ファイルは [Vitest の設定](../vitest.config.ts) で確認できます。

| 変更箇所                                           | 関連するテスト                                                                                                                        |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| AWS CLI の実行とエラー処理                         | [AWS CLI の呼び出し](../src/utils/__tests__/aws-cli.test.ts)                                                                          |
| 入力検証、プロファイル選択、STS に渡す値           | [`mfa()` のテスト](../src/__tests__/mfa.test.ts)                                                                                      |
| 元プロファイルへの保存、ロック、作業用コピー、復旧 | [元プロファイルのテスト](../src/__tests__/source-profile.test.ts) と [保存・復旧のテスト](../src/utils/__tests__/credentials.test.ts) |
| CLI の引数、終了コード、保存結果                   | [CLI E2E テスト](../src/__tests__/cli.e2e.test.ts)                                                                                    |

CLI E2E はテスト内で CLI をビルドし、独立した子プロセスで起動します。[`fake-aws.mjs`](../src/__tests__/fixtures/fake-aws.mjs) を `aws` として見つけるように `PATH` を設定し、`AWS_CONFIG_FILE` と `AWS_SHARED_CREDENTIALS_FILE` を一時ファイルに向けます。認証情報には架空の値を使います。保存異常のテストでは、作業用コピーに `region` が反映された後で `output` の書き込みを失敗させ、終了後の設定と認証情報を確認します。 [保存と復旧の設計](profile-storage.md)

## CI と配布用パッケージ

[CI](../.github/workflows/ci.yaml) では Node.js 24 系・26 系の最新パッチを対象に、Linux・macOS・Windows で `pnpm test` を実行します。Linux の両系列では、配布用 tarball も検証します。手元の Linux では次のコマンドで同じ検証を実行できます。

```sh
node .github/scripts/test-package.mjs
```

[検証スクリプト](../.github/scripts/test-package.mjs) は `npm pack` で作った tarball を空の一時プロジェクトにインストールし、`aws-mfa --help`、公開パッケージからの `mfa()` のインポート、代替 AWS CLI を使った一時認証情報の保存を確認します。

## AWS CLI v2 の互換性テスト

Linux の CI では、ランナーに付属する AWS CLI v2 で `configure get`・`set` と STS のファイル引数を検証します。手元で実行する場合は、AWS CLI v2 を `PATH` から実行できる状態で、次のコマンドを使います。 [互換性テスト](../.github/scripts/test-aws-cli.mjs)

```sh
node .github/scripts/test-aws-cli.mjs
```

設定と認証情報ファイルは一時ディレクトリに隔離します。STS は `--generate-cli-skeleton output` でファイル引数を検証し、AWS へ API リクエストを送りません。

AWS CLI が生成する応答例には、実際の応答モデルの最小長を満たさないアクセスキー ID が含まれます。有効なコードを確認するテストでは、テスト専用のモデルで応答のこの項目だけを調整し、リクエストの検証には AWS CLI に付属のモデルを使います。
