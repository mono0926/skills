---
name: lean-spec-check
description: 自然言語の仕様書・権限ポリシー・状態遷移設計・エージェント運用ルール間の矛盾や抜け穴（Spec Gap）を、Mathlib なしの軽量 Lean 4 モデルと改ざん防止ゲート（標準3公理＋カーネル再検査）で機械検出し、反例定理・空虚性チェック（Vacuity Check）・外側前提（Assumptions）付きで GAPS.md へまとめるスポット検証スキル。認証・課金・同期・RBAC の着工前設計レビューやルール横断監査に使う。UI レイアウト・図版・LLM 出力品質の検証や、通常の PR コードレビュー（pre-pr-review）には使わない。
---

# Lean Spec Check（Lean 4 仕様・ルール抜け穴検査）

自然言語で書かれた仕様書・認可ポリシー・状態遷移設計・運用ルール間の**未定義分岐・優先順位漏れ・数値/条件の食い違い（Spec Gap）**を、Mathlib なしの軽量 Lean 4 モデルへ翻訳して機械的に炙り出すスポット検証スキルです。

`kazunori279/agy-swarm-playbook`（Apache License 2.0）の `spec_check` / `lean_gate` の発想をベースに、**macOS / Linux 両対応・対話レビュー重視（自動 PR/Issue 大量起票なし）・Vacuity Check と外側前提（Assumptions）の標準化**へ最適化した構成です。

- モデリング規則・`GAPS.md` テンプレート・妥当性確認（Validation）手順: [references/modeling-and-validation.md](references/modeling-and-validation.md)
- プロジェクト設定ファイル雛形: [references/spec-check-config-template.md](references/spec-check-config-template.md)

---

## 適用タイミングと除外対象

### 使う場面（スポット実行）
- **重要ロジックの着工前・大幅改修前**: 課金・残高台帳、RBAC・権限ポリシー（複数レイヤー整合）、アカウント引き継ぎ、オフライン同期キュー、複雑な状態優先順位
- **ドキュメント・運用ルールの定期横断監査**: `AGENTS.md` / `.agents/rules/*` / スキル / 自動化スクリプト間の数値・条件・境界値の食い違い検出

### 使わない場面
- UI の見た目・レイアウト・アクセシビリティ、画像/図版描画、AI 出力品質、外部 I/O 応答内容の検証（専用 UI 監査や実動作テストを使う）
- 毎 PR の軽量コード差分レビュー（`pre-pr-review` を使う）

---

## 前提ツール

手元に Lean 4（`lean` / `lake`）が必要です。未導入の場合は公式 `elan` で導入します（Mathlib は使わないため、導入後の `lake build` は数秒で完了します）。

```bash
curl https://elan.lean-lang.org/elan-init.sh -sSf | sh -s -- -y --default-toolchain stable
export PATH="$HOME/.elan/bin:$PATH"
lean --version
```

---

## ワークフロー

### Step 1: 対象仕様とモードの決定

検証対象（仕様書・ルール・ポリシー・実装ファイル）とスコープ外を明確にします。継続運用するリポジトリでは `.agents/spec_check.md`（雛形: [references/spec-check-config-template.md](references/spec-check-config-template.md)）へ記載します。

| モード | 用途 | 出力先・ゲート実行 |
| :--- | :--- | :--- |
| **A. スクラッチ試走（既定推奨）** | リポジトリを汚さずにスポット監査し、`GAPS.md` と反例定理を対話レビューする | 会話スクラッチ領域など一時ディレクトリへ出力し、`lean_gate.sh --standalone <dir>` で採点 |
| **B. リポジトリ定着（継続比較）** | 重要仕様のベースラインを `spec/lean` へ残し、仕様変更時の回帰を検知する | `spec/lean`（または指定ディレクトリ）へ出力し、`lean_gate.sh <dir> <base_ref>` で元仕様改変禁止を含め厳格採点 |

---

### Step 2: 形式化と改ざん防止ゲートの実行

次のいずれかで実行します。

#### パターン 1: `run_workflow` で自律形式化＋自動再試行ループ（中〜大規模仕様向け）
[scripts/spec_check_workflow.py](scripts/spec_check_workflow.py) を `run_workflow(ScriptPath=...)` で起動します。
- 隔離された一時 worktree（または `--standalone` スクラッチ）上でエージェントが Lean 4 モデル＋`GAPS.md` を作成
- 合否はエージェント自身ではなく決定論的ゲート [scripts/lean_gate.sh](scripts/lean_gate.sh) ＋ [scripts/lean_audit.lean](scripts/lean_audit.lean) が判定
- 不合格時はゲート出力を添えて最大 `rounds`（既定 3）回自動リトライ

主な `Args`:
- `config` (`str`, 任意): 設定ファイルパス（既定: `.agents/spec_check.md`）
- `sources` (`str`, 任意): `config` を使わず直接渡す対象仕様リスト
- `out_of_scope` (`str`, 任意): スコープ外項目
- `mode` (`"standalone"` | `"worktree"`, 既定 `"standalone"`): スクラッチ実行かブランチ作成か
- `out_dir` (`str`, 任意): `standalone` 時の出力先ディレクトリ
- `dir` (`str`, 既定 `"spec/lean"`): `worktree` 時のモデル配置ディレクトリ
- `base` (`str`, 既定 `"HEAD"`): `worktree` 時の比較元 Git リファレンス
- `rounds` (`int`, 既定 `3`): 最大リトライ回数
- `minutes` (`int`, 既定 `25`): 1 ラウンドのタイムアウト（分）

