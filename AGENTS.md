# 開発ルール

- [CONTRIBUTING.md](CONTRIBUTING.md) のブランチ、PR、バージョン管理、リリース手順を守る。AIも例外ではない。
- 通常の変更は `develop` から作業ブランチを作成し、PRで `develop` に反映する。`main` への直接コミット・直接push、および作業ブランチから `main` へのマージは禁止する。`main` へのPRは `develop` からのみ作成する。
- 通常の開発で `develop` に直接コミットしない。リリース準備のバージョン・リビジョン、CHANGELOG、リリースノートの整備は例外とする。
- 作業ブランチとその `develop` へのマージ時にはバージョン・リビジョンを更新しない。正式リリース直前に `develop` で更新する。
- 実装前に [基本設計](docs/design.md) を確認し、未確定の仕様を勝手に確定しない。
- HTML/CSS/Vanilla JavaScript、静的配信、IndexedDB、運用費0円を維持する。課金や外部サービス依存を導入しない。
- 教材生成は開発時のみ行う。既存IDを維持し、JSONの整合性と著作権を確認する。個人情報や権利未確認のAnki教材を公開しない。
- 変更に応じた設計書や関連ドキュメントの更新は、原則として同じ作業ブランチとPRに含める。

## 英文追加

- 英文追加の指示を受けた場合は [AIによる英文教材の追加](docs/sentence-generation.md) を参照し、英文追加用の `sentences/*` ブランチと開発ルールに従う。
- 件数指定がない場合は10件を追加する。対象単語の抽出、検索、検証、追加には `node scripts/edit_sentences.js` を使用する。
- AIは追加用JSONを一時ファイルに出力し、既存の `data/sentences.json` を直接編集しない。
