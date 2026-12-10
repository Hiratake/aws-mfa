# Testing

## 既存の検証コマンド

現時点では自動テスト用のスクリプトはありません。ローカルでは、リポジトリのルートで `mise install` を実行し、[mise.toml](../../mise.toml) で指定した Node.js と pnpm を用意します。その後、`pnpm install` で依存関係をインストールします。シェルで mise を有効化していない場合は、`mise exec -- pnpm install` のように各コマンドに `mise exec --` を付けて実行します。

[CI](../../.github/workflows/ci.yaml) は Node.js 26 と pnpm 12 で以下のコマンドを実行します。コードを変更したときは、同じコマンドで確認します。

```sh
pnpm lint
pnpm typecheck
pnpm build
```

CLI の起動、ヘルプの表示、引数の説明は以下のコマンドで確認できます。ヘルプの表示には AWS CLI や AWS 認証情報は不要です。

```sh
pnpm aws-mfa --help
node dist/cli.mjs --help
```

2 つ目のコマンドはビルド後に、配布される CLI のエントリーポイントを確認するために使います。Markdown のみを変更した場合は、リンク先と、記載したパスやコマンドが実装・設定と合っていることを確認します。

## AWS CLI との連携を確認する場合

- プロファイルの読み取り、AWS STS の応答、設定の書き込みは、子プロセス呼び出しのモックか、代替の `aws` コマンドを置いた一時ディレクトリを `PATH` の先頭に追加する方法で再現します。応答と入力には架空の値を使い、実際の AWS API は呼び出さないでください。
- 設定ファイルを使う場合は、`AWS_CONFIG_FILE` と `AWS_SHARED_CREDENTIALS_FILE` を一時ディレクトリ内のファイルに向けます。実際の AWS 認証情報を環境変数から引き継がず、作業後は検証用のファイルを削除します。
- 変更箇所に応じて、`<profile>-mfa` への保存、元のプロファイルへの書き込みの有無、存在しないプロファイルや AWS CLI エラー時の挙動、`--quiet` 時の出力と終了ステータスを確認します。
