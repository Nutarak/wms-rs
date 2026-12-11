//! ロケーションマスタ（棚番）。

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::page::{PageParams, PageResult};
use crate::validate::{Errors, Valid, Validate, blank_to_none};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub id: i64,
    pub code: String,
    pub zone: String,
    pub description: Option<String>,
    pub active: bool,
    pub version: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize)]
struct CreateRequest {
    code: Option<String>,
    zone: Option<String>,
    description: Option<String>,
}

impl Validate for CreateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("code", &self.code, "棚番は必須です");
        e.max_len("code", &self.code, 30, "棚番は 30 文字以内です");
        e.code_chars("code", &self.code, "棚番は英数字とハイフンのみ使えます");
        e.not_blank("zone", &self.zone, "エリアは必須です");
        e.max_len("zone", &self.zone, 30, "エリアは 30 文字以内です");
        e.max_len(
            "description",
            &self.description,
            200,
            "説明は 200 文字以内です",
        );
        e.finish()
    }
}

#[derive(Deserialize)]
struct UpdateRequest {
    zone: Option<String>,
    description: Option<String>,
    active: Option<bool>,
    version: Option<i32>,
}

impl Validate for UpdateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("zone", &self.zone, "エリアは必須です");
        e.max_len("zone", &self.zone, 30, "エリアは 30 文字以内です");
        e.max_len(
            "description",
            &self.description,
            200,
            "説明は 200 文字以内です",
        );
        e.required("active", &self.active, "有効／無効は必須です");
        e.required("version", &self.version, "バージョンは必須です");
        e.finish()
    }
}

#[derive(Deserialize)]
struct SearchQuery {
    keyword: Option<String>,
    zone: Option<String>,
    active: Option<bool>,
    #[serde(default)]
    page: i64,
    #[serde(default = "d20")]
    size: i64,
}
fn d20() -> i64 {
    20
}

pub async fn get_location(conn: &mut PgConnection, id: i64) -> AppResult<Location> {
    sqlx::query_as::<_, Location>(
        "SELECT id, code, zone, description, active, version, updated_at FROM locations WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(conn)
    .await?
    .ok_or_else(|| AppError::not_found("ロケーションが見つかりません"))
}

async fn search(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PageResult<Location>>> {
    let kw = blank_to_none(q.keyword);
    let zone = blank_to_none(q.zone);
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let content = sqlx::query_as::<_, Location>(
        "SELECT id, code, zone, description, active, version, updated_at FROM locations
         WHERE ($1::text IS NULL OR code ILIKE '%' || $1 || '%' OR description ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR zone = $2)
           AND ($3::boolean IS NULL OR active = $3)
         ORDER BY code LIMIT $4 OFFSET $5",
    )
    .bind(&kw)
    .bind(&zone)
    .bind(q.active)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM locations
         WHERE ($1::text IS NULL OR code ILIKE '%' || $1 || '%' OR description ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR zone = $2)
           AND ($3::boolean IS NULL OR active = $3)",
    )
    .bind(&kw)
    .bind(&zone)
    .bind(q.active)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(PageResult { content, total }))
}

async fn zones(State(st): State<AppState>, _u: AuthUser) -> AppResult<Json<Vec<String>>> {
    let zones = sqlx::query_scalar("SELECT DISTINCT zone FROM locations ORDER BY zone")
        .fetch_all(&st.pool)
        .await?;
    Ok(Json(zones))
}

async fn get_one(
    State(st): State<AppState>,
    _u: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Location>> {
    let mut conn = st.pool.acquire().await?;
    Ok(Json(get_location(&mut conn, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: AuthUser,
    Valid(req): Valid<CreateRequest>,
) -> AppResult<(StatusCode, Json<Location>)> {
    user.require_admin()?;
    let code = req.code.unwrap_or_default();
    let mut tx = st.pool.begin().await?;
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM locations WHERE code = $1)")
            .bind(&code)
            .fetch_one(&mut *tx)
            .await?;
    if exists {
        return Err(AppError::conflict(format!(
            "棚番 {code} は既に登録されています"
        )));
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO locations (code, zone, description) VALUES ($1, $2, NULLIF($3::text, '')) RETURNING id",
    )
    .bind(&code)
    .bind(req.zone)
    .bind(req.description)
    .fetch_one(&mut *tx)
    .await?;
    let loc = get_location(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(loc)))
}

async fn update(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Valid(req): Valid<UpdateRequest>,
) -> AppResult<Json<Location>> {
    user.require_admin()?;
    let mut tx = st.pool.begin().await?;
    let n = sqlx::query(
        "UPDATE locations SET zone = $2, description = NULLIF($3::text, ''), active = $4,
                version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $5",
    )
    .bind(id)
    .bind(req.zone)
    .bind(req.description)
    .bind(req.active)
    .bind(req.version)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        get_location(&mut tx, id).await?;
        return Err(AppError::conflict(
            "他のユーザーが先に更新しました。画面を再読み込みしてください",
        ));
    }
    let loc = get_location(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(loc))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/locations", get(search).post(create))
        .route("/api/locations/zones", get(zones))
        .route("/api/locations/{id}", get(get_one).put(update))
}
