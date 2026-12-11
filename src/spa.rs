//! フロントエンド（React のビルド成果物）を同じアプリから配信する（公開デモ用の単一イメージ）。
//!
//! React Router の画面 URL（/inbound/12 など）はファイルとして存在しないので、index.html を返して
//! ブラウザ側のルーティングに任せる。ただし /api/ と /actuator/ 配下、および拡張子のあるパス
//! （/assets/app.js など。ファイルが無いのに HTML を返すとブラウザが混乱する）は 404 のままにする。
//! static/ が空のとき（ローカル開発・docker compose）は何も配信しない。

use crate::AppState;
use crate::error::AppError;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get};
use axum::{Json, Router};
use serde_json::json;
use tower::ServiceExt;
use tower_http::services::ServeDir;

pub fn routes(_static_dir: &str) -> Router<AppState> {
    Router::new()
        .route("/actuator/health", get(health))
        .route("/healthz", get(health))
        .route("/api/{*rest}", any(api_not_found))
        .fallback(serve_static)
}

async fn health() -> impl IntoResponse {
    Json(json!({ "status": "UP" }))
}

async fn api_not_found() -> impl IntoResponse {
    AppError::not_found("API が見つかりません")
}

async fn serve_static(State(st): State<AppState>, req: Request) -> Response {
    let dir = st.config.static_dir.clone();
    let path = req.uri().path().to_string();
    let res = ServeDir::new(&dir)
        .oneshot(req)
        .await
        .map(IntoResponse::into_response)
        .unwrap_or_else(|e| match e {});
    if res.status() != StatusCode::NOT_FOUND {
        return res;
    }
    let is_page =
        !path.starts_with("/api/") && !path.starts_with("/actuator/") && !path.contains('.');
    if is_page && let Ok(html) = tokio::fs::read(format!("{dir}/index.html")).await {
        return ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response();
    }
    StatusCode::NOT_FOUND.into_response()
}
