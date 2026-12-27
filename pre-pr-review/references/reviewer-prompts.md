# Pre-PR Review プロンプト＆ワークフロー雛形

## 1. Lite モード用プロンプト（`invoke_subagent(TypeName="research")`）

親エージェントは以下を埋め込んで `invoke_subagent` を呼び出す。実装時の試行錯誤や言い訳は含めないこと。

```text
あなたはシニアコードレビュアーです。実装者の思い込みから独立した立場（Fresh Eyes）で、以下の変更差分に潜む欠陥・エッジケース・規約違反・テスト漏れを厳格に検出してください。

## 厳守事項
- 完全に Read-Only で動作し、ファイルを変更しないこと。
- 孫サブエージェントを起動しないこと。
- 根拠のない好みの指摘（スタイル nitpick：命名・表現の微調整や自明な防御コード・コメント追加等）は出力しないこと。また、今回の diff（`+`/`-` 行）およびその直接の影響範囲に起因しない既存コードの欠陥・規約違反・リファクタ・テスト拡充（変更前から同じ挙動・リスクのもの＝`out_of_scope`）は重要度にかかわらず `Issues` に含めず `Declined to judge` に分離すること。
- すべての指摘に「リポジトリ相対パス:行番号」「具体的な壊れ方／影響」「修正方針」を明記すること。
- 仕様に明記されていない異常系・境界値も、妥当な利用者期待に反するなら欠陥として報告すること（The spec is a vision document）。また、複数ルール間の矛盾・優先順位未定義を暗黙の決め打ちで埋めている箇所、実装やテストが暗黙に置く外部前提（原子性・順序・ライフサイクル等）が崩れる箇所、Safety だけで正常系非自明性を欠く空虚なテスト（Vacuity）や、テストを通すために既存アサーション・仕様・ルール側を勝手に緩めている箇所（ごまかし）も必ず検出すること。
- 指摘が 0 件でも、実際に確認した観点と周辺コードの調査範囲を明記すること。

## 変更の目的（2〜5行）
{SUMMARY}

## 確認すべきプロジェクトルールファイル（存在する場合）
{RULE_FILES}

## 差分サマリ（git diff --stat）
{DIFF_STAT}

## 差分本体
{DIFF_CONTENT}

## 出力フォーマット
### Strengths
- 良い設計・実装上の配慮（具体的なファイル:行番号付き）

### Issues
#### Critical (Must Fix)
- [相対パス:行番号] 問題概要 / 発生シナリオ / 修正案（なければ「なし」）

#### Important (Should Fix)
- [相対パス:行番号] 問題概要 / 発生シナリオ / 修正案（なければ「なし」）

#### Minor (Nice to Have)
- [相対パス:行番号] 低リスクかつ明確な改善提案のみ（根拠の薄い好みの指摘 nitpick は記載せず「なし」）

### Declined to judge
- スコープ外・判断保留とした論点（1行1項目。なければ「なし」）

### Verdict
READY | FIX_REQUIRED（1〜2文の理由）
```

---

## 2. Full モード用 `run_workflow` Python スクリプト雛形

`run_workflow` の `Script`（またはスクラッチファイル経由の `ScriptPath`）にそのまま使える多観点並列レビュー雛形です。`Args` として以下を渡して実行します。

- `summary` (`str`): 変更目的（2〜5 行）
- `base_sha` (`str`): `git merge-base` で取得した比較元 SHA
- `rule_files` (`list[str]`): 確認対象ルールファイル（例: `["AGENTS.md", ".agents/rules/core.md"]`）
- `include_security` (`bool`): DB・スキーマ・認証・権限・セキュリティ・パフォーマンス変更を含む場合 `True`

