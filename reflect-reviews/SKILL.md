---
name: reflect-reviews
description: 提示されたコードレビューの指摘内容を精査し、妥当な修正の反映や却下判断、プルリクエストへのコミット追加を行う。
---

# レビュー内容の反映

メッセージに添えられているレビュー情報を漏れなく読んで理解し、以下を行う。

- 確実に妥当なもの: レビューを参考に適切に改善
- 妥当ではないもの: その理由を述べつつ却下する
- 判断に迷うもの: 相談して判断を仰ぐ

そのレビューが紐付くプルリクがOpenなら、そこに追加コミットで対応して。

紐付くプルリクがなかったりClose・マージ済みなら、プルリクを作成して。
その際、「確実に妥当なもの」のみの場合は普通のプルリク、それ以外の場合はDraftプルリクとする。
レビューアには mono0926 を設定する。

ただし、すべて却下で変更内容ゼロの場合はプルリク作成はしない。

レビュアーがCopilotの時、それはbotだから人間に対してではなくbotに対して自然な振る舞いをして。
もしレビュアーが人間だったらお礼を言った方が良いね。

## すり抜けテレメトリの記録（任意・自動連携）

レビュー対応完了後、`~/.gemini/config/skills/pre-pr-review/scripts/telemetry.mjs` がローカルに存在する場合のみ、`pre-pr-review` で防げなかった外部指摘（すり抜け）と却下内訳を 1 行記録して次回最適化に活かす（存在しない環境ではスキップする）：

```bash
TELEMETRY="$HOME/.gemini/config/skills/pre-pr-review/scripts/telemetry.mjs"
if [ -f "$TELEMETRY" ]; then
  node "$TELEMETRY" record-escape --json '{
    "repo": "<repo-basename>",
    "source": "copilot",
    "prePrReviewRan": true,
    "prePrMode": "lite",
    "findings": [
      {
        "category": "async_lifecycle",
        "severity": "important",
        "accepted": true,
        "abstractLesson": "<固有名詞・実コード片を含まない抽象教訓>"
      }
    ]
  }'
fi
```

- `category` は `correctness` / `edge_case` / `async_lifecycle` / `security` / `data_integrity` / `architecture_rules` / `test_gap` / `ai_prompt` / `ops_script` / `other` から選択する。
- `abstractLesson` や `repo` には PII・実コード片・ローカル絶対パスを含めないこと。
