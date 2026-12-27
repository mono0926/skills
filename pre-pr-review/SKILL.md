---
name: pre-pr-review
description: PR作成・Ready for review・マージ前に、実装コンテキストから切り離した独立レビュアー（小規模は単体サブエージェント、中大規模は run_workflow 多観点並列レビュー）で git diff と周辺コードを敵対的精査し、Critical/Important な欠陥を事前解消する。受領済み外部レビュー対応（reflect-reviews）やCI修復（auto-ci-repair）には使わない。
---

# Pre-PR Review（独立コンテキスト・多観点事前コードレビュー）

PR を `Ready for review` にする前、または新規 PR 作成・マージ前に、**実装セッションの思い込み（確証バイアス）を切り離した独立レビュアー**へ差分だけを渡し、バグ・エッジケース・設計違反・テスト漏れを事前に洗い出して修正するための汎用スキルです。

GitHub 上の Copilot レビュー等に頼る前のローカル事前ゲートとして機能し、手戻り時間や外部レビューのクォータ消費を大幅に削減します。

プロンプトテンプレートと `run_workflow` スクリプト雛形は [references/reviewer-prompts.md](references/reviewer-prompts.md) を参照してください。

---

## 適用タイミングと除外条件

- **適用タイミング**:
  - 実装およびプロジェクトの静的解析・フォーマット・テスト等の品質ゲートを通過した直後
  - Draft PR を `Ready for review` にする前、または新規 PR 作成・マージ直前
- **適用しない場面**:
  - すでに GitHub 等で受け取ったレビューコメントの精査・反映 → `reflect-reviews` を使用
  - GitHub Actions の CI 監視・失敗修復 → `auto-ci-repair` を使用
  - ドキュメントの誤字脱字修正や 1〜2 行の明白な設定微調整など極めて軽微な変更（省略可）

---

## レビューの 4 原則

1. **Fresh Context（経緯や言い訳を渡さない）**
   - レビュアーには実装チャットの会話履歴・試行錯誤・言い訳を渡さない。
   - 渡すのは **変更目的（2〜5 行）**、**`BASE_SHA..HEAD_SHA`（＋未コミット差分）**、および **リポジトリ内のルールファイルパス（`AGENTS.md` 等）** のみに限定する。
2. **The Spec Is a Vision Document & Spec Gap の可視化**
   - 仕様や Issue に明記されていない異常系・境界値・空状態・並行動作であっても、妥当な利用者・開発者が期待する振る舞いに反する場合は明確に欠陥として扱う。
   - 複数ルール・ドキュメント間で矛盾や状態の優先順位未定義があるにもかかわらず、実装が暗黙のデフォルト値で推測決め打ちしている場合も、隠れた仕様抜け穴（Spec Gap）として報告または `Declined to judge`（確認事項）に明示する。
3. **Read-Only & 再帰禁止**
   - レビュアーは作業ツリー・Git index・HEAD・ブランチ状態を一切変更しない。
   - レビュアー自身の内部からさらに別のサブエージェントを起動させない。
4. **根拠必須・ノイズ禁止**
   - すべての指摘に **`リポジトリ相対パス:行番号`**・**具体的な不具合シナリオ（どう壊れるか）**・**修正方針** を必須とする。
   - 動作や保守性に実質的影響のない好みの問題（根拠のない nitpick）は出さない。

---

## ワークフロー

### Step 1: 差分範囲の確定とレビューモード選択

まず現在のブランチとデフォルトブランチ（`origin/main` 等）との差分範囲を取得し、規模とリスクからモードを選択する。

```bash
BASE_REF=$(git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || echo "origin/main")
BASE_SHA=$(git merge-base "$BASE_REF" HEAD)
HEAD_SHA=$(git rev-parse HEAD)
git diff --stat "$BASE_SHA"
git status --short
```

> [!NOTE]
> 未コミット変更（ワーキングツリー／ステージ済み）も含めてレビューするため、差分取得の基準には `git diff "$BASE_SHA"`（`BASE_SHA` と現在の作業ツリーとの差分）または `BASE_SHA..HEAD_SHA` ＋ `git diff` を使用する。

#### レビュー前コミットの作成（差分分離の標準運用）

