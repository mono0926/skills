# Antigravity & Gemini 監査チェックリスト・落とし穴集

[SKILL.md](../SKILL.md) の各 Phase で参照する具体的な検査コマンド・設定テンプレート・既知の落とし穴です。

---

## 1. Antigravity 設定ファイルの配置と予算目安

| 対象 | 代表パス（設定基盤により `~/.gemini/config` と `~/.gemini/sync-config` 等がシンボリックリンク接続される場合あり） | 確認ポイント |
| :--- | :--- | :--- |
| グローバル指示 | `~/.gemini/GEMINI.md`（リンク元含む） | **24KB 未満**・全ルール合算 20,000 トークン予算意識 |
| CLI 設定 | `~/.gemini/antigravity-cli/settings.json` | `agy models` の現行表示ラベルと一致しているか（旧 `"Gemini 4 ..."` ラベルや旧世代モデルが残っていないか）・JSON 妥当性 |
| ホスト設定 | `~/.gemini/config/config.json` | 重複/未認証プラグイン無効化・`globalPermissionGrants` 重複・旧サーバー名整理 |
| MCP 設定 | `~/.gemini/config/mcp_config.json` | 平文トークン排除・未使用重いサーバー `"disabled": true`・重複ツール `disabledTools` |
| スキル一覧 | `~/.gemini/config/skills/`（`skills_sync` 管理下） | インデックス合算 **20,000 トークン予算**を意識し常時ロードをスリム化 |
| リポジトリ指示 | `<repo>/AGENTS.md` + `<repo>/.agents/rules/*.md` | 旧 `.agent/` やサブディレクトリ配置の廃止、`trigger` の適切な使い分け |

### 確認コマンド例
```bash
# サイズ・フロントマター確認
wc -c -l ~/.gemini/GEMINI.md AGENTS.md .agents/rules/*.md 2>/dev/null

# ローカル絶対パスの残存チェック（リポジトリ内は 0 件にする）
git grep -n -E '(/Users/|/home/|C:\\)' -- AGENTS.md .agents/ || echo "CLEAN"

# スキルインデックス文字数の集計
python3 - <<'PY'
import glob, os, re
for base_label, root in [("global", "~/.gemini/config/skills"), ("local", ".agents/skills")]:
    paths = sorted(glob.glob(os.path.expanduser(f"{root}/*/SKILL.md")))
    total = 0
    for p in paths:
        txt = open(p).read()
        m = re.search(r"^description:\s*(.+)$", txt, re.M)
        total += len(os.path.basename(os.path.dirname(p))) + (len(m.group(1)) if m else 0)
    print(f"{base_label}: {len(paths)} skills, {total} name+desc chars")
PY
```

---

## 2. `config.json` / `mcp_config.json` チェック項目

1. **秘密情報・不要残骸の確認**:
   - `mcp_config.json` や `settings.json` のヘッダ（`Authorization: Bearer ...` 等）に平文トークンが残っていないか。
   - すでに `"disabled": true` で長期未使用のサーバー設定（特に認証トークンを抱えたままのもの）を削除できるか。
   - 同期スクリプト（例: `setup.sh`）がある場合、`~/.gemini/antigravity/mcp_config.json` と `~/.gemini/config/mcp_config.json` の両方へ正しくリンクされているか。
2. **プラグイン＆ツール重複**:
   - ホスト組み込みまたは別 MCP と機能が丸被りするプラグイン（例: `google-developer-knowledge` と他公式ドキュメント MCP、未接続の Workspace プラグイン群）を無効化する。
   - 特定 MCP が他 MCP と同種ツールを提供している場合は、`mcp_config.json` の `"disabledTools": [...]` で重複ツールのみ抑止する。
3. **JSON 編集の安全策**:
   ```bash
   mkdir -p ~/.agents/tmp
   cp ~/.gemini/config/config.json ~/.agents/tmp/config.json.bak
   # 編集後
   python3 -m json.tool ~/.gemini/config/config.json >/dev/null
   ```

---

## 3. `skills-sync` 最適化 & 公開スキル昇格時の検査

1. **`skills.yaml` よくある落とし穴**:
   - リポジトリ指定直下の除外・個別指定リストがインデント崩れで無効化されていないか。
   - 移行完了済みの一時スキル（例: 過去のアップグレード専用スキル）は `!skill-name` で除外する。
   - 特定案件専用スキル（3D モデリング、スキャン処理等）は `<対象プロジェクトディレクトリ>:` ブロックへ移してグローバル予算から外す。
   - 同期後に作業ツリー内のロックファイル（例: `skills-lock.json`）でキー順並べ替えのみの差分が出た場合、JSON 値として意味的同一なら戻してノイズを防ぐ。
2. **公開スキルリポジトリへの昇格前検査（必須）**:
   ```bash
   # Agent Skills 仕様準拠確認
   dart run skills_lint@ --check-relative-paths --skills-directory <public_skills_repo>
   dart run skills_lint@ --check-relative-paths --skill <public_skills_repo>/<skill-name>

   # PII・メール・私用/業務リポジトリ固有文字列・ローカル絶対パス検査（パターンは環境に合わせて拡張）
   grep -rnE '/Users/|/home/|@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}|private-project-keyword' <public_skills_repo>/<skill-name> || echo "CLEAN"
   ```
   - ドキュメント・スキル内のリポジトリ参照には相対パスのみを記載し、公開可能スキルに固有環境依存の前提を持ち込まない（サンプルメールアドレスが必要な場合も `@example.com` 等を使う）。

