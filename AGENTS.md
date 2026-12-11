# Agent Instructions

このファイルは、Codex、Claude Code、GitHub Copilot などの AI ツールが、このリポジトリで作業するための案内です。

## Project Overview

`@hiratake/aws-mfa` は、AWS CLI を使って AWS STS から MFA 付きの一時認証情報を取得し、元のプロファイル名に `-mfa` を付けたプロファイルに保存する TypeScript 製のツールです。`aws-mfa` コマンドと、パッケージからインポートできる `mfa()` を提供します。利用者向けの手順は [README.md](./README.md) を参照してください。

## Project Structure

```
/
├── src/
│   ├── types/
│   │   └── index.ts  # `MFAOptions` と `MFAReturn` の型定義
│   ├── utils/
│   │   ├── aws-cli.ts      # AWS CLI の呼び出しに使う子プロセス実行処理
│   │   └── credentials.ts  # 認証情報ファイルのロックと置き換え
│   ├── cli.ts        # CLI の引数、出力、終了ステータスを扱うエントリーポイント
│   ├── index.ts      # `mfa()` と関連する型を公開するエントリーポイント
│   └── mfa.ts        # プロファイルの選択、対話入力、AWS STS での認証、プロファイルへの保存
└── tsdown.config.mts # CLI とライブラリのビルド設定
```

## Commands

コマンドを実行するには Node.js および pnpm が動作する環境が必要です。各ツールの使用するバージョンは `mise.toml` に記載されています。  
[CI](./.github/workflows/ci.yaml) は `pnpm/setup` で Node.js 26 と [package.json](./package.json) の `packageManager` で指定した pnpm をセットアップします。

```bash
mise install      # 開発用の Node.js と pnpm をインストールする
pn install        # 開発に必要な依存関係をインストールする
```

```bash
pn aws-mfa --help # 開発用の CLI エントリーポイントからヘルプを表示する
pn build          # CLI、ライブラリ、型宣言を `dist/` に出力する
pn lint           # ESLint でコードをチェックする
pn lint:fix       # ESLint でコードを修正する
pn typechck       # TypeScript の型をチェックする
pn format         # Prettier でコードを整形する
pn test           # 全てのテストを実行する
```

## General Rules

- コメントや回答は、必ず日本語で行なってください。コードの識別子と CLI の表示文言は既存の英語表記に合わせます。
- 変数名や関数名、TypeScript の型定義など、コード実装に関しては英語で記述してください。ただし、コード内にコメントを追加する場合には、あまりにも不自然になる場合を除き極力日本語で記載してください。
- 作業を行う際、不明点がある場合には必ずユーザーに対して「こういうことですか？」と確認をしてから作業を進めるようにしてください。
- ユーザーから渡された仕様に不足がある場合には、実装前にユーザーへ質問をしてください。
- コードを変更する際に、変更量が 200 行を超過する可能性が高い場合は、事前に「この指示では変更量が 200 行を超える可能性がありますが、実行しますか？」とユーザーに確認をとるようにしてください。
- コードを新しく追加・変更する際には、まず何をするのか計画を立てた上で、ユーザーに「このような計画で進めようと思います」と提案してください。このとき、ユーザーから計画の修正を求められた場合には、計画を修正し、ユーザーへ再提案してください。
- コードの追加・変更を行なった際は、作業内容に応じて作業の最後に `pn lint`、`pn typecheck`、`pn format` を実行してください。
- 全てのコミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/) に従う必要があります。コミット種別は [CONTRIBUTING.md](./.github/CONTRIBUTING.md) を参照してください。

## Instruction Priority

指示が矛盾する場合は、以下の優先順位に従ってください。

1. ユーザーの明示的な指示
2. このファイルの指示
3. `.agents/docs/` 配下のタスク別ドキュメント
4. その他の慣例や推測

## References

タスクに基づいて、以下を読み込みます。全てのファイルを一度に読み込むのではなく、関連するものだけを読み込むようにしてください。

| ファイル名 | 対象 |
| :-- | :-- |
| [`.agents/docs/coding.md`](./.agents/docs/coding.md) | TypeScript のコードを記述・レビューする際に参照する（コーディング規約） |
| [`.agents/docs/testing.md`](./.agents/docs/testing.md) | テストを追加・変更するときに参照する（テストコードの規約） |

## Agent Skills

`.agents/skills/` 内に格納されているスキルを読み込み、その指示に従ってください。  
スキルは Node.js のパッケージをインストールする際に自動で追加されます。
