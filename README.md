# WMS 倉庫管理システム（Rust 版）

[![CI](https://github.com/Nutarak/wms-rs/actions/workflows/ci.yml/badge.svg)](https://github.com/Nutarak/wms-rs/actions/workflows/ci.yml)

倉庫の入荷・出荷・在庫・棚卸を管理する Web アプリケーションです（ポートフォリオ用）。
[Nutarak/wms](https://github.com/Nutarak/wms)（Java / Spring Boot 版）のバックエンドを **Rust** で書き直したもので、
フロントエンド（React + three.js の 3D 倉庫ビュー・入職前トレーニング）はそのまま使っています。
API の URL・JSON の形・エラー形式は Java 版と同じです。

## 公開デモ

**https://wms-rs-demo.onrender.com** （管理者 `admin` / `admin123`、作業者 `operator` / `operator123`。ログイン画面からも選べます）

- 3D 倉庫ビュー：https://wms-rs-demo.onrender.com/warehouse-3d
- 入職前トレーニング（ログイン不要）：https://wms-rs-demo.onrender.com/training
- 無料プランのため、しばらくアクセスがないと休止します。最初の表示に 1 分ほどかかることがあります。
- データは再起動のたびに初期状態に戻ります。自由に操作してください。

## 技術スタック

| 層 | 使っているもの |
|---|---|
| バックエンド | Rust（edition 2024）/ axum 0.8 / tokio / sqlx 0.9（PostgreSQL）/ jsonwebtoken / bcrypt |
| DB | PostgreSQL 16（マイグレーションは sqlx migrate。起動時に自動適用） |
| フロントエンド | React 19 / TypeScript / Vite / Ant Design / three.js |
| テスト | `#[sqlx::test]`（テストごとに使い捨ての DB を作る）で API を結合テスト（44 件） |
| 配信 | 1 つの Docker イメージ（Rust バイナリが API と画面の両方を配信）→ Render + Neon |

## Java 版との対応

| 関心事 | Java 版 | Rust 版 |
|---|---|---|
| Web / ルーティング | Spring MVC | axum（`src/routes/*.rs`） |
| DB アクセス | MyBatis | sqlx（SQL を直接書く） |
| マイグレーション | Flyway | sqlx migrate（`migrations/`） |
| 認証 | Spring Security + JWT | 自前の extractor（`src/auth.rs`）+ JWT（HS256） |
| 入力検証 | Bean Validation | `Validate` トレイト（`src/validate.rs`）。項目ごとのエラーを `errors` に返す |
| トランザクション | `@Transactional` | ハンドラが `pool.begin()` し、業務処理は `&mut PgConnection` を受け取る関数 |
| 在庫の排他制御 | 悲観ロック `FOR UPDATE` | 同じ（`ORDER BY id` でデッドロックを避ける）。入荷は条件付き `UPDATE`、棚卸の開始は `LOCK TABLE` |

## 業務ルール（Java 版と同じ）

- 在庫は「棚（ロケーション）× 商品」単位。引当は棚コード順に取り、足りなければ何も引き当てない。
- 引当済みの在庫は他の出荷指示に使えない。同時に引当しても在庫を超えない（並行テストあり）。
- 棚卸中のエリアは入庫・引当・出荷ができない。確定時に実数が引当済数を下回る場合は確定できない。
- 在庫の増減は必ず在庫履歴に残し、在庫数は履歴の合計と一致する。
- 管理者のみ：マスタ更新、入荷予定・出荷指示・棚卸の作成、取消、棚卸の確定。作業者は入庫・引当・出荷・カウントができる。

## 起動方法

```bash
# 1. PostgreSQL を用意する（例）
docker run -d --name wms-pg -e POSTGRES_PASSWORD=wms -e POSTGRES_USER=wms -e POSTGRES_DB=wms -p 5433:5432 postgres:16

# 2. バックエンド（API は http://localhost:8080）
DATABASE_URL=postgres://wms:wms@localhost:5433/wms cargo run

# 3. フロントエンド（http://localhost:5173、/api は 8080 へ転送）
cd frontend && pnpm install && pnpm dev
```

デモアカウント：`admin / admin123`（管理者）、`operator / operator123`（作業者）。

### 環境変数

| 名前 | 既定値 | 説明 |
|---|---|---|
| `DATABASE_URL` | `postgres://wms:wms@localhost:5433/wms` | 接続文字列（`psql '...'` の形で貼っても読み取る） |
| `JWT_SECRET` | 開発用の固定値 | 32 バイト以上。本番では必ず変更 |
| `PORT` | `8080` | 待ち受けポート |
| `APP_TIME_ZONE` | `Asia/Tokyo` | 「本日」の判定と日時表示のタイムゾーン |
| `DEMO_USERS_ENABLED` / `DEMO_MASTER_DATA` / `DEMO_DATA_ENABLED` | `true` | デモユーザー・マスタ・業務データを入れる |
| `DEMO_DATA_RESET_ON_STARTUP` | `false` | 起動のたびにデモ状態へ作り直す |
| `STATIC_DIR` | `static` | 画面（フロントエンドのビルド成果物）の置き場。無ければ API のみ |

## テスト

```bash
# テスト用の PostgreSQL を指定する（テストごとに専用 DB が作られ、終わると消える）
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres cargo test
```

CI（GitHub Actions）では `cargo fmt --check` / `cargo clippy -D warnings` / `cargo test` と、フロントエンドの lint・ビルドを実行します。

## 公開デモのデプロイ（Render + Neon）

1. [Neon](https://neon.tech) で **新しい空の** PostgreSQL を作成（リージョン：Singapore）し、接続文字列をコピー
   - Java 版で使っていた DB は流用しないでください（Flyway の管理表が残っており、マイグレーションが衝突します）。
2. [Render](https://render.com) で **New → Blueprint** を選び、このリポジトリを指定（`render.yaml` を読み込む）
3. `DATABASE_URL` に 1. の接続文字列を入力してデプロイ

コマンドラインで行う場合（[neonctl](https://neon.tech/docs/reference/neon-cli) と [Render CLI](https://render.com/docs/cli)、それぞれ `neonctl auth` / `render login` 済みであること）：

```bash
neonctl projects create --name wms-rs --region-id aws-ap-southeast-1 --pg-version 16 --database wms
# 直結（プーラーなし）の接続文字列。sqlx のマイグレーションはセッション単位のロックを使うため
DATABASE_URL=$(neonctl connection-string --project-id <プロジェクト ID> --database-name wms)
render services create --type web_service --name wms-rs-demo \
  --repo https://github.com/Nutarak/wms-rs --branch main --runtime docker \
  --plan free --region singapore --health-check-path /actuator/health \
  --env-var "DATABASE_URL=$DATABASE_URL" --env-var "JWT_SECRET=$(openssl rand -hex 32)" \
  --env-var "DEMO_DATA_RESET_ON_STARTUP=true" --confirm
```

- `DEMO_DATA_RESET_ON_STARTUP=true` により、起動のたびにデモデータを作り直します。
- 無料プランは 15 分間アクセスがないと休止し、次のアクセス時の起動に 1 分ほどかかります。
- 初回は Rust のビルドに数分かかります。

## 入職前トレーニング

`/training`（ログイン不要）に、3D 倉庫を使った入職前トレーニングがあります（日本語 / 中国語の切り替え）。
レッスン：① 入荷→検品→入庫 ② 引当→ピッキング→出荷 ③ 棚卸。

## ディレクトリ構成

```
src/            Rust バックエンド（routes/ に機能別、demo.rs にデモデータ）
tests/          結合テスト（api.rs・demo.rs。共通部品は common/）
migrations/     DB マイグレーション
seed/           デモ用マスタデータ
frontend/       React フロントエンド（Java 版と共通）
Dockerfile      単一イメージ（フロントエンド → Rust → 実行用）
render.yaml     Render の Blueprint
```