トピックブランチ（PR ブランチ）での作業時は、初回実装とプロジェクトの品質ゲートを通過した段階で、**`pre-pr-review` を起動する前に初回実装をローカルでコミット**します（この時点ではまだ `git push` せず、不要な CI 実行を避けます）。

- **目的**: PR レビュー時や事後振り返りで、GitHub PR の `Commits` タブから「レビュー前の初回実装」と「`pre-pr-review` 各ラウンドの修正差分」を明確に見分けられるようにするためです。
- **例外**: デフォルトブランチ直作業や、ユーザーから未コミット維持の指示がある場合は強制しません。

#### モード自動判定

| 条件 | 選択モード | 実行方式 |
| :--- | :--- | :--- |
| 変更ファイル **1〜3 件** かつ 変更行数 **150 行未満** かつ 重要基盤・セキュリティ・DB/認証変更なし | **Lite モード** | 単体の Read-Only サブエージェント（`invoke_subagent(TypeName="research")`） |
| 変更ファイル **4 件以上**、または **150 行以上**、または DB・スキーマ・認証・権限・セキュリティ・非同期状態管理・重要基盤変更を含む | **Full モード** | `run_workflow` による多観点並列レビュー |

- **Full 条件からのダウングレード禁止**: 4 ファイル以上・150 行以上・高リスク領域変更のいずれかに該当する場合は、単体サブエージェントの Lite モードで妥協しない。`run_workflow` が利用できない・失敗した環境では、必要観点分（3〜4 観点）の `invoke_subagent(TypeName="research")` を並列起動して Full モード相当の多観点精査を維持する。

---

### Step 2: 独立レビュアーの起動

[references/reviewer-prompts.md](references/reviewer-prompts.md) のテンプレートを使い、モードに応じて起動する。

#### パターン A: Lite モード（単体 Read-Only サブエージェント）
1. 親エージェントが `git diff "$BASE_SHA"` の内容を取得する（未追跡の新規ファイルがある場合はその中身も読み取る）。
2. `invoke_subagent` を `TypeName: "research"`（ツールレベルで完全 Read-Only）、`Role: "Pre-PR Code Reviewer"` で起動し、テンプレートに沿って「変更目的」「適用ルールファイル一覧」「`git diff --stat`」「差分本体」のみを渡す。
3. サブエージェントには周辺コードの呼び出し元や型定義を Read-Only ツールで裏取りさせた上で、所定フォーマット（`Strengths` / `Issues` / `Declined to judge` / `Verdict`）で返答させる。

#### パターン B: Full モード（`run_workflow` 多観点並列レビュー）
`run_workflow` を呼び出し、`phase` と `parallel` を使って独立した専門観点エージェントを同時実行する（[references/reviewer-prompts.md](references/reviewer-prompts.md) の Python スクリプト雛形を使用）。

1. **観点 A: Correctness & Edge Cases**
   - 論理バグ、境界値・空値・null 安全、非同期処理（キャンセル・破棄後アクセス・レースコンディション）、例外の握りつぶし、後方互換性、および実装が暗黙に置く外部前提（操作の原子性・実行順序・ライフサイクル境界）の破綻。
2. **観点 B: Architecture & Project Rules**
   - リポジトリの `AGENTS.md` / `.agents/rules/*` / `GEMINI.md` 等の独自規約遵守、レイヤー境界、責務分割、DRY 原則、既存ヘルパー再利用、i18n 漏れ、ルール・仕様間の矛盾や勝手な決め打ち。
3. **観点 C: Tests & Verification**
   - 変更仕様に対するテスト網羅性、テストが本質的な振る舞いを検証しているか（過度なモックや空虚なアサーション、Safety のみで正常パス非自明性を欠く空虚性がないか）、テストを通すために既存アサーション・仕様・検証ゲート側を勝手に緩めていないか（ごまかし防止）、境界条件・失敗系のテスト有無。
4. **観点 D（該当変更がある場合のみ追加）: Security, Data Integrity & Performance**
   - 認可・Security Rules・入力検証・機密情報露出・マイグレーション安全性・外部前提（原子性/排他制御/整合性）の破綻・N+1 や計算量問題・リソース解放漏れ。