---

## 4. Gemini API / Dotprompt / Remote Config チェック項目

1. **設定・パラメータの最新化**:
   - `latest-model.md` / `deprecations.md` と照合し、廃止・自動転送モデル（例: `gemini-4-argon`, `gemini-2.5-*` 等）が残っていないか確認する。
   - 現行世代モデルでは旧世代の思考予算パラメータ（`thinkingBudget` 等）ではなく、公式最新の思考制御（`thinkingConfig.thinkingLevel`、Interactions API では `thinking_level`）を使用し、`minimal` を含むモデル別対応レベルと `thinkingBudget` 排除を確認する。
   - 非推奨となったサンプリングパラメータ（例: `temperature` / `top_p` / `top_k`）や prefilled model turn が残っていないか確認する（既存コード・テストに互換フィールドがある場合は最新の仕様通り未送信＝`null` を維持するテストへ更新する）。
   - モデル世代更新に伴う既定挙動・移行上の破壊的変更（例: 動画の `processing: "auto"` 既定化、PDF の `page_image` のみ既定送信、Decisions API の閾値再較正など）を確認する。
2. **暗黙コンテキストキャッシュ向けプロンプト構造**:
   - `thinkingLevel` → `tools` → `system` → `user` の順にプレフィックスがシリアライズされるため、長い共通ルール・出力フォーマット規約・カテゴリ定義等は `{{role "system"}}` 先頭に固定配置し、動的変数・画像（`{{media ...}}`）・可変 JSON は `{{role "user"}}` 末尾へ配置する。
   - 明示キャッシュ非対応モデルで `cachedContents` / `caches.create` が残っていないか確認し、キャッシュ書込課金・TTL 仕様変更（オプトアウト可否含む）も合わせて点検する。
3. **意図的な旧モデル維持箇所の保護**:
   - CLI ツールの `enum` 制限やランタイム SDK バージョン制約（例: `arb_translate` の固定モデルリスト、Cloud Build ランタイムの Dart SDK 上限、軽量画像モデルの用途別選定）により意図的に旧版を残す場合は、該当箇所の直上に理由コメントを明記する。
4. **Remote Config ライブドリフト検証（デプロイ前必須）**:
   - ローカルテンプレートをそのまま本番へ反映すると、管理コンソール上の変更や環境別パラメータを誤って上書きする恐れがある。必ず事前に環境ごとの現在値を取得して差分が意図したものだけか検証する：
   ```bash
   firebase remoteconfig:get --project <project-id> -o ~/.agents/tmp/rc_live.json
   # ローカル template.json との差分（version / etag 以外）を検証後に即削除
   rm -f ~/.agents/tmp/rc_live.json
   ```

---

## 5. Dart ネイティブ `plugins:` 段階移行パターン

Dart 3.14 以降では `analyzer.plugins`（旧 `custom_lint` 経由）ではなくトップレベル `plugins:` を使用する。移行で既存コードの未検出違反が一斉に顕在化した場合は、以下のように **違反のないルールだけ先に有効化し、既存違反ルールを一時抑止＋Issue 化** する：

```yaml
# analysis_options.yaml
plugins:
  riverpod_lint:
    version: ^3.2.0
    diagnostics:
      # 旧 analyzer.plugins 時代は未実行だった既存違反（別 Issue で段階解消するため一時無効化）
      # (rule_a: XX, rule_b: YY)
      rule_a: false
      rule_b: false
```

- **推奨優先順位（Issue 記載用）**:
  1. **高（ライフサイクル・バグ直結）**: `keepAlive` 依存不整合や Provider 内 `BuildContext` 保持など実行時不具合につながるルール
  2. **中（スコープ宣言整合）**: Scoped Provider 宣言漏れ
  3. **低〜中（設計スタイル・テスト Fake）**: Notifier 公開プロパティ等（テストモック/Fake に集中しがち）

---

## 6. `jscpd` 設定・モノレポ特有の落とし穴

1. **`"**/lib/**"` による全除外バグに注意**:
   - Functions のビルド成果物（例: `functions/lib/**`）を除外したい意図で `"ignore"` に `"**/lib/**"` を書くと、Dart パッケージ配下の `packages/*/lib/**` まで丸ごと除外され、計測対象が空（クローン 0 件扱い）になる。
   - **対処**: `"ignore"` には **`"<functions_dir>/lib/**"` のようにディレクトリ限定パス**を指定し、実際にパッケージ配下の `.dart` ファイルがスキャンされていること（`check:duplication:health` や出力のクローン一覧）を目視確認する。
2. **意図的な分離境界の保護（`skipIsolated`）**:
   - 独立ウィジェット層とドメインコア層など、アーキテクチャ上あえて依存分離しているディレクトリ間は `.jscpd.json` の `"skipIsolated"` へ明記し、誤検知による境界破壊を防ぐ。
3. **CI / フォーマット検証スクリプトの挙動確認**:
   - ワークフローのフォーマットチェックが `git ls-files '*.dart' --modified` に依存している場合、ローカルの未コミット状態で走らせると変更ファイル自体を未フォーマットとして検出しやすい。また複合コマンド実行時は `set -e`（または `&&` 連結）を付け、途中のスクリプト失敗が後続コマンドの成功で隠れないようにする。
