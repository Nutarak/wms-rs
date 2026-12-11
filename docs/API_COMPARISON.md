# Java 版との API 出力の比較

Java 版（[Nutarak/wms](https://github.com/Nutarak/wms)）と Rust 版に同じ操作を順に送り、
ステータスコード・Content-Type・JSON を 1 件ずつ比べた結果です（2026-12-11）。

## 方法

- 両方を **空の DB ＋ マスタデータのみ**（`DEMO_DATA_ENABLED=false`）で起動し、同じ順序で API を呼ぶ。ID・伝票番号まで一致するかを見る
- シナリオは 106 件（`scripts/compare-api.mjs`）
  - 認証（ログイン成功・失敗・空入力、トークンなし・不正）
  - マスタ（検索・登録・重複・入力エラー・楽観ロックの競合・権限エラー）
  - 入荷（登録・入力エラー・入荷確定・二重確定・取消）、在庫・在庫履歴
  - 出荷（引当・在庫不足・出荷確定・取消による引当解除）
  - 棚卸（開始・同じエリアの二重開始・棚卸中エリアへの入庫／引当・実数入力・確定）
  - ダッシュボード、3D 倉庫ビュー（`/api/warehouse/scene`）
- 日時は値が実行時刻で変わるため `<timestamp>` に置き換えて比べ、形式だけ別に確認する

```bash
# Java 版（wms リポジトリでビルドしたイメージ）と Rust 版を、それぞれ専用の空の DB で起動する
docker network create wmscmp
for n in java rs; do
  docker run -d --name wmscmp-$n-db --network wmscmp \
    -e POSTGRES_DB=wms -e POSTGRES_USER=wms -e POSTGRES_PASSWORD=wms postgres:16-alpine
done
SECRET=compare-secret-0123456789abcdef-0123456789
docker run -d --name wmscmp-java --network wmscmp -p 18080:8080 \
  -e DB_URL=jdbc:postgresql://wmscmp-java-db:5432/wms -e JWT_SECRET=$SECRET -e DEMO_DATA_ENABLED=false wms-backend
docker run -d --name wmscmp-rs --network wmscmp -p 18081:8080 \
  -e DATABASE_URL=postgres://wms:wms@wmscmp-rs-db:5432/wms -e JWT_SECRET=$SECRET -e DEMO_DATA_ENABLED=false wms-rs
node scripts/compare-api.mjs
```

## 結果：106 件すべて一致

**正常系・業務エラー・形式エラーのすべてで、ステータス・Content-Type・JSON が一致**（ID と伝票番号も同じ）。

最初の比較では 106 件中 58 件の一致だった。差異は両方の版を直してそろえた。

### Rust 版を直したもの（58 件 → 95 件一致、wms-rs `877c641`）

| 内容 | 修正 |
|---|---|
| エラー応答に `instance`（リクエストのパス）がなく、`"type": "about:blank"` が付いていた（38 件） | Java 版（Spring の ProblemDetail）と同じく `instance` を付け、`type` は省略 |
| URL・クエリの形式エラー（`/api/items/abc`、列挙型にない値、存在しない日付）が axum の英語の text/plain だった | 日本語の Problem Details（400「リクエストの形式が正しくありません」） |

### Java 版を直したもの（95 件 → 106 件一致、wms `3c065e5`）

| 内容 | 修正前（Java 版） | 修正後（両方） |
|---|---|---|
| 未ログイン・トークン不正（401） | 本文なし | Problem Details（「認証が必要です。ログインしてください」） |
| 存在しない API（404）・URL／クエリの形式エラー・JSON の構文エラー（400） | Spring の既定の形（`timestamp` / `error` / `path`） | Problem Details |
| 必須項目なし（ログイン、安全在庫数、有効／無効、`version`、明細など）と文字数上限 | 英語の既定メッセージ（`must not be null` など） | 日本語（「パスワードは必須です」など） |
| 棚番・商品コード・取引先コードが空 | 「英数字とハイフンのみ使えます」になることがあった（Bean Validation のチェック順が不定） | 常に「〜は必須です」 |

### 比較の対象外にしたもの

| 内容 | Java 版 | Rust 版 |
|---|---|---|
| 日時の小数部の桁数 | 末尾の 0 を省くため 5〜6 桁 | 常に 6 桁（どちらも UTC の ISO 8601 で、画面の表示は同じ） |
| `/actuator/health` | `{"groups":["liveness","readiness"],"status":"UP"}` | `{"status":"UP"}` |

画面（`frontend/src/api/client.ts`）はエラーの `detail` と `errors` だけを使い、本文が JSON でなければ
「エラーが発生しました (ステータス)」と表示するので、どちらの形でも動作する。
