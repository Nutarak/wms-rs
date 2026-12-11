//! API エラー。RFC 9457（Problem Details）の形で返す。Java 版の GlobalExceptionHandler と同じ文言・ステータス。

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::json;

#[derive(Debug)]
pub enum AppError {
    /// 認証エラー（401）
    Unauthorized(String),
    /// 権限エラー（403）
    Forbidden,
    /// 対象データが存在しない（404）
    NotFound(String),
    /// 業務ルール上受け付けられない入力（400）
    BadRequest(String),
    /// 重複や同時更新など、現在のデータと矛盾する操作（409）
    Conflict(String),
    /// 入力チェックエラー。項目ごとのメッセージ（400）
    Validation(Vec<(String, String)>),
    /// UNIQUE 制約違反（409）
    Duplicate,
    /// その他の DB 制約違反（409）。マイナス在庫・在庫を超える引当など
    Integrity,
    /// 想定外のエラー（500）
    Internal(String),
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn not_found(msg: &str) -> Self {
        Self::NotFound(msg.to_string())
    }
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self::BadRequest(msg.into())
    }
    pub fn conflict(msg: impl Into<String>) -> Self {
        Self::Conflict(msg.into())
    }
}

impl From<sqlx::Error> for AppError {
    fn from(e: sqlx::Error) -> Self {
        if let Some(db) = e.as_database_error()
            && let Some(code) = db.code()
        {
            // 23505 = unique_violation。それ以外の 23xxx は整合性制約違反（CHECK・外部キーなど）
            if code == "23505" {
                return Self::Duplicate;
            }
            if code.starts_with("23") {
                return Self::Integrity;
            }
        }
        tracing::error!("DB エラー: {e}");
        Self::Internal("サーバーでエラーが発生しました".into())
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, title, detail, errors) = match self {
            Self::Unauthorized(d) => (StatusCode::UNAUTHORIZED, "認証エラー", d, None),
            Self::Forbidden => (
                StatusCode::FORBIDDEN,
                "権限エラー",
                "この操作を行う権限がありません".to_string(),
                None,
            ),
            Self::NotFound(d) => (StatusCode::NOT_FOUND, "データなし", d, None),
            Self::BadRequest(d) => (StatusCode::BAD_REQUEST, "入力エラー", d, None),
            Self::Conflict(d) => (StatusCode::CONFLICT, "更新できません", d, None),
            Self::Validation(list) => {
                let mut map = serde_json::Map::new();
                for (k, v) in list {
                    // 同じ項目に複数のエラーがあるときは最初のものだけ
                    map.entry(k).or_insert(json!(v));
                }
                (
                    StatusCode::BAD_REQUEST,
                    "入力エラー",
                    "入力内容を確認してください".to_string(),
                    Some(map),
                )
            }
            Self::Duplicate => (
                StatusCode::CONFLICT,
                "登録できません",
                "同じコードが既に登録されています".to_string(),
                None,
            ),
            Self::Integrity => (
                StatusCode::CONFLICT,
                "更新できません",
                "データの整合性が取れないため処理できませんでした。画面を再読み込みしてやり直してください".to_string(),
                None,
            ),
            Self::Internal(d) => (StatusCode::INTERNAL_SERVER_ERROR, "サーバーエラー", d, None),
        };
        // type は既定値（about:blank）なので Java 版（Spring の ProblemDetail）と同じく省略する。
        // instance（リクエストのパス）は problem_details ミドルウェアが付ける
        let mut body = json!({
            "title": title,
            "status": status.as_u16(),
            "detail": detail,
        });
        if let Some(errors) = errors {
            body["errors"] = errors.into();
        }
        let mut res = (status, Json(body)).into_response();
        res.headers_mut().insert(
            axum::http::header::CONTENT_TYPE,
            "application/problem+json".parse().unwrap(),
        );
        res
    }
}

/// API のエラー応答を Java 版（Spring の ProblemDetail）と同じ形にそろえるミドルウェア。
///
/// - Problem Details に `instance`（リクエストのパス）を付ける
/// - axum の抽出器（`Path` / `Query`）が返す英語の text/plain のエラー（例：`/api/items/abc`、
///   列挙型にない値、存在しない日付）を、日本語の Problem Details（400）に置き換える
pub async fn problem_details(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let path = req.uri().path().to_string();
    let res = next.run(req).await;
    if !path.starts_with("/api/") {
        return res;
    }
    let status = res.status();
    let content_type = res
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();

    if content_type.starts_with("application/problem+json") {
        let (parts, body) = res.into_parts();
        let Ok(bytes) = axum::body::to_bytes(body, 64 * 1024).await else {
            return (parts, axum::body::Body::empty()).into_response();
        };
        let mut value: serde_json::Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) => return (parts, bytes).into_response(),
        };
        if let Some(obj) = value.as_object_mut() {
            obj.insert("instance".into(), json!(path));
        }
        let mut parts = parts;
        parts.headers.remove(axum::http::header::CONTENT_LENGTH);
        return (parts, value.to_string()).into_response();
    }

    // 抽出器の失敗は text/plain で返ってくる。入力の誤りなので 400 の Problem Details にする
    if status.is_client_error() && content_type.starts_with("text/plain") {
        let (title, detail) = match status {
            StatusCode::NOT_FOUND => ("データなし", "API が見つかりません"),
            StatusCode::METHOD_NOT_ALLOWED => ("入力エラー", "この URL では、その操作はできません"),
            _ => ("入力エラー", "リクエストの形式が正しくありません"),
        };
        let status = match status {
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED => status,
            _ => StatusCode::BAD_REQUEST,
        };
        let body = json!({ "title": title, "status": status.as_u16(), "detail": detail, "instance": path });
        let mut res = (status, Json(body)).into_response();
        res.headers_mut().insert(
            axum::http::header::CONTENT_TYPE,
            "application/problem+json".parse().unwrap(),
        );
        return res;
    }
    res
}

impl std::fmt::Display for AppError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unauthorized(m)
            | Self::NotFound(m)
            | Self::BadRequest(m)
            | Self::Conflict(m)
            | Self::Internal(m) => write!(f, "{m}"),
            Self::Forbidden => write!(f, "この操作を行う権限がありません"),
            Self::Validation(list) => write!(f, "入力エラー: {list:?}"),
            Self::Duplicate => write!(f, "同じコードが既に登録されています"),
            Self::Integrity => write!(f, "データの整合性が取れないため処理できませんでした"),
        }
    }
}

impl std::error::Error for AppError {}
