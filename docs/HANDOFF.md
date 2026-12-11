# Claude Code への引き継ぎ

## 前提
- ローカルのコミット d6e45dc まで完了。GitHub の `Nutarak/wms-rs`（空の公開リポジトリ）を作成後に push する。
- 検証済み：`cargo test`（44 件）、clippy `-D warnings`、フロントエンドを実バックエンドにつないだ画面確認。
- 未検証：Docker イメージのビルド、Render へのデプロイ、GitHub Actions、Java 版との出力差分。

## 1. リポジトリへ push（✅ 2026-12-11 完了：GitHub Actions 初回で成功。fmt・clippy・テスト 44 件）
```bash
git remote add origin git@github.com:Nutarak/wms-rs.git
git push -u origin main
gh run watch --repo Nutarak/wms-rs
```

## 2. ローカルで Docker ビルドを確認（✅ 2026-12-11 完了）
- `docker build` 成功。依存クレートのキャッシュ層（約 45 秒）は有効で、ソース変更時は `wms` 本体だけ再コンパイルされる（約 22 秒）。
- 確認済み：`/actuator/health` → `{"status":"UP"}`、`/training`（ログイン不要）、画面からのログイン、`/warehouse-3d`（`/api/warehouse/scene` が 200、再生アニメーション動作）。ブラウザのコンソールエラーなし。
- 注意：Java 版の DB（ホストの 5433 / `wms`）には接続しないこと。マイグレーションの管理方法が違い、Java 版のデータを壊すおそれがある。Linux では `host.docker.internal` も既定では使えない。専用の DB コンテナを立てる：

```bash
docker build -t wms-rs .
docker network create wmsrs-net
docker run -d --name wmsrs-db --network wmsrs-net \
  -e POSTGRES_DB=wms -e POSTGRES_USER=wms -e POSTGRES_PASSWORD=wms postgres:16-alpine
docker run -d --name wmsrs-app --network wmsrs-net -p 8081:8080 \
  -e DATABASE_URL=postgres://wms:wms@wmsrs-db:5432/wms \
  -e JWT_SECRET=<32 バイト以上の文字列> wms-rs
curl localhost:8081/actuator/health   # {"status":"UP"}
# 片付け：docker rm -f wmsrs-app wmsrs-db && docker network rm wmsrs-net
```

## 3. Render + Neon にデプロイ
1. Neon で新しい空の DB を作る（Singapore）。Java 版の DB は流用しない。
2. Render → New → Blueprint → `Nutarak/wms-rs`。
3. `DATABASE_URL` に Neon の接続文字列を入れる。
4. `curl https://<service>.onrender.com/actuator/health` で確認。

## 4. 残りの確認
- CI が落ちたらログを見て修正（特に Dockerfile の依存キャッシュ手順、`cargo fmt --check`）。
- Java 版と同じシナリオで API を叩き、JSON を比較する（`frontend/src/api/*.ts` の型が基準）。
- 本番 URL で /training、/warehouse-3d、入荷→引当→出荷の一連を手で通す。