> [!TIP]
> 差分が大きい場合（例: 800 行超）は、`run_workflow` スクリプト内で変更ファイル一覧・`--stat`・ファイル別/先頭抜粋のみを渡し、各エージェントに自分の観点に関わるファイルを `read_file` や `git diff "$BASE_SHA" -- <path>` で直接読ませることでコンテキスト溢れと注意散漫を防ぐ。
>
> また、Full モードの敵対的レビューでは軽量〜中量モデル（例: `gemini-helium-medium`）で `Minor` の nitpick ノイズが増えて Precision が低下しやすいため、可能であれば `gemini-4-neon` / `gemini-4-carbon` 系などの上位モデル（または高い思考レベル）を使用し、軽量モデルで実行した場合は Step 3 で `Minor` 指摘を厳格にトリアージする。

---

### Step 3: 集約・トリアージと修正ループ（計最大 3 ラウンド）

レビュアーからの報告を受け取ったら、親エージェントが以下を実施する。

1. **重複排除と実コード裏取り（偽陽性フィルタ）**
   - Full モードで複数観点から重複指摘された項目を統合する。
   - 指摘されたファイル・行番号・周辺実装を親自身でも確認し、前提誤認や偽陽性を弾く。
2. **トリアージ基準**
   - **Critical（必須修正）**: バグ、データ破損、セキュリティ欠陥、クラッシュ、ルール明確違反 → **すべて修正**。
   - **Important（原則修正）**: エッジケース漏れ、テスト不足、保守性・責務上の明確な問題 → **修正する**。意図的な設計判断で据え置く場合のみ、技術的根拠を整理して却下理由を明記する。
   - **Minor（任意）**: 低リスクかつ明確に改善になるものだけ採用し、好みの範囲や肥大化を招く指摘は却下する。
   - **Declined to judge**: レビュアーがスコープ外として判断保留した一覧に、見落としてはいけない仕様漏れがないか確認する。
3. **修正と再レビュー**
   - 採用した指摘を修正し、プロジェクトの品質ゲート（format / analyze / lint / test 等）を必ず再実行してグリーンを確認する。
   - トピックブランチでの作業時は、各ラウンドの品質ゲート通過後に **そのラウンドの修正を独立したローカルコミットとして積む**（まだ `git push` はしない）：
     - コミット件名例: `fix(review): pre-pr-review Round 1 指摘対応`（Round 2 なら `Round 2`）
     - コミット本文: どの指摘にどう対応したかを簡潔な箇条書き（`指摘内容 → 対応内容`）で残す。
     - **禁止事項**: `git commit --amend` でレビュー前実装コミットへ潰さないこと。
   - `Critical` または `Important` を 1 件でも修正した場合は、**再レビューを 1 回** 回す：
     - Lite モード: 同じサブエージェントへ `send_message` で修正後の差分（または再確認対象）を送り、指摘解消と新規バグ有無を確認する。
     - Full モード: 修正が関係する観点のエージェントのみ再確認する。
     - 再レビューでも `git diff "$BASE_SHA"` でブランチ全体の整合性を確認しつつ、必要に応じて最新ラウンドの差分（`git show HEAD`）も参照させる。
   - 修正ループは **初回レビュー＋再レビュー最大 2 回（計最大 3 ラウンド）** で打ち切り、判断が割れる点や残存リスクがあればユーザーへ明確に報告する。

---

### Step 4: 結果サマリ報告と異種モデル補完の目安

レビュー完了後、PR 本文・Ready 化またはユーザー報告時に以下を簡潔にまとめる：

- **実行モード**: Lite（単体）または Full（`run_workflow` 並列: 実行観点一覧）
- **検出と対応**: `Critical X件 / Important Y件 / Minor Z件`（うち修正済み / 根拠付き却下）
- **残存リスク・確認事項**: 未カバーのテストや手動確認が必要な点

#### 異種モデル補完（GitHub Copilot レビュー等との使い分け）
本スキルでコンテキスト分離・多観点精査を行うことで大半の欠陥はローカルで事前解消できる。その上で、以下のような**高リスク PR のみ**最後に異種モデルの目（`/swarm` で別モデルの `@verifier` を pin する、手元の別モデル CLI に差分を渡す、または GitHub 上で Copilot レビューを最終 1 パスだけ回す）を併用すると、同一モデルファミリー特有の盲点まで最小コストで補完できる：
- 認証・課金・Security Rules・データ移行など高リスク変更
- 大規模な新規アーキテクチャ導入・複数モジュール横断変更

