---
name: marionette-regression-testing
description: >-
  Flutter アプリ（macOS / Chrome 等）に対して Marionette MCP を用いた E2E 回帰テスト、
  CRUD 操作検証、UI 探索、Dart VM Service / Crashlytics ログ完全監視を自律的に実施する手順。
  単発の Unit/Widget テスト実装（test-driven-development）やプロジェクト固有の総合 UX 監査スキルがある場合の主監査には使わない。
---

# Marionette による Flutter E2E 回帰テスト ガイドライン

`marionette` MCP サーバーと Flutter の Dart VM Service を連携させ、実機（macOS デスクトップまたは Chrome Web）上で自動 UI テスト・回帰テストサイクルを回すための標準手順書です。

---

## 1. アプリの起動と Marionette 接続

### 1-1. アプリのバックグラウンド起動
`run_command` を使用し、`WaitMsBeforeAsync: 10000`, `IsDaemon: true` で起動します（対象アプリのエントリポイントや Flavor に応じてフラグを調整してください）。

```bash
flutter run -d macos -t lib/main.dart
```

### 1-2. VM Service URI の抽出
起動ログ（タスクログ）から `ws://127.0.0.1:.../ws` の URI を抽出します。

```text
The Dart VM Service is available at: http://127.0.0.1:60088/u8jmqr6ViwQ=/
```

WebSocket URI 例: `ws://127.0.0.1:60088/u8jmqr6ViwQ=/ws`

### 1-3. Marionette への接続
`marionette` MCP の `connect` ツールを呼び出します：

```json
{
  "vm_service_uri": "ws://127.0.0.1:60088/u8jmqr6ViwQ=/ws"
}
```

---

## 2. テスト容易性の向上（セレクタ Key の付与）

Flutter の UI ツリーは動的で深いネストを持つため、主要な操作起点（FAB、ヘッダーボタン、ドロワー内タイル、重要メニュー等）にはコード側で `ValueKey` を付与します。

```dart
IconButton(
  key: const ValueKey('home_drawer_button'),
  ...
)

FloatingActionButton.extended(
  key: const ValueKey('add_item_button'),
  ...
)
```

- **Hot Reload の活用**: Key を追加した後は、Marionette の `hot_reload`（または `hot_restart`）を実行して即座に実機に反映させます。

---

## 3. UI 操作 & 画面確認ループ

### 3-1. インタラクティブ要素の取得
`marionette` の `get_interactive_elements` ツールを呼び出し、各要素の `bounds`（座標・サイズ）・`Text`・`Key` を確認します。

### 3-2. 操作の実行
- **タップ** (`tap`):
  - Key がある場合: `{"key": "add_item_button"}`
  - テキストがある場合: `{"text": "保存"}`
  - 座標指定の場合: `{"coordinates": {"x": 400.0, "y": 104.0}}`（`bounds` の中心を計算）
- **テキスト入力** (`enter_text`):
  - 入力フィールドをタップしてフォーカスを当てた後、実行：`{"focused_element": true, "input": "テスト文字列"}`
- **スクロール / スワイプ** (`swipe`):
  - 例: `{"startX": 400, "startY": 450, "endX": 400, "endY": 150}`

### 3-3. スクリーンショットによる視覚的検証
操作後は必ず `take_screenshots` を呼び、得られた画像を `read_file` で視覚確認します。
- 赤画面（`ErrorWidget`）になっていないか
- 期待するダイアログや画面が正しくレンダリングされているか
- リスト件数やテキストが意図通り更新されているか

---

## 4. CRUD 往復テストの標準パターン

データの作成だけでなく、**「作成 → 詳細閲覧 → 編集 → 削除ダイアログ → 削除実行 → 一覧画面復帰」** のライフサイクル全体を一巡させます。

1. **作成 (Create)**: 追加ボタンタップ → 入力フォーム表示 → テキスト入力 → 保存。一覧画面に戻り即座に表示・件数増加することを確認。
2. **閲覧 (Read)**: 新規作成した項目をタップして詳細画面へ遷移し、表示データが入力内容と一致していることを確認。
3. **編集 (Update)**: 編集ボタンタップ → 変更・保存。詳細および一覧に反映されることを確認。
4. **削除 (Delete)**: 削除メニュー → 確認ダイアログ → 削除実行。一覧画面へ pop し、対象データが消去され件数が元に戻ることを確認。

