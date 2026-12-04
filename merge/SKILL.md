---
name: merge
description: トピックブランチを事前レビュー（pre-pr-review 未実施時）・品質確認の上で Squash merge し、main に戻ってクリーンアップする。
---

# トピックブランチのマージとクリーンアップ

現在のトピックブランチにおける開発を完了し、事前レビュー・PR 処理・Squash merge・ローカルクリーンアップまでを行います。

## 制約・注意事項
- **`gh` コマンドの認証エラー対策**: エージェント環境で `gh` コマンドを使用する際は、必ず `env -u GITHUB_TOKEN -u GH_TOKEN` をプレフィックスに付けて実行してください。

## 手順
1. **事前コードレビュー（`pre-pr-review`）と品質確認**:
   - **二重実行の回避**: 現在の最新差分（コミット済み＋未コミット変更）に対して直前に `pre-pr-review` を完了済みで、その後に追加変更がない場合はスキップします。
   - **自律実行**: 上記に該当せず、かつドキュメントの誤字脱字修正や 1〜2 行の明白な設定微調整など極めて軽微な変更でない場合は、`pre-pr-review` スキルを読み込んで実行し、`Critical` / `Important` な指摘を解消・再検証してから次へ進みます。
   - **CI 検証方針**: リポジトリの公開状態を確認し、Public リポジトリでは CI 通過を確認、Private リポジトリでは GitHub Actions を待たずローカルの品質ゲート（format / analyze / lint / test 等）でワークフロー相当の検証を完了させます。
2. **プルリクエスト（PR）の処理**:
   - 未コミットの変更があれば適切な粒度でコミット・プッシュします。
   - 関連する Issue がない場合は新規作成し、直近の未クローズのマイルストーン（およびリポジトリ規約のラベル）を紐づけます。
   - 関連する PR が存在しない場合は、変更内容（`git diff`）と `pre-pr-review` 結果サマリから適切なタイトル・説明を考案して新規作成し、Issue を紐づけます（`Closes #<Issue番号>`）。
   - PR が Draft 状態の場合は `Ready for review` に変更します。
3. **マージの実行**:
   - PR を **Squash and merge** でマージします（`--delete-branch` でリモートブランチも削除します）。
4. **ローカルのクリーンアップ**:
   - `main`（またはデフォルトブランチ）に切り替えて最新状態（`git pull --ff-only`）にし、マージしたローカルのトピックブランチを削除します。
     - *※ Squash merge によるコミットハッシュの不一致で `git branch -d` が警告エラーになった場合は、リモートでマージ完了していることを確認した上で `-D` で強制削除してください。*
   - *※ Git worktree 内で作業しており別 worktree が `main` をチェックアウト中の場合は、現 worktree を `git fetch origin --prune && git checkout --detach origin/main` へ移動してトピックブランチを `-D` 削除し、メイン worktree がクリーンであれば `git -C <main-worktree> pull --ff-only` で最新化します。*
