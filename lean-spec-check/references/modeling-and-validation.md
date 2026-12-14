# Lean 4 モデリング規則＆妥当性確認（Validation）ガイド

## 1. プロジェクト最小構成（Mathlib なし）

`lean_gate.sh` が許可する最小構成は以下のとおりです（依存ゼロのため `lake build` は数秒で終わります）。

```text
<lean-project-dir>/
├── lean-toolchain        # 例: leanprover/lean4:v4.36.0 （`lean --version` に合わせる）
├── lakefile.toml         # 許可キーのみ（下記参照）
├── Spec.lean             # ルートモジュール（各サブモジュールを import）
├── Spec/
│   └── <Topic>.lean      # ドメインごとの形式モデル＋定理
└── GAPS.md               # 抜け穴・外側前提・スコープ外レポート
```

### `lakefile.toml` の書き方（重要）
- `lakefile.lean` は禁止。必ず `lakefile.toml` を使用する。
- **`roots = ["Spec"]` のみ** を指定し、サブモジュール（`Spec/*.lean`）は `Spec.lean` から `import` するのが最も安全（単一ファイル構成・複数モジュール構成のどちらでも確実にビルドされる）。
  - 注意: `globs = ["Spec.+"]` はルート `Spec.lean` を除外するため `lean_audit.lean` で失敗し、`globs = ["Spec.*"]` は `Spec/` サブディレクトリがない単一ファイル構成で `lake build` が失敗する。

```toml
name = "spec_check"
defaultTargets = ["Spec"]

[[lean_lib]]
name = "Spec"
roots = ["Spec"]
```

---

## 2. 仕様から Lean 4 への翻訳ルール

1. **出典コメント必須**: 各 `def` / `theorem` の直前に、対象ファイルパス・行番号（または要件 ID）と原文の要旨をコメントで引用する。
2. **未定義分岐は推測で埋めない**:
   - 仕様書が値を決めている箇所 → 純粋関数（`def`）として書く。
   - 仕様書が決めていない選択 → 外から渡す明示パラメータにし、`-- GAP: <ID>` コメントを付ける。
3. **証明は小さく決定的に保つ**:
   - 有限の列挙型（`inductive ... deriving DecidableEq, Repr`）や小規模構造体に抽象化し、`decide` / `rfl` / `simp` / `cases` / `split` で簡潔に証明する。
   - `let` が入った複雑な `if` を `split` するより、条件を小さな `Bool` ヘルパー関数へ分けると証明が安定する。
4. **禁止事項（`lean_gate.sh` が即座に拒否）**:
   - `sorry`, `sorryAx`, `admit`, `axiom`, `native_decide`, `decide +native`, `implemented_by`, `extern`
   - `import Lean`（`Init`, `Std`, 自作モジュールのみ可）
   - `#eval`, `run_cmd`, `elab`, `unsafe`, `set_option debug.*`, `skipKernelTC`

---

## 3. 必須 3 種類の定理

### (1) Safety / 一意性 / 整合性定理
よく書けた仕様なら常に成り立つはずの性質を証明する。
- どの状態でも結果・優先順位が 1 つに決まる
- 権限外・禁止操作は全パターンで必ず `false`（拒否）になる
- 複数レイヤー・複数ドキュメント間の条件・数値上限が一致する

### (2) Vacuity Check（空虚性チェック / 非自明性定理）
Safety 定理だけだと「常に `false` を返す壊れたモデル」や「仮定が矛盾して何でも証明できる空虚な定理」がパスしてしまう。
- **必須**: 主要な Safety 定理と対になる **到達可能性・正常系成功の witness 定理**（例: 正当な管理者・一般ユーザー・匿名ユーザーの許可パスが実際に `true` になること、列挙された全ティア・全状態へ到達できること）を必ず証明する。

### (3) Gap 反例定理（Counterexample）
証明できなかった性質は「AI の意見」で終わらせず、**具体的に矛盾・食い違いが起きる入力を `∃ x, ...` の定理として書き、Lean カーネルに真偽を確定させる**。

```lean
/-- -- GAP: R1 (Admin Custom Claim ignored by client) -/
theorem gap_r1_admin_custom_claim_mismatch :
    ∃ c : Caller,
      serverIsAdmin c = true ∧ clientIsAdmin c = false := by
  refine ⟨{ ... }, ?_⟩
  decide
```

---

## 4. `GAPS.md` 標準テンプレート

```markdown
# Spec Check — GAPS & Assumptions Report

- **検証対象**: <対象ファイル・セクション一覧>
- **Lean 検証結果**: <定理数> 定理（Safety X / Vacuity Y / Gap 反例 Z）、<宣言数> 宣言、`lean_gate.sh` 通過

---

## Gaps（検出された仕様抜け穴・矛盾）

### <ID>: <短いタイトル>
- **出典**: `<path>:<line>` vs `<path>:<line>`
- **矛盾・抜け穴の内容**: <具体的な条件と何が食い違うか／決まっていないか>
- **Lean 反例定理**: `<Namespace>.<theorem_name>`
- **修正案（選択肢）**: <人間が選ぶべき修正方針案を 1〜2 行で>

---

## Assumptions（モデルの外側に置いた前提 — 実装レビュー・監視の焦点）

- <前提 1: 例「サーバーの条件付き更新は原子的である」>
- <前提 2: 例「Auth トークンには常に非空の sign_in_provider が入る」>

---

## Out of scope（今回の Lean モデル対象外）

- <対象外とした領域と理由（UI 見た目、I/O 応答内容、LLM 品質など）>
```

---

## 5. 妥当性確認（Validation）チェックリスト（人間レビュー用）

Lean カーネルは「証明の正しさ」のみ保証し、「モデルが仕様書を正しく表しているか」は保証しない。人間（または別モデル）は次を確認する：

1. **定義と引用の照合**: 定義の中に、引用された仕様文にはない値や優先順位がこっそり決め打ちされていないか。
2. **具体例テスト**: 仕様書内の代表例を入力したとき、モデルが期待どおりの値を返すか。
3. **空虚性（Vacuity）**: 仮定を足しすぎて実質何も主張していない定理がないか（Vacuity 定理が対で存在するか）。
4. **逆翻訳 / ミューテーション（高リスク仕様のみ）**: 必要に応じて別モデルへ Lean 定義だけを渡し日本語へ逆翻訳させて元の仕様と突き合わせる。
5. **外側前提の点検**: `## Assumptions` に挙げた前提が、実際の実装・インフラ・運用で破られるケースがないか確認する。
