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
   - **スタンプによる自動判定（二重実行の回避）**: まず対象リポジトリで `node ~/.gemini/config/skills/pre-pr-review/scripts/telemetry.mjs check-status --json` を実行します（直前の会話コンテキストで完了済みの場合も含め、機械的に最新状態を判定します）。
     - `reviewed: true`（`reason: "tree_exact_match"`）の場合: 最新状態（未コミット状態でレビューした変更をそのままコミットした場合を含む）まで `pre-pr-review` 済みのため **スキップ** し、`stamp` の情報（`mode` / `rounds`）を PR 本文へ転記します。
     - `reason: "base_advanced_same_diff"`（`sameDiffOnly: true`）の場合: 自身の変更差分自体はレビュー済みと完全一致しベースブランチの無関係な更新を取り込んだだけのため、品質ゲートの再通過のみでスキップ可能です（重要基盤ファイルへの波及が疑われる場合のみ再確認します）。
     - 上記以外（`no_stamp` / `verdict_not_ready` / `changed_since_review`）の場合: ドキュメントの誤字脱字修正や 1〜2 行の明白な設定微調整など極めて軽微な変更でない限り、`pre-pr-review` スキルを読み込んで実行し、`Critical` / `Important` な指摘を解消・再検証して `telemetry.mjs record-review`（スタンプ自動記録）を完了させてから次へ進みます。
   - **CI 検証方針**: リポジトリの公開状態を確認し、Public リポジトリでは CI 通過を確認、Private リポジトリでは GitHub Actions を待たずローカルの品質ゲート（format / analyze / lint / test 等）でワークフロー相当の検証を完了させます。
2. **プルリクエスト（PR）の処理**:
   - 未コミットの変更があれば適切な粒度でコミットし、PR ブランチをプッシュします（`pre-pr-review` で分割作成したレビュー前実装コミットと `fix(review): pre-pr-review Round N 指摘対応` コミットは `--amend` や事前のローカル squash で潰さずそのままプッシュし、PR の Commits タブに履歴を残した上で Step 3 の Squash merge に進みます）。
   - 関連する Issue がない場合は新規作成し、直近の未クローズのマイルストーン（およびリポジトリ規約のラベル）を紐づけます。
   - 関連する PR が存在しない場合は、変更内容（`git diff`）と `pre-pr-review` 結果サマリから適切なタイトル・説明を考案して新規作成し、Issue を紐づけます（`Closes #<Issue番号>`）。
   - PR が Draft 状態の場合は `Ready for review` に変更します。
3. **マージの実行**:
   - PR を **Squash and merge** でマージします（`--delete-branch` でリモートブランチも削除します）。
4. **ローカルのクリーンアップ**:
   - `main`（またはデフォルトブランチ）に切り替えて最新状態（`git pull --ff-only`）にし、マージしたローカルのトピックブランチを削除します。
     - *※ Squash merge によるコミットハッシュの不一致で `git branch -d` が警告エラーになった場合は、リモートでマージ完了していることを確認した上で `-D` で強制削除してください。*
   - **Git worktree 内で作業しており別 worktree が `main` をチェックアウト中の場合**:
     1. 現 worktree を `git fetch origin --prune && git checkout --detach origin/main` へ移動し、マージ済みトピックブランチを `-D` で削除します。
     2. メイン worktree の `main` を以下のルールで最新化します（IDE・ビルドツールの自動生成ノイズ等で `main` の追従が止まり続けないようにします）:
        - **クリーンな場合**: そのまま `git -C <main-worktree> pull --ff-only` を実行します。
        - **IDE・ビルドツール等の自動生成ノイズ差分のみの場合**: `git -C <main-worktree> diff`（および必要に応じて `origin/main` との差分）を確認し、`Package.resolved`・`*.xcworkspacedata`・`xcuserdata/`・`Podfile.lock`・`GeneratedPluginRegistrant.*`・`.flutter-plugins*` 等、明らかにユーザーの手動編集ではない自動生成差分のみであれば `git -C <main-worktree> restore -- <files>` で破棄してから `git -C <main-worktree> pull --ff-only` を実行します。
        - **手動編集の可能性がある、または判断が微妙な未コミット変更がある場合**: 破棄せず `git -C <main-worktree> stash push -u -m "auto-stash before merge sync (<branch>)"` で一時退避してから `git -C <main-worktree> pull --ff-only` を実行し、完了後に `git -C <main-worktree> stash pop` で復元を試みます。
          - `stash pop` がコンフリクト等で失敗した場合は、`git -C <main-worktree> reset --merge` でメイン worktree をクリーンな最新 `main` に戻し（stash エントリは保持されます）、退避が残っている旨と内容を完了報告に記載します。
        - **ローカル `main` に未プッシュコミットがあり `--ff-only` が失敗した場合**: 無理にリセットせず最新化を中止してユーザーへ報告します。