#### パターン 2: 単一セッションでの直接形式化（小規模・対話重視向け）
1. [references/modeling-and-validation.md](references/modeling-and-validation.md) の規則に従い、Lake プロジェクト（`lean-toolchain`、`lakefile.toml`、`Spec.lean`、`Spec/*.lean`、`GAPS.md`）を作成する。
2. 必ず以下の 4 要素を含める：
   - **出典引用コメント付き定義**: 仕様文と 1 対 1 に対応させ、未決定の選択は推測で埋めず明示パラメータ＋`-- GAP: <ID>` にする
   - **Safety / 一意性定理**: 「状態が 1 つに決まる」「権限外は必ず拒否」「別箇所の数値が一致」等
   - **Vacuity Check（空虚性チェック）**: Safety を示すときは「正当操作が実際に成功する」「全状態が到達可能」といった非自明性定理を必ず対で証明する
   - **Gap 反例定理＋外側前提（Assumptions）**: 証明できない抜け穴は具体例の反例定理（`∃ ...` 等）として Lean カーネルに確定させ、モデルの外側に置いた前提を `GAPS.md` の `## Assumptions` へ明記する
3. 改ざん防止ゲートを実行し、全項目 `ok`（exit code `0`）を確認する：
   ```bash
   # スクラッチ実行時
   bash <skill-dir>/scripts/lean_gate.sh --standalone <lean-project-dir>

   # リポジトリ内（元仕様の書き換え禁止付き）
   bash <skill-dir>/scripts/lean_gate.sh spec/lean HEAD
   ```

---

### Step 3: ゲートが防ぐ不正（Anti-Gaming 5 層チェック）

[scripts/lean_gate.sh](scripts/lean_gate.sh) と [scripts/lean_audit.lean](scripts/lean_audit.lean) は以下を機械的に強制します。

1. **元仕様の改変禁止**（`--standalone` 以外、ビルド前後の 2 回検証）: `BASE` コミットを厳格解決した上で `git diff`（リテラル pathspec 除外）によりモデルディレクトリ外の変更を一切禁止し、仕様書側を書き換えてつじつまを合わせる不正を遮断（`spec_check_workflow.py` の `standalone` モードでも Git リポジトリの前後状態ハッシュを比較して改変を検知）
2. **Lake 設定の固定化**: `lakefile.lean`（ビルド時任意コード実行）を禁止し、fail-closed な `lakefile.toml` 検証（許可キーのみ）・公式 `lean-toolchain`・外部パッケージゼロ・シンボリックリンクゼロを強制
3. **ソース禁止構文検査**（`«...»` 識別子・ネストコメント・文字列を考慮）: `sorry` / `sorryAx` / `admit` / `axiom` / `native_decide` / `implemented_by` / `extern` / `debug.*` / `skipKernelTC` / `#eval`・`macro`・`syntax`・`elab`・`initialize`・`@[init]`・`Lean.Syntax`/`Lean.Parser`・`unsafe` / `Init`・`Std` 以外の import（1 行複数 import 含む）を禁止
4. **クリーン `lake build`**: キャッシュと環境変数（`ELAN_TOOLCHAIN` / `LEAN_PATH` 等）を切り離し、`.lake` を毎回消去してゼロからビルド（Linux で `bwrap` 利用可能時はネットワーク遮断サンドボックス、macOS 標準 `/bin/bash` 3.2 互換）
5. **コンパイル済み `.olean` 監査＆カーネル再検査**: ビルド成果物から推移的 import・ユーザー宣言の `unsafe` 禁止・全宣言の依存公理（標準 3 公理 `propext`, `Classical.choice`, `Quot.sound` のみ）・定理数 `>= 1` を検証し、`toKernelEnv.replay` で Lean カーネルのフレッシュ再検査を通す

---

### Step 4: 人間との対話レビュー（Validation）

Lean カーネルが保証するのは**検証（Verification: モデル上で定理が成り立つこと）**のみです。完了時はユーザーへ以下を簡潔に提示し、**妥当性確認（Validation: モデルが仕様の意図と合っているか）** と修正方針の判断を仰ぎます（人間の承認なしに仕様や実装を勝手に決め打ち修正したり、Issue を大量起票したりしないこと）。

1. **ゲート結果サマリ**: 宣言数・定理数（Safety / Vacuity / Gap 反例の内訳）・標準 3 公理＆カーネル再検査パス結果
2. **検出された Gap 一覧（優先度・反例付き）**: 各 Gap の出典ファイル:行番号、反例定理名、修正選択肢
3. **外側前提（Assumptions）**: モデルの仮定が現実で崩れ得る箇所（実装レビュー・監視の焦点）
4. **人間の確認ポイント**: 証明本体ではなく、**「定義の引用とモデル表現に解釈違い・暗黙決め打ちがないか」「定理の仮定が強すぎて空虚になっていないか」**

---

## ゲートの自己テスト

スクリプト改修時は以下を実行し、不正パターン（`sorry`、マクロ隠蔽 `sorry`、`axiom`、`native_decide`、`import Lean`、`lakefile.lean`、スコープ外ファイル改変）が確実に `FAIL` になり、正当モデルが `PASS` することを確認します。

```bash
python3 <skill-dir>/scripts/test_lean_gate.py
```
