---
name: auto-ci-repair
description: GitHub Actions の CI 実行完了をバックグラウンド監視（Reactive Wakeup）し、失敗時にログを調査して自律的に修正・プッシュ・解決する。ローカルの単発テスト実行や PR レビューコメント対応（reflect-reviews）には使わない。
---

# Auto CI Repair Skill

GitHub Actions の CI ワークフローをバックグラウンドで監視し、失敗時にログを取得して自律的に原因特定・修復・再検証するためのスキルです。

## ワークフロー

### 1. CI 待機の開始 (Reactive Wakeup)

PR 作成完了時（または追加プッシュ完了時）、ユーザーへの報告と同時に以下のコマンドを**バックグラウンドタスク**として起動します（プロジェクトに `task flutter:wait-ci` 等の専用ラッパーがある場合はそれを優先）。

```bash
env -u GITHUB_TOKEN -u GH_TOKEN gh pr checks --watch --interval 15
```

> **ポイント**:
> - `run_command` で `WaitMsBeforeAsync: 500` 等の短い待機時間を指定してバックグラウンドへ送り、ツール呼び出しを終了します。
> - CI 実行中はユーザーとの対話をブロックせず、完了（成功または失敗）した瞬間にエージェントが自動起床（Reactive Wakeup）します。

---

### 2. CI 実行結果の判定

プロセス完了時の終了コード（Exit Code）および出力を確認します。

#### パターン A: すべてのチェックが成功（exit code 0）
- CI がすべて Green でパスしたため、処理を終了します（必要に応じて簡潔に報告）。

#### パターン B: チェックの失敗（exit code 1）
1. **失敗ログの取得**:
   - PR のチェック一覧または直近の run ID を確認:
     ```bash
     env -u GITHUB_TOKEN -u GH_TOKEN gh run list --limit 5
     ```
   - 失敗したステップのログを取得:
     ```bash
     env -u GITHUB_TOKEN -u GH_TOKEN gh run view <run_id> --log-failed
     ```
   - アカウントの決済上限等（Spending limit / Billing）に起因するインフラ起因エラーの場合は、コード修正を行わず理由をユーザーに報告します。

2. **原因特定と自動修復**:
   - **フォーマット不一致**: プロジェクトのフォーマッタ（`dart format`, `melos run format`, `prettier` 等）を実行。
   - **静的解析エラー・警告 (`--fatal-infos` 等)**: `dart analyze`, `npm run lint` 等を実行し、警告・info をすべて解消。
   - **コード生成・i18n 差分**: `build_runner`, `slang`, `gen-l10n` 等を再実行して生成差分を更新・未翻訳漏れを解消。
   - **テスト失敗**: 失敗したテストケースを特定し、アサーション削除やテストスキップを行わず根本原因（プロダクションコードまたは仕様変更に合うテスト期待値）を修正。

3. **修正のコミット & プッシュ**:
   - Conventional Commits に従いコミットを作成してプッシュします：
     ```bash
     git commit -m "fix(ci): CIチェック失敗に伴う修正"
     git push
     ```

4. **再検証ループ**:
   - プッシュ後、再度 `env -u GITHUB_TOKEN -u GH_TOKEN gh pr checks --watch --interval 15` をバックグラウンド実行し、CI がパスするまで自律的にループ検証します。

5. **ユーザーへの報告**:
   - CI が Green になった後、発生したエラー原因と修正内容を報告します。
