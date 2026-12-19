---
name: antigravity-gemini-audit
description: Antigravity（App / agy CLI / config.json / mcp_config.json / GEMINI.md / AGENTS.md / .agents/rules・skills）と Gemini API / Firebase AI Logic（モデル選定・thinkingConfig・非推奨パラメータ・暗黙キャッシュ・Server Prompt Templates・Remote Config）を最新公式仕様に基づいて一括監査・最適化するスキル。グローバル設定や単一/複数リポジトリのAI設定見直し・最新化・リポジトリ間のベストプラクティス相互導入時に使用する。新規のGemini API実装（gemini-api-dev）、単一スキル作成（skill-creator）、パッケージ単体更新（dart-pub-upgrade / npm-upgrade）には使用しない。
---

# Antigravity & Gemini 設定・AI 基盤 一括監査スキル (`antigravity-gemini-audit`)

Antigravity（App / `agy` CLI）・`skills-sync`・各リポジトリの `.agents/` ルール＆スキル・Gemini API / Firebase AI Logic・品質ゲート（CI / Linter / `jscpd`）を、**最新の一次公式情報**に基づいて監査・最適化し、複数プロジェクト間でベストプラクティスを相互導入するための標準ワークフローです。

詳細コマンド・設定パターン・既知の落とし穴は [references/audit-checklist.md](references/audit-checklist.md) を参照してください。

---

## 原則 & 既存スキルとの役割分担

1. **Live Official Docs First（記憶の決め打ち禁止）**:
   - モデル名・思考パラメータ・SDK API・Antigravity 機能仕様はモデル重み（古い知識）に頼らず、必ず**実行時点の公式ドキュメント・組み込みリファレンス・CLI 出力**から一次情報を取得して判定する。
2. **非破壊プリフライト & 明示承認ゲート**:
   - Phase 0〜2 は **Read-Only** で事実収集と診断のみを行い、Phase 3 で改善案を提示してユーザー承認を得てから編集する。
   - 本番環境（`production`）へのデプロイ（AI Templates / Remote Config / Rules 等）は原則 `--dry-run` までに留め、明示的な実行指示がある場合のみ反映する。
3. **既存スキルとの住み分け**:
   - 構成・予算の仕様参照: `agy-customizations` / `antigravity-guide`
   - `skills.yaml` 単体の提案: `skills_sync-optimizer`
   - 新規の Gemini SDK コード実装: `gemini-api-dev` / `firebase-ai-logic-basics`
   - 新規スキルの単発作成・評価: `skill-creator` / `dart-package-skill-creator`
   - 依存パッケージ単体の更新: `dart-pub-upgrade` / `npm-upgrade`
   - 本スキルはこれらを束ねて **AI 開発基盤全体の整合性・最新性・複数リポジトリ間の横展開** を一括で整える。

---

## Phase 0: スコープ確定 & 認証・環境プリフライト（Read-Only）

まず対象スコープを確認し、利用可能なツールと認証状態を非破壊で把握する。

1. **スコープ判定**:
   - **Global のみ**: `agy` CLI・`config.json`・`mcp_config.json`・`GEMINI.md`・`skills-sync`
   - **単一リポジトリ**: `.agents/`・AI プロンプト / モデル設定・ビルド / CI・品質ゲート
   - **複数リポジトリ相互導入 / フル**: Global + 対象複数リポジトリ（双方の優れた仕組みを相互移植）
2. **環境・CLI 確認**:
   ```bash
   agy --version
   agy models
   agy mcp list
   gcloud config list 2>&1 || true
   firebase login:list 2>&1 || true
   ```
3. **認証失効時のハンドリング**:
   - `gcloud` や MCP で認証失効（`Reauthentication required` / `Forbidden`）を検知しても、勝手にブラウザ認証コマンドを実行しない。手動実行が必要な再認証手順をメモし、最終報告にまとめる。
   - Firebase CLI で権限不足が出る場合は `firebase login:list` や `additionalAccounts` を確認し、対象プロジェクト権限のあるアカウントで実行する。

---

## Phase 1: 最新公式仕様スナップショット収集（Read-Only）

変更設計に入る前に、以下の最新仕様を確認する（補助メモや取得結果は `~/.agents/tmp/` に置き、Phase 5 で削除する）。

1. **Antigravity 最新仕様**:
   - `agy-customizations`（`docs/{rules,skills,mcp_servers,plugins,json_configs}.md`）と `antigravity-guide` に加え、公式ライブドキュメント（`https://antigravity.google/docs/models.md`, `https://antigravity.google/api/releases.json`）を参照し、現行モデル ID / 表示ラベル、Orchestrator の Planner / Executor 対応モデル、思考レベル一覧、`.agents/` 標準、1 ファイル上限（24KB）、ルール/カスタマイズ別枠予算（各 20,000 トークン）、`mcp_config.json` 配置、フック・プラグイン構文の最新を確認する。
   - `agy --version` が最新より古い場合は更新可否（`agy update`）と変更点を確認する。