---

### Step 5: テレメトリ記録＆レビュー済みスタンプ保存（効果計測＆二重実行防止）

レビュー完了後（最終修正を反映した状態の**対象リポジトリのルートディレクトリ**で）、[scripts/telemetry.mjs](scripts/telemetry.mjs) を実行して観点別の検出・修正・却下内訳を `~/.local/share/pre-pr-review/telemetry.jsonl` へ追記します。同時に、カレントリポジトリの最新ツリー指紋（`treeOid`）と差分ハッシュが `~/.local/share/pre-pr-review/review_stamps.json` へ自動記録され、後続の `/merge` 実行時に二度手間を防ぎます（別ディレクトリから呼ぶ場合は `--cwd <repo-path>` を指定し、スタンプのみを記録したい場合は `mark-reviewed`、スタンプ更新を抑止したい場合は `--no-stamp` を付けます）。

```bash
node ~/.gemini/config/skills/pre-pr-review/scripts/telemetry.mjs record-review --json '{
  "repo": "<repo-basename>",
  "mode": "lite",
  "diffFiles": 3,
  "diffLines": 85,
  "rounds": 1,
  "authorModel": "<model>",
  "reviewerModel": "<model>",
  "verdict": "READY",
  "perspectives": [
    {
      "name": "Single Reviewer",
      "found": {"critical": 0, "important": 1, "minor": 0},
      "fixed": {"critical": 0, "important": 1, "minor": 0},
      "dismissed": {"critical": 0, "important": 0, "minor": 0}
    }
  ],
  "notes": "<固有名詞・実コード片を含まない抽象教訓>"
}'
```

- **標準観点名とモデル識別子の統一**:
  - `perspectives[].name` は集計分散を防ぐため、標準観点名を使用する（Lite: `"Single Reviewer"`、Full: `"Correctness & Edge Cases"` / `"Architecture & Project Rules"` / `"Tests & Verification"` / `"Security, Data Integrity & Performance"`。既知エイリアスはスクリプト側でも自動正規化される）。
  - `authorModel` / `reviewerModel` にはサブエージェント名ではなく `agy models` 準拠のモデル識別子（小文字ケバブケース推奨、例: `gemini-4-neon-medium` / `gemini-helium-high` / `gemini-4-carbon-medium`。不明な場合のみ `"unknown"`）を記録する。
  - `dismissed` が 1 件以上ある観点には、可能な限り `dismissReasons`（`false_positive` / `nitpick` / `out_of_scope` / `intentional_design`）を併記する。
- **機密・PII 禁止**: `repo` はベース名のみ、`notes` には個人情報・実コード片・ローカル絶対パスを含めないこと（スクリプト側でも検出時はマスクし、スタンプログにはリポジトリ共通ディレクトリの SHA-256 ハッシュのみを保持します）。
- **レビュー済み状態の確認**: 現在の作業ツリー・最新コミットまで `pre-pr-review` が完了しているか機械判定するには `node ~/.gemini/config/skills/pre-pr-review/scripts/telemetry.mjs check-status --json` を実行します（未コミット状態で `READY` を記録した直後にそのままコミットした場合も `reviewed: true` を維持します）。
- **効果集計・自動最適化**: 蓄積ログの集計には `node ~/.gemini/config/skills/pre-pr-review/scripts/telemetry.mjs analyze --since-last-opt --json` を使用し、採用率の低い観点の剪定・すり抜けカテゴリの昇格・Lite/Full 閾値調整・モデル世代変化への追従を継続的に行う。

#### プッシュと Squash merge との連携

- 最終ラウンドの修正コミットを積んだクリーンな `HEAD` に対して `telemetry.mjs record-review` を実行すると、`treeOid` が最新コミットと完全一致して `check-status` が `reviewed: true`（`tree_exact_match`）を返します。全ラウンド完了後に **まとめて 1 回だけ `git push`** してください（不要な途中 CI 実行を抑えられます）。
- `/merge` 実行時は **Squash and merge** を使用するため、`main` ブランチの履歴は「1 PR = 1 コミット」のまま綺麗に保たれつつ、GitHub PR の `Commits` タブにはレビュー前実装コミットと各ラウンドの `fix(review): pre-pr-review Round N 指摘対応` コミットが恒久的に残ります。
