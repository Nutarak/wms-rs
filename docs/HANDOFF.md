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

## 3. Render + Neon にデプロイ（✅ 2026-12-11 完了、コマンドラインで実施）
- Neon：プロジェクト `wms-rs`（aws-ap-southeast-1、PostgreSQL 16、DB 名 `wms`）。Java 版の DB とは別。
  接続文字列はプーラーなし（直結）を使用。`channel_binding=require` は sqlx が無視する（警告のみで動作に影響なし）。
- Render：サービス `wms-rs-demo`（Docker、free、singapore、ヘルスチェック `/actuator/health`、自動デプロイ有効）。
  手順は README の「公開デモのデプロイ」。初回デプロイはビルド込みで約 4 分。
- URL：https://wms-rs-demo.onrender.com

## 4. 残りの確認
- ✅ CI：初回から成功（修正不要だった）。
- ✅ 本番 URL で `/actuator/health`、`/training`、画面からのログイン、`/warehouse-3d`（ブラウザのコンソールエラーなし）。
- ✅ 本番 URL の API で 入荷確定 → 引当 → 出荷確定 を通し、`/api/warehouse/scene?sinceId=` に INBOUND / OUTBOUND が返ることを確認。
- ✅ Java 版と同じシナリオ（106 件）で API の JSON を比較。エラー応答の形をそろえて 95 件一致。残り 11 件は Java 版の方が不十分なもの。詳細は docs/API_COMPARISON.md。