```python
import subprocess

REVIEW_SCHEMA = {
    "type": "object",
    "properties": {
        "perspective": {"type": "string"},
        "strengths": {"type": "array", "items": {"type": "string"}},
        "issues": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "severity": {
                        "type": "string",
                        "enum": ["Critical", "Important", "Minor"],
                    },
                    "location": {"type": "string"},
                    "title": {"type": "string"},
                    "scenario": {"type": "string"},
                    "fix": {"type": "string"},
                },
                "required": ["severity", "location", "title", "scenario", "fix"],
            },
        },
        "declined_to_judge": {"type": "array", "items": {"type": "string"}},
        "verdict": {"type": "string", "enum": ["READY", "FIX_REQUIRED"]},
        "reasoning": {"type": "string"},
    },
    "required": [
        "perspective",
        "strengths",
        "issues",
        "declined_to_judge",
        "verdict",
        "reasoning",
    ],
}


def run_git(cmd_args):
    res = subprocess.run(
        ["git", *cmd_args],
        capture_output=True,
        text=True,
        check=True,
    )
    return res.stdout.strip()


phase("Collect diff context")
base_sha = args["base_sha"]
summary = args["summary"]
rule_files = args.get("rule_files", [])
include_security = bool(args.get("include_security", False))

diff_stat = run_git(["diff", "--stat", base_sha])
changed_files = [
    line for line in run_git(["diff", "--name-only", base_sha]).splitlines() if line
]
untracked = [
    line
    for line in run_git(["ls-files", "--others", "--exclude-standard"]).splitlines()
    if line
]
raw_diff = run_git(["diff", base_sha])

MAX_DIFF_CHARS = 30000
if len(raw_diff) > MAX_DIFF_CHARS:
    diff_excerpt = (
        raw_diff[:MAX_DIFF_CHARS]
        + "\n\n... (diff truncated; inspect individual files with "
        + f"`git diff {base_sha} -- <path>` or `read_file`) ..."
    )
else:
    diff_excerpt = raw_diff

common_context = f"""## 厳守事項
- Read-Only で調査すること（ファイル編集・git index/HEAD 変更・サブエージェント追加起動は厳禁）。
- すべての指摘に「リポジトリ相対パス:行番号」「具体的な壊れ方／再現シナリオ」「修正方針」を必須とする。
- **Diff-Attribution 原則（out_of_scope 分離）**: `issues` は今回の diff（`+`/`-` 行）およびその直接の影響範囲で新たに導入・露出・悪化した問題のみに限定する。周辺コードの裏取りで見つけた変更前から存在する既存コードの欠陥・規約違反・セキュリティ強化・リファクタ・テスト拡充は、重要度にかかわらず `issues` に含めず `declined_to_judge` へ分離すること。
- **Minor / nitpick 抑制**: `Minor` はバグ誘発や保守性悪化の実害が明確な場合のみ記載し、命名・構成の好み、表現の言い換え、自明なコメント・過剰な防御コード追加等の nitpick は出力しないこと。
- 仕様に明記されていない異常系や境界値も、妥当な期待に反するなら欠陥として指摘すること（The spec is a vision document）。また、複数ルール間の矛盾・優先順位未定義の暗黙決め打ち、実装が暗黙に置く外部前提（原子性・順序・ライフサイクル等）の破綻、既存アサーション・仕様・ゲートを緩めるごまかしも必ず指摘すること。
- 調査対象ファイルの呼び出し元・型定義・ルール正本は必要に応じて read_file 等で直接裏取りすること。

## 変更目的
{summary}

## 比較基準 SHA
{base_sha}

## ルールファイル
{", ".join(rule_files) if rule_files else "(リポジトリルートの AGENTS.md / GEMINI.md 等を確認)"}

## 変更ファイル一覧
{chr(10).join("- " + f for f in changed_files) if changed_files else "(なし)"}

## 未追跡ファイル一覧
{chr(10).join("- " + f for f in untracked) if untracked else "(なし)"}

## git diff --stat
{diff_stat}

## 差分抜粋
{diff_excerpt}
"""

perspectives = [
    (
        "Correctness & Edge Cases",
        "論理バグ、境界値・空値・null 安全、非同期処理（キャンセル・破棄後アクセス・レース）、例外握りつぶし、後方互換性、リソースリーク、および実装が暗黙に置く外部前提（操作の原子性・実行順序・ライフサイクル境界）の破綻を集中的に監査せよ。実害のないスタイル・表現の好み（nitpick）は禁止。今回の変更に直接起因しない既存コードの欠陥や改善提案（out_of_scope）は issues に含めず declined_to_judge へ分離すること（今回の変更で新たに露出・悪化した不具合は対象）。",
    ),
    (
        "Architecture & Project Rules",
        "ルールファイル（AGENTS.md / .agents/rules/* / GEMINI.md 等）の遵守、レイヤー境界、責務分離、DRY 原則（既存ヘルパー重複）、呼び出し元整合性、i18n 漏れ、複数ルール間の矛盾や未定義仕様の暗黙決め打ちを集中的に監査せよ。根拠の薄い nitpick は禁止とし、今回の変更に直接起因しない既存コードの規約違反やリファクタ提案（out_of_scope）は issues に含めず declined_to_judge へ分離すること（今回の変更で新たに導入・悪化した規約違反は対象）。",
    ),
    (
        "Tests & Verification",
        "変更仕様に対するテスト網羅性、アサーションの実効性（壊れたら本当に落ちるか、過度なモックで隠していないか、Safety だけで正常系非自明性を欠く空虚なテストになっていないか）、既存アサーション・仕様・検証ルール側を勝手に緩めてパスさせていないか（ごまかし防止）、境界条件・異常系テストの有無を集中的に監査せよ。自明なゲッター・定数への過剰なテスト追加、上位テストで検証済みの重複ケース、既存テストの命名・構成スタイルの好み（nitpick）、および今回の変更と無関係な既存機能のテスト拡充（out_of_scope、判断保留は declined_to_judge へ分離）は禁止。",
    ),
]

if include_security:
    perspectives.append(
        (
            "Security, Data Integrity & Performance",
            "認証・認可・Security Rules、入力検証、PII/機密情報露出、DB スキーマ/マイグレーション安全性、外部前提（原子的更新・排他制御・権限境界）の破綻、N+1・計算量・メモリ効率を集中的に監査せよ。今回の変更に直接起因しない既存コードのセキュリティ強化・最適化提案（out_of_scope）は issues に含めず declined_to_judge へ分離すること（今回の変更で新たに露出・悪化したリスクは対象）。",
        )
    )

phase("Parallel multi-perspective review")
results = await parallel(
    perspectives,
    lambda p: agent(
        f"あなたは「{p[0]}」担当の独立シニアコードレビュアーです。\n"
        f"担当フォーカス: {p[1]}\n"
        "他観点の一般論には踏み込まず、担当観点を深く掘り下げて調査し、JSON スキーマで finish せよ。\n\n"
        + common_context,
        schema=REVIEW_SCHEMA,
        role=p[0],
        type_name="self",
    ),
)

for r in results:
    log(f"=== {r['perspective']} ({r['verdict']}) ===")
    for issue in r["issues"]:
        log(f"[{issue['severity']}] {issue['location']} - {issue['title']}")

results
```