---

## 5. ログの完全検証義務 (False-Negative 防止)

画面が正常に見えていても、バックグラウンドや画面 Pop 時に例外が発生している場合があります。各主要操作の後には必ずプロセスログ（タスクログ）および `get_logs` を確認します：

- **チェック項目**:
  - `FlutterError:` や `Another exception was thrown:` が 0 件であること
  - Crashlytics / エラーレポーティングの例外ログ出力がないこと
  - Riverpod のライフサイクル例外（`Cannot use the Ref of ... after it has been disposed`）がないこと
  - コントローラー破棄例外（`A TextEditingController was used after being disposed`）がないこと

---

## 6. 認証フロー & ハイブリッド検証パターン

アカウントのサインイン、連携（リンク）、解除（アンリンク）、および退会を検証する際の標準プラクティスです。

### 6-1. 外部承認を伴うハイブリッド検証
Marionette MCP は Flutter アプリ内部の Widget ツリーのみを操作でき、OS ネイティブダイアログ（macOS の Apple ID 承認シート等）や外部ブラウザ（Google OAuth 画面）は操作できません。
1. **エージェントが操作を開始**: 連携スイッチやサインインボタンを押下し、外部承認待ち状態にする。
2. **ユーザーへ外部承認を依頼**: ユーザーに OS シートまたはブラウザでの認証承認を依頼する。
3. **エージェントが自動検証を再開**: 完了合図を受けてスクリーンショット・インタラクティブ要素・プロセスログから認証後の状態同期を検証する。

### 6-2. macOS 版 Sign in with Apple 要件
macOS アプリで Sign in with Apple や Apple トークンの Revoke を検証するには、`macos/Runner/DebugProfile.entitlements` および `Release.entitlements` に `com.apple.developer.applesignin` が付与されている必要があります。

### 6-3. プロバイダ別の連携解除 (Revoke) 挙動差
- **Google**: バックグラウンドの `disconnect()` のみで即座に連携解除されます（再認証不要）。
- **Apple**: RevokeToken に `authorizationCode` が必須なため、連携解除や退会処理時にも Apple ID 認証シートが再表示されます。

---

## 7. クリーンアップ

1. **テストデータの消去**: テスト中に作成したデータは完了時に削除して元の状態に戻します。
2. **実行中プロセスの停止**: テスト完了後、`manage_task` で `flutter run` のタスクを `kill` します。

---

## 8. 探索テストから自動テストへの落とし込みワークフロー

Marionette MCP による実機探索完了後は、回帰コストを下げるため速やかにコード化された自動テストへ落とし込みます。

### 8-1. テストレイヤーの棲み分け
1. **全画面・全ルートスモークテスト (`package:flutter_test`)**: ルーター定義上の全ルートを網羅的にマウント・Pop し、依存解決漏れや Pop 時の破棄例外を検知。
2. **Unit Test (`package:test`)**: パース・正規化・ドメイン計算ロジック。
3. **Widget Test (`package:flutter_test`)**: 単一画面・ダイアログの描画、入力バリデーション、ライフサイクル検証。
4. **Integration Test (`package:integration_test`)**: 主要 E2E フロー。
5. **Marionette MCP**: 初期探索、OS ネイティブ連携を伴うハイブリッド検証、実機視覚確認。

### 8-2. 落とし込みの標準手順
1. **全画面網羅の担保**: 新規画面・ルート追加時は全ルートスモークテスト対象へも追加する。
2. **セレクタ Key の再利用**: Marionette 探索時に付与した `ValueKey` を `find.byKey()` で再利用する。
3. **Fakes による外部依存分離**: 実ネットワークや Firebase Auth 依存を Fake に差し替え、決定論的に再現させる。
4. **バグ再現テストの義務化**: Marionette で検知・修正した不具合は必ず再発防止テストとして固定化する。