2. **Gemini API / Firebase AI Logic 最新仕様**:
   - `gemini_search_docs`（利用不可時は公式 `.md` ドキュメント `https://aistudio.google.com/docs/latest-model.md`, `deprecations.md`, `caching.md` の取得または `search_web`）で、現行世代の汎用 / 最上位 / 軽量 / 画像（Nano Banana 系）/ 判定（Decisions API）/ 音声・動画モデルの推奨 ID と廃止・自動転送モデル、思考レベル（`minimal`〜`xhigh` 等）と廃止・非推奨パラメータ（例: `thinkingBudget` や一部モデルの `temperature` / `top_p` / `top_k`・prefilled model turn 禁止）、暗黙コンテキストキャッシュのシリアライズ順・最小トークン条件・課金/TTL ルール変更、動画/PDF の既定処理仕様変更を確認する。
3. **周辺スタック（Flutter / Dart / Node / Firebase）最新仕様**:
   - Flutter / Dart バージョン、ネイティブ analyzer `plugins:` 構文（旧 `custom_lint` 比較）、Web ビルドフラグ（例: `--wasm --web-content-hash --no-deprecated-js-interop`）、Node LTS バージョンを確認する。

---

## Phase 2: 5 軸監査（Read-Only 診断）

詳細コマンド・パターンは [references/audit-checklist.md](references/audit-checklist.md) を参照しつつ、以下の 5 軸でギャップを洗い出す。

### 軸 A: グローバル Antigravity・CLI・MCP・`GEMINI.md`
- `agy` バージョン、`~/.gemini/antigravity-cli/settings.json` の `"model"` が `agy models` の現行表示ラベルかつ現行世代と一致しているか、および Antigravity App の Orchestrator 設定（Planner / Executor）を確認する。
- `~/.gemini/config/config.json` に重複機能プラグイン（組み込みツールと機能重複するもの）や未認証・未使用プラグインが有効のまま残っていないか。
- `userSettings.globalPermissionGrants.allow` に重複・廃止サーバー名・消滅済み作業ブランチ専用ルールが溜まっていないか。
- `~/.gemini/config/mcp_config.json`（および同期元リポジトリがあればその本体・`setup.sh`）に、無効化済みサーバーの残骸・平文トークン/シークレット・普段使わない重い MCP・組み込みツールと重複する `disabledTools` 対象が残っていないか。
- `GEMINI.md` が 24KB（かつトークン予算内）に収まり、`/swarm`・バトンタッチ・API モデル選定に廃止モデル（例: `gemini-4-argon` 等）・旧表示ラベル・廃止構文が残っていないか。

### 軸 B: Skills & `skills-sync` 予算最適化
- スキル定義 YAML にインデント不備や構文エラーがないか。
- **スキルインデックス肥大化（別枠 20,000 トークン予算）** を招いていないか:
  - 矛盾する旧世代スキル、重複スキル、特定用途に偏った外部スキルがグローバルに常駐していないか。
  - 特定ドメイン用のスキルをプロジェクト限定スコープ（`<project_dir>:`）へ移せないか。
  - 移行完了済みの一過性アップグレードスキルが常時ロードされていないか。
- 複数リポジトリ間で同じ汎用スキルが重複管理されている場合、公開共通スキルリポジトリへ昇格し `skills-sync` 等の同期機構で一元配布できないか（**PII・内部識別子・ローカル絶対パス混入の事前排除が必須**）。

### 軸 C: プロジェクト `.agents/` 集約＆CI 契約
- 旧 `.agent/`、サブディレクトリ配下のルール（ルート起動時に読み込まれない配置）、重複した `CLAUDE.md` などが散在していないか。ルート `AGENTS.md`＋`.agents/rules/*.md` へ集約する。
- ルールの `trigger`（`always_on` / `glob` / `model_decision`）が適切か（特定ワークフロー用ルールを `always_on` にせず `model_decision` や `glob` にして常時消費を抑える）。
- `.agents/skills/*/SKILL.md` の `description` に **ネガティブトリガー（「〜には使用しない」）** があり誤発火を防げるか、またルール・スキル・ドキュメント内にローカル絶対パス（`$HOME/...` 実値など）が残っていないか。
- `dart run skills_lint@ --check-relative-paths --skills-directory .agents/skills` が CI（および `.agents/skills/**` パスフィルタ）で自動検証されているか。

