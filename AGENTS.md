# Agent Instructions

このファイルは、Codex、Claude Code、GitHub Copilot などの AI ツールが、このリポジトリで作業するための案内です。

## Project Overview

`@hiratake/aws-mfa` は、AWS CLI を使って AWS STS から MFA 付きの一時認証情報を取得し、元のプロファイル名に `-mfa` を付けたプロファイルに保存する TypeScript 製のツールです。`aws-mfa` コマンドと、パッケージからインポートできる `mfa()` を提供します。利用者向けの手順は [README.md](./README.md) を参照してください。

## Project Structure

| パス | 役割 |
| :-- | :-- |
| `src/cli.ts` | CLI の引数、出力、終了ステータスを扱うエントリーポイント |
| `src/index.ts` | `mfa()` と関連する型を公開するエントリーポイント |
| `src/mfa.ts` | プロファイルの選択、対話入力、AWS STS での認証、プロファイルへの保存 |
| `src/types/index.ts` | `MFAOptions` と `MFAReturn` の型定義 |
| `src/utils/index.ts` | AWS CLI の呼び出しに使う子プロセス実行処理 |
| `tsdown.config.mts` | CLI とライブラリのビルド設定 |

## Commands

Node.js と pnpm の開発用バージョンは [mise.toml](./mise.toml) に固定しています。[CI](./.github/workflows/ci.yaml) は `pnpm/setup` で Node.js 26 と [package.json](./package.json) の `packageManager` で指定した pnpm をセットアップします。

| コマンド | 用途 |
| :-- | :-- |
| `mise install` | 開発用の Node.js と pnpm をインストールする |
| `pnpm install` | 開発に必要な依存関係をインストールする |
| `pnpm lint` | ESLint でコードを検査する |
| `pnpm typecheck` | TypeScript の型を検査する |
| `pnpm build` | CLI、ライブラリ、型宣言を `dist/` に出力する |
| `pnpm aws-mfa --help` | 開発用の CLI エントリーポイントからヘルプを表示する |

## General Rules

- 作業計画や回答、ドキュメントの説明は日本語で記述します。コードの識別子と CLI の表示文言は既存の英語表記に合わせます。
- 振る舞いを変更する場合は、CLI と公開 API のどちらに影響するかを確認します。変更後に実施できた検証と、未実施の検証があればその理由を報告します。
- 検証には架空の入力と隔離した作業用ファイルを使います。実際の AWS プロファイルや認証情報の取り扱いは [検証ガイド](./.agents/docs/testing.md) に従ってください。
- コミットメッセージは Conventional Commits に従います。貢献手順とコミット種別は [CONTRIBUTING.md](./.github/CONTRIBUTING.md) を参照してください。

## References

作業に関連するガイドを参照してください。

| ガイド | 参照する作業 |
| :-- | :-- |
| [コーディング規約](./.agents/docs/coding.md) | TypeScript の実装やレビュー、CLI や公開 API の変更 |
| [検証ガイド](./.agents/docs/testing.md) | 変更後の確認、AWS CLI との連携やプロファイル更新の検証 |
