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

元のプロファイルにリージョンや MFA デバイスのシリアル番号（`mfa_serial`）が未設定で、対話で入力した場合は、その値が元のプロファイルにも保存されます。

### MFA コードの入力

`--code` で渡した値は `aws-mfa` 自体の起動引数に含まれます。MFA コードを起動引数に載せたくない場合は、対話端末で `--code` を省略して実行し、入力を求められたらコードを入力してください。

```sh
aws-mfa --profile your-profile
```

### リージョンの指定

`aws-mfa --profile your-profile --region ap-northeast-1` のように `--region` を明示すると、AWS STS の呼び出しにそのリージョンを指定し、作成される `your-profile-mfa` にも同じリージョンを保存します。ライブラリの `mfa()` に渡す `region` も同じように動作します。

リージョンを省略した場合、STS に使うリージョンの選択は AWS CLI に委ねます。保存先には、元のプロファイルに設定されているリージョン、または未設定時に対話で入力したリージョンを保存します。

### AWS CLI 標準コマンドとの使い分け

ターミナルで MFA コードを入力し、一時認証情報を指定のプロファイルに保存する場合は、対応する AWS CLI の `aws configure mfa-login` を使えます。次の例では `your-profile` から取得した認証情報を `your-profile-mfa` に保存します（[AWS CLI のコマンドリファレンス](https://docs.aws.amazon.com/cli/latest/reference/configure/mfa-login.html)）。

```sh
aws configure mfa-login --profile your-profile --update-profile your-profile-mfa
```

`aws-mfa` は、一覧から元のプロファイルを選び、保存先を `<profile>-mfa` にそろえたいときに使えます。MFA コードを引数で渡すには `--code` を使い、Node.js から呼び出すには `mfa()` を使います。

### Node.js から使う

プロジェクトにパッケージをインストールします。上記と同じように AWS CLI のセットアップが必要です。

```sh
npm install @hiratake/aws-mfa
```

次の例を `mfa-example.mjs` として保存し、`node mfa-example.mjs` で実行します。`your-profile` には設定済みの AWS プロファイル名を指定してください。

```js
import { mfa } from '@hiratake/aws-mfa'

const { profile, expiration } = await mfa({
  profile: 'your-profile',
  serialNumber: '',
  code: '',
  quiet: false,
})

console.log(profile, expiration)
```

この例では、`serialNumber` の空文字で元のプロファイルの `mfa_serial` を参照し、`code` の空文字で MFA コードの入力を求めます。コードをプログラムから渡す場合は、先頭のゼロを保持できるよう文字列で指定してください。認証に成功すると、保存先のプロファイル名と一時認証情報の有効期限が返ります。

## 📃 License

MIT
