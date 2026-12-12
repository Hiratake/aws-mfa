## [1.1.5](https://github.com/Hiratake/aws-mfa/compare/v1.1.4...v1.1.5) (2026-03-23)


### Bug Fixes

* **deps:** update all non-major dependencies ([#92](https://github.com/Hiratake/aws-mfa/issues/92)) ([abdc011](https://github.com/Hiratake/aws-mfa/commit/abdc01104245067ca462a0e5faaa333256ecdfe2))

## [2.0.1](https://github.com/Hiratake/aws-mfa/compare/v2.0.0...v2.0.1) (2026-12-12)


### Bug Fixes

* シェルを介さず AWS CLI を実行しエラー出力から秘密値を除く ([#146](https://github.com/Hiratake/aws-mfa/issues/146)) ([2209e1a](https://github.com/Hiratake/aws-mfa/commit/2209e1a25774ca842155ca58c9db0c395b12cb62))
* プロファイル一覧で CRLF の改行に対応する ([#152](https://github.com/Hiratake/aws-mfa/issues/152)) ([2d34c6b](https://github.com/Hiratake/aws-mfa/commit/2d34c6bca9c30c59a45d0cf91b0261f8994df380))
* プロファイル設定の未登録と読み取りエラーを区別する ([#150](https://github.com/Hiratake/aws-mfa/issues/150)) ([c435cb7](https://github.com/Hiratake/aws-mfa/commit/c435cb771168d3da458014b525cbeb095afdc233))
* 一時認証情報をまとめて安全に更新する ([#148](https://github.com/Hiratake/aws-mfa/issues/148)) ([68093bd](https://github.com/Hiratake/aws-mfa/commit/68093bd17a5edc0eebfeb282d713fb61db169c32))
* 強制終了で解放される OS の保存ロックを使う ([#153](https://github.com/Hiratake/aws-mfa/issues/153)) ([aace986](https://github.com/Hiratake/aws-mfa/commit/aace9868febe202310c6ae3df1b34c09aaa688f3))
* 明示したリージョンを STS 呼び出しにも適用する ([#149](https://github.com/Hiratake/aws-mfa/issues/149)) ([4db4af6](https://github.com/Hiratake/aws-mfa/commit/4db4af693a9bdb90b8ed7abef49b466a982aaaa9))
* 認証情報の保存に失敗したら設定ファイルを復元する ([#154](https://github.com/Hiratake/aws-mfa/issues/154)) ([940a737](https://github.com/Hiratake/aws-mfa/commit/940a737b5156a29dc7a295579f60928b5b491607))

## [2.0.0](https://github.com/Hiratake/aws-mfa/compare/v1.1.5...v2.0.0) (2026-12-11)


### ⚠ BREAKING CHANGES

* Node.js 24 以降が必要です。

### Bug Fixes

* **ci:** npm の署名監査を修正 ([#137](https://github.com/Hiratake/aws-mfa/issues/137)) ([9d35d03](https://github.com/Hiratake/aws-mfa/commit/9d35d03e5a54ae3b585480598314c3ef9af4cf41))


### Miscellaneous Chores

* 対応する Node.js の最低バージョンを 24 に引き上げ ([#136](https://github.com/Hiratake/aws-mfa/issues/136)) ([b427d62](https://github.com/Hiratake/aws-mfa/commit/b427d628f514100b51169382e12f9bc5bd4e9365))

## [1.1.4](https://github.com/Hiratake/aws-mfa/compare/v1.1.3...v1.1.4) (2025-10-20)


### Bug Fixes

* **deps:** 依存関係を更新 ([#75](https://github.com/Hiratake/aws-mfa/issues/75)) ([176573c](https://github.com/Hiratake/aws-mfa/commit/176573c180b11ebd73f4b6b021a43c422b4872d3))

## [1.1.3](https://github.com/Hiratake/aws-mfa/compare/v1.1.2...v1.1.3) (2025-07-29)


### Bug Fixes

* **deps:** update all non-major dependencies ([#55](https://github.com/Hiratake/aws-mfa/issues/55)) ([5972a0d](https://github.com/Hiratake/aws-mfa/commit/5972a0d3a92dfa40b344ae46bf503462ebdb3c93))
* npmjsに認証バッジを追加する ([#54](https://github.com/Hiratake/aws-mfa/issues/54)) ([109fa19](https://github.com/Hiratake/aws-mfa/commit/109fa192b3c79ba490dc60cda2e545240b9254ac))

## [1.1.3](https://github.com/Hiratake/aws-mfa/compare/v1.1.2...v1.1.3) (2025-07-29)


### Bug Fixes

* **deps:** update all non-major dependencies ([#55](https://github.com/Hiratake/aws-mfa/issues/55)) ([5972a0d](https://github.com/Hiratake/aws-mfa/commit/5972a0d3a92dfa40b344ae46bf503462ebdb3c93))
* npmjsに認証バッジを追加する ([#54](https://github.com/Hiratake/aws-mfa/issues/54)) ([109fa19](https://github.com/Hiratake/aws-mfa/commit/109fa192b3c79ba490dc60cda2e545240b9254ac))

## [1.1.2](https://github.com/Hiratake/aws-mfa/compare/v1.1.1...v1.1.2) (2025-04-14)


### Bug Fixes

* **deps:** update all non-major dependencies ([#23](https://github.com/Hiratake/aws-mfa/issues/23)) ([68ad67f](https://github.com/Hiratake/aws-mfa/commit/68ad67f6082a2123b57c13d86ef0095b6dc0a8bd))

## [1.1.1](https://github.com/Hiratake/aws-mfa/compare/v1.1.0...v1.1.1) (2025-03-24)


### Bug Fixes

* **deps:** update all non-major dependencies ([#20](https://github.com/Hiratake/aws-mfa/issues/20)) ([d887f25](https://github.com/Hiratake/aws-mfa/commit/d887f255e143fc393cba3b786fb08ca1989312f6))

# [1.1.0](https://github.com/Hiratake/aws-mfa/compare/v1.0.1...v1.1.0) (2025-03-17)


### Bug Fixes

* 説明文がデフォルト値に指定されている問題を修正 ([#16](https://github.com/Hiratake/aws-mfa/issues/16)) ([5b1f3db](https://github.com/Hiratake/aws-mfa/commit/5b1f3dbe6e540db9ac2d0f99835d6d2abb0c6f28))


### Features

* メッセージを出力しないモードを追加 ([#17](https://github.com/Hiratake/aws-mfa/issues/17)) ([3a5ed8e](https://github.com/Hiratake/aws-mfa/commit/3a5ed8e821885af5c098ab9e8a6aabd1bc70732d))
* 入力項目をオプションで渡せるように機能を追加 ([#14](https://github.com/Hiratake/aws-mfa/issues/14)) ([a88892e](https://github.com/Hiratake/aws-mfa/commit/a88892e9896e32ef2c1288a43c15528183ad7aeb))

## [1.0.1](https://github.com/Hiratake/aws-mfa/compare/v1.0.0...v1.0.1) (2025-03-05)


### Bug Fixes

* mfaのプロファイルを一覧から除外するよう変更 ([#9](https://github.com/Hiratake/aws-mfa/issues/9)) ([b16e031](https://github.com/Hiratake/aws-mfa/commit/b16e0318a299f814fa2467164f450e42e9e46b58))

# 1.0.0 (2025-03-05)


### Features

* mfa認証の処理を追加 ([0d629bd](https://github.com/Hiratake/aws-mfa/commit/0d629bd5c52378f0be2d50ff33ed61d6c5a05906))
