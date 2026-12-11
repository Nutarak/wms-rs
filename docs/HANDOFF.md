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

## 2. ローカルで Docker ビルドを確認
```bash
docker build -t wms-rs .
docker run --rm -p 8080:8080 \
  -e DATABASE_URL=postgres://wms:wms@host.docker.internal:5433/wms \
  wms-rs
curl localhost:8080/actuator/health   # {"status":"UP"}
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
