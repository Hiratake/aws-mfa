# aws-mfa

[![ci](https://github.com/Hiratake/aws-mfa/actions/workflows/ci.yaml/badge.svg)](https://github.com/Hiratake/aws-mfa/actions/workflows/ci.yaml)
![version](https://img.shields.io/npm/v/%40hiratake%2Faws-mfa)
![license](https://img.shields.io/npm/l/%40hiratake%2Faws-mfa)

AWS の多要素認証（MFA）で取得した一時認証情報を管理するツールです。

## 🚀 Installation

Node.js 24 以降が必要です。次のコマンドでインストールします。

```sh
npm install -g @hiratake/aws-mfa
```

## ✨ Usage

事前に AWS CLI をセットアップします。

1. AWS CLI をインストールします。
2. [`aws configure`](https://docs.aws.amazon.com/cli/latest/userguide/cli-configure-files.html) を実行し、アクセスキー ID とシークレットアクセスキーを設定します。

設定が完了したら、次の手順で一時認証情報を取得します。

1. `aws-mfa` を実行します。
2. 使用する AWS プロファイルを選択します。
3. MFA コードを入力します。
4. 一時認証情報が、元のプロファイル名に `-mfa` を付けたプロファイル（例 `your-profile-mfa`）に保存されます。
5. AWS CLI のコマンドを実行するときに、`aws --profile [your-profile]-mfa [command]` のように作成されたプロファイルを指定します。

### リージョンの指定

`aws-mfa --profile your-profile --region ap-northeast-1` のように `--region` を明示すると、AWS STS の呼び出しにそのリージョンを指定し、作成される `your-profile-mfa` にも同じリージョンを保存します。ライブラリの `mfa()` に渡す `region` も同じように動作します。

リージョンを省略した場合、STS に使うリージョンの選択は AWS CLI に委ねます。保存先には、元のプロファイルに設定されているリージョン、または未設定時に対話で入力したリージョンを保存します。

## 📃 License

MIT
