## mono作のAI Skills置き場

- 自作の[AI Agent Skills](https://agentskills.io/home)
- [antigravity-gemini-audit](antigravity-gemini-audit/SKILL.md): Gemini・Antigravity 前提でグローバル設定・skills-sync・各リポジトリの `.agents/`・AI プロンプト/モデル・CI を最新公式仕様へ一括監査・最適化するスキル
- [auto-ci-repair](auto-ci-repair/SKILL.md): GitHub Actions の CI 実行をバックグラウンド監視（Reactive Wakeup）し、失敗時にログ調査・修正・再検証まで自律修復するスキル
- [bambu-filament-tracker](bambu-filament-tracker/SKILL.md): GmailからBambu Labの購入履歴（フィラメント・本体）を自動集計するスキル
- [dart-package-skill-creator](dart-package-skill-creator/SKILL.md): Dart/Flutter公式のSkills CLI 1.0仕様に準拠したパッケージ同梱用AI Agent Skillの作成・監査・改善スキル
- [dart-pub-upgrade](dart-pub-upgrade/SKILL.md): Dart/Flutterパッケージのメジャーバージョン一括アップグレード・自動修復・CHANGELOG要約・PR起票スキル
- [flutter-golden-test](flutter-golden-test/SKILL.md): Flutterにおける決定論的なGolden UI Test（alchemist）の導入・運用ガイド
- [google-colab-gpu](google-colab-gpu/SKILL.md): Google Colab（公式 `colab` CLI / ホスト型 MCP / 24h バックグラウンド実行）への GPU オフロード判断・GPU選定・CU保護ガイド
- [lean-spec-check](lean-spec-check/SKILL.md): 仕様書・権限ポリシー・状態遷移・運用ルール間の矛盾や抜け穴（Spec Gap）を軽量 Lean 4 モデルと改ざん防止ゲート（標準3公理＋カーネル再検査）で機械検出し、反例定理・Vacuity Check・外側前提付きで GAPS.md へまとめるスポット検証スキル
- [macos-local-ai](macos-local-ai/SKILL.md): macOSネイティブAPI・オンデバイスAI（Vision / SpeechAnalyzer / Translation / FoundationModels / 標準CLI）を品質劣化ゼロの領域で活用するオフロードスキル
- [marionette-regression-testing](marionette-regression-testing/SKILL.md): Marionette MCP と Dart VM Service を用いた Flutter アプリ（macOS / Chrome）の E2E 回帰テスト・CRUD 検証・ログ完全監視スキル
- [melos-manager](melos-manager/SKILL.md): Dart/Flutterのモノレポ管理ツール「Melos」の操作支援スキル
- [merge](merge/SKILL.md): トピックブランチを Squash merge し、main に戻ってクリーンアップするスキル
- [npm-upgrade](npm-upgrade/SKILL.md): Node.js/Cloud Functionsパッケージのメジャー一括アップグレード・CHANGELOG要約・マージ時デプロイ担保・PR起票スキル
- [pdf-spread-splitter](pdf-spread-splitter/SKILL.md): 見開きスキャンPDF（A3/B4等）の自動回転補正・無劣化二分割・連番結合・重複検知・白紙除外・ノンブル検証スキル
- [pre-pr-review](pre-pr-review/SKILL.md): PR作成・Ready for review前に独立レビュアー（小規模は単体サブエージェント、中大規模はrun_workflow多観点並列）でdiffと周辺コードを敵対的精査・事前修正するスキル
- [reflect-reviews](reflect-reviews/SKILL.md): コードレビュー指摘の精査・修正反映・却下判断・PR コミット追加スキル
- [release-pub](release-pub/SKILL.md): Dart / Flutter パッケージの pub.dev リリースワークフロースキル