### 軸 D: Gemini API / Firebase AI Logic / Remote Config
- モデル ID が最新世代へ更新されているか。外部ライブラリやランタイム制約（CLI の enum 上限や Cloud Build の SDK 上限等）で意図的に旧世代を残す場合は、**理由をコメントで明記**して将来の誤更新を防ぐ。
- 非推奨パラメータ（不要な `temperature` / `top_p` / `top_k`・古い思考予算パラメータ・prefilled model turn）が残っていないか。
- Dotprompt / プロンプト群が **暗黙コンテキストキャッシュ** を活かせる構造（固定のシステム指示を `{{role "system"}}` 先頭へ、可変入力・変数・`{{media ...}}` を `{{role "user"}}` 末尾へ分離）になっているか。
- `.prompt` 正本と生成コード / 同期スクリプトの `--check` が CI に組み込まれているか。
- `remoteconfig.template.json` と各環境（`development` / `staging` / `production`）の **ライブ設定間に予期せぬドリフトがないか** 事前に比較したか。

### 軸 E: 複数リポジトリ相互導入 & 品質ゲート横展開
複数リポジトリを対象とする場合、以下の観点を双方向で比較・移植する：
- **静的解析・プラグイン**: `analysis_options.yaml` の Dart 3.14 ネイティブトップレベル `plugins:` 移行、不要な古い `custom_lint` / コメントアウト設定の掃除（`custom_lint.log` 等の残骸と `.gitignore` 整備）。
- **重複コード検知（DRY ゲート）**: `.jscpd.json` と `check:duplication`（`--baseline-from-ref origin/main --fail-on-new-clones`）の導入・設定監査（意図しないパス除外や構造境界 `skipIsolated` の整備）。
- **CI・ビルド基盤**: Flutter / Melos / Node バージョン統一、`FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` 対応、Web ビルドフラグと `firebase.json` Hosting ヘッダ（`X-Frame-Options: DENY`、エントリファイル `Cache-Control: no-cache`）。
- **開発・テスト規律**: Fail-Fast 原則、テスト改ざん・アサーション削除禁止、Widget / Property / Golden / 全ルートスモークテスト等の優れたプラクティスをルールへ相互反映。

---

## Phase 3: 意思決定ゲート（変更前の提案と確認）

Phase 2 の結果を **重要度 × 軸別のサマリー表**（`重要度 | 軸 | 対象 | 現状の課題 | 推奨変更 | リスク/注意点`）にまとめ、実行前にユーザーへ確認する：

- 適用スコープ（一括適用するか、グローバル / リポジトリを分けるか）
- 無効化・削除するプラグイン / MCP / スキルの可否
- モデル移行（例: 現行最推奨世代への統一、特定用途・制約付き箇所の例外扱い）
- `production` を含む AI Templates / Remote Config 実デプロイやフォローアップ Issue 起票まで行うか

---

## Phase 4〜5: 安全な適用・段階検証・クリーンアップ

1. **バックアップと隔離**:
   - `~/.gemini/config/config.json` など直接編集する JSON は変更前に `~/.agents/tmp/` へバックアップを取り、編集後は必ず `python3 -m json.tool` 等で構文検証する。
   - リポジトリ変更は対象ごとにトピックブランチ＋空コミットで Draft PR を作成してから着手し、コミット漏れ・未検証 push を防ぐ。
2. **ネイティブ Analyzer プラグイン移行時の段階導入ルール**:
   - 新方式（`plugins:`）移行によってそれまで未検出だった既存違反が大量に出た場合、本体ロジックを無断で大量改修せず、まず**既存違反ルールのみ `diagnostics: false`（件数・ファイル内訳コメント付き）で一時抑止**して新方式＋残り全ルールを即座に有効化する。
   - あわせて優先度付きの解消フォローアップ Issue を起票し、PR と紐付ける（[references/audit-checklist.md](references/audit-checklist.md) 参照）。
3. **品質ゲート全通（アサーション削除・テストスキップ禁止）**:
   - 各リポジトリのフォーマット・静的解析・単体/ウィジェットテスト・`skills_lint@`・プロンプト同期 `--check`・`check:duplication` をすべて通過させる。
4. **AI Templates / Remote Config の段階反映（明示承認時のみ）**:
   - まず `--dry-run`（Remote Config は全環境のライブ差分取得）で更新内容のみを確認する。
   - 実反映時は **`development` をカナリアとして先行デプロイ・API 受理確認** → 成功を確認してから `staging` → `production` の順に適用し、反映後の値（`remoteconfig:get` 等）を検証する。
5. **クリーンアップ＆最終報告**:
   - `~/.agents/tmp/` 配下の一時ファイルを削除し、作業対象すべてのリポジトリで `git status` と PR / Issue 状態を確認する。
   - **変更前後メトリクス（スキル数・文字数、整理権限数、検証結果実測値）** と **ユーザー側手動アクション（App 再起動、`gcloud` 再認証等）** を漏れなく報告する。
