# 公開デモ用の単一イメージ（Render などで 1 サービスとして動かす）
# フロントエンドをビルドし、Rust 製の 1 つのバイナリから画面と API を配信する。

# ---- frontend ----
FROM node:24-alpine AS frontend
WORKDIR /app
RUN npm install -g pnpm@10
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ .
RUN pnpm build

# ---- backend ----
FROM rust:1-bookworm AS backend
WORKDIR /app
# 依存クレートだけ先にビルドしてキャッシュを効かせる
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && echo '' > src/lib.rs \
    && mkdir migrations && cargo build --release 2>/dev/null || true
COPY migrations ./migrations
COPY seed ./seed
COPY src ./src
RUN touch src/main.rs src/lib.rs && cargo build --release

# ---- run ----
FROM debian:bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 1001 app
COPY --from=backend /app/target/release/wms /app/wms
COPY --from=frontend /app/dist /app/static
USER app
ENV STATIC_DIR=/app/static
EXPOSE 8080
CMD ["/app/wms"]
