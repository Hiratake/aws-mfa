# 🌟 Contributing

プロジェクトへの貢献をご検討くださりありがとうございます 🙏  
開発・編集に参加される場合は、本ドキュメントをお読みください 👀

## 📩 Create an Issue

新機能の提案、不具合や誤字・脱字の報告は、このリポジトリの Issues に記載してください。

重複を避けるため、既に存在している Issue がないか確認をおねがいします。また、複数の問題がある場合は、それぞれ個別に追加してください。

## 🚀 Send a Pull Request

単純な誤字や小さな変更でも、プルリクエストは大歓迎です！  
[コントリビューター行動規範](./CODE_OF_CONDUCT.md) に反する内容を含むプルリクエストは受け入れておりません。ご注意ください。

### 💬 Commit Conventions

コミットメッセージの規約として [Conventionaal Commits](https://www.conventionalcommits.org/ja/v1.0.0/) および [@commitlint/config-conventional](https://github.com/conventional-changelog/commitlint/tree/master/%40commitlint/config-conventional) を採用しています。  
許容されている型は以下のとおりです。

- **feat** - 新しい機能の追加。
- **fix** - 不具合の修正。（小さな変更は chore を使用）
- **docs** - ドキュメントの更新。
- **perf** - パフォーマンスの改善。
- **refactor** - リファクタリング。機能に変化のない修正。
- **style** - コードスタイルの変更。スペースやインデントの調整や Lint エラーの修正。
- **build** - ビルドに関連する変更。
- **ci** - CI に関連する変更。
- **test** - テストに関連する変更。
- **revert** - コミットの取り消し。
- **chore** - その他の変更。 typo の修正などの小さな変更。

通常の PR は Squash merge し、PR のタイトルと説明をコミットメッセージに使います。破壊的変更ではタイトルに `!` を付け、説明に `BREAKING CHANGE:` と変更内容を記載します。

### ⌨️ IDE Setup

このプロジェクトでは、 [Visual Studio Code](https://code.visualstudio.com/) の使用を推奨しています。  
推奨する拡張機能は `.vscode/extensions.json` に記載しておりますので、適宜インストールするなどの対応をおねがいいたします。

### 📦️ Package Manager

このプロジェクトでは、パッケージマネージャーに [pnpm](https://pnpm.io/ja/) を採用しています。`npm` や `yarn` を使用している場合は、ご変更ください。

[mise](https://mise.jdx.dev/) を使用している場合は `mise install` を実行し、リポジトリで使用しているバージョンの Node.js、pnpmをインストールすることができます。

パッケージマネージャーの準備ができたら、以下の手順で環境構築を行ってください。

1. リポジトリを [Fork](https://docs.github.com/ja/github/getting-started-with-github/fork-a-repo) し、ローカルへ [clone](https://docs.github.com/ja/github/creating-cloning-and-archiving-repositories/cloning-a-repository) します。
2. `pnpm install` を実行し、必要なパッケージをインストールします。
3. 開発を開始します。

インストールされているパッケージは、GitHub 上で [Renovate](https://www.mend.io/renovate/) を用いて更新するか、`pnpm up --latest` コマンドを用いて更新してください。

### ✨️ Linter and Formatter

このプロジェクトでは、 [ESLint](https://eslint.org/) でコードのリンティング、 [Prettier](https://prettier.io/) でコードの整形を行っています。  
これらは、 Git のコミット時に自動的に実行され、適用されます。ただし、 `pnpm install` を実行している場合に限ります。

プロジェクトによっては `ESLint` でコードの整形まで行っているものもありますが、このプロジェクトではそのような設定にはしておりません。

## 📚 Developer Documentation

- [AWS プロファイルの保存と復旧](../docs/profile-storage.md)
- [テストと配布物の検証](../docs/testing.md)

## 🏷️ Release

Release Please は `main` のコミットから次のバージョンを判定し、`package.json` と `CHANGELOG.md` を更新するリリース PR を作成します。公開したいタイミングで、必須チェックがすべて成功したリリース PR をマージします。

Release ワークフローは、作成された GitHub Release のタグが指すコミットで CI を実行します。CI、バージョンの照合、署名監査が成功すると、npm Trusted Publishing で公開します。CI または npm 公開ジョブが失敗した場合は、原因を確認してから同じワークフロー実行の **Re-run failed jobs** を選びます。

### ⚙️ Repository Settings

1. **Settings → General → Pull Requests** で Squash merge を有効にし、既定のコミットメッセージを **Pull request title and description** に設定します。
2. **Settings → Actions → General** で **Allow GitHub Actions to create and approve pull requests** を有効にします。Release Please が作成・更新した PR で **Approve workflows to run** が表示されたら承認し、チェックを実行します。
3. **Settings → Rules → Rulesets** で `main` を対象とする有効なブランチルールセットを作成します。**Require a pull request before merging** と **Require status checks to pass before merging** を選びます。通常の PR で一度チェックを実行し、Checks に表示された `Lint`、`Typecheck`、`Build`、`Semantic Title` の実際の名前を登録します。リリース用のバイパスは不要です。
4. テスト用 PR で、たとえば Conventional Commits に沿わないタイトルがマージをブロックし、タイトルを直してすべてのチェックが通るとマージできることを確認します。
5. npm の Trusted Publisher で、所有者 `Hiratake`、リポジトリ `aws-mfa`、ワークフローファイル `release.yaml` を確認します。Allowed actions が表示される場合は `npm publish` が許可されていることも確認します。
