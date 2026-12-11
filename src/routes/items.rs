//! 商品マスタ。参照は全員、登録・更新は管理者だけ。更新は楽観的ロック（version）。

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
pub struct Item {
    pub id: i64,
    pub code: String,
    pub name: String,
    pub jan_code: Option<String>,
    pub unit: String,
    pub safety_stock: i32,
    pub active: bool,
    pub version: i32,
    pub updated_at: DateTime<Utc>,
}

const COLUMNS: &str = "id, code, name, jan_code, unit, safety_stock, active, version, updated_at";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateRequest {
    code: Option<String>,
    name: Option<String>,
    jan_code: Option<String>,
    unit: Option<String>,
    safety_stock: Option<i32>,
}

impl Validate for CreateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("code", &self.code, "商品コードは必須です");
        e.max_len("code", &self.code, 30, "商品コードは 30 文字以内です");
        e.code_chars(
            "code",
            &self.code,
            "商品コードは英数字とハイフンのみ使えます",
        );
        e.not_blank("name", &self.name, "商品名は必須です");
        e.max_len("name", &self.name, 200, "商品名は 200 文字以内です");
        e.jan("janCode", &self.jan_code);
        e.not_blank("unit", &self.unit, "単位は必須です");
        e.max_len("unit", &self.unit, 20, "単位は 20 文字以内です");
        e.required("safetyStock", &self.safety_stock, "安全在庫数は必須です");
        e.min(
            "safetyStock",
            self.safety_stock,
            0,
            "安全在庫数は 0 以上です",
        );
        e.finish()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateRequest {
    name: Option<String>,
    jan_code: Option<String>,
    unit: Option<String>,
    safety_stock: Option<i32>,
    active: Option<bool>,
    version: Option<i32>,
}

impl Validate for UpdateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("name", &self.name, "商品名は必須です");
        e.max_len("name", &self.name, 200, "商品名は 200 文字以内です");
        e.jan("janCode", &self.jan_code);
        e.not_blank("unit", &self.unit, "単位は必須です");
        e.max_len("unit", &self.unit, 20, "単位は 20 文字以内です");
        e.required("safetyStock", &self.safety_stock, "安全在庫数は必須です");
        e.min(
            "safetyStock",
            self.safety_stock,
            0,
            "安全在庫数は 0 以上です",
        );
        e.required("active", &self.active, "有効／無効は必須です");
        e.required("version", &self.version, "バージョンは必須です");
        e.finish()
    }
}

#[derive(Deserialize)]
struct SearchQuery {
    keyword: Option<String>,
    active: Option<bool>,
    #[serde(default)]
    page: i64,
    #[serde(default = "d20")]
    size: i64,
}
fn d20() -> i64 {
    20
}

pub async fn get_item(conn: &mut PgConnection, id: i64) -> AppResult<Item> {
    sqlx::query_as::<_, Item>(fmt_sql!("SELECT {COLUMNS} FROM items WHERE id = $1"))
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| AppError::not_found("商品が見つかりません"))
}

async fn search(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PageResult<Item>>> {
    let kw = blank_to_none(q.keyword);
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let filter = "WHERE ($1::text IS NULL OR code ILIKE '%' || $1 || '%' OR name ILIKE '%' || $1 || '%' OR jan_code = $1)
                  AND ($2::boolean IS NULL OR active = $2)";
    let content = sqlx::query_as::<_, Item>(fmt_sql!(
        "SELECT {COLUMNS} FROM items {filter} ORDER BY code LIMIT $3 OFFSET $4"
    ))
    .bind(&kw)
    .bind(q.active)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(fmt_sql!("SELECT COUNT(*) FROM items {filter}"))
        .bind(&kw)
        .bind(q.active)
        .fetch_one(&st.pool)
        .await?;
    Ok(Json(PageResult { content, total }))
}

async fn get_one(
    State(st): State<AppState>,
    _u: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Item>> {
    let mut conn = st.pool.acquire().await?;
    Ok(Json(get_item(&mut conn, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: AuthUser,
    Valid(req): Valid<CreateRequest>,
) -> AppResult<(StatusCode, Json<Item>)> {
    user.require_admin()?;
    let code = req.code.unwrap_or_default();
    let mut tx = st.pool.begin().await?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM items WHERE code = $1)")
        .bind(&code)
        .fetch_one(&mut *tx)
        .await?;
    if exists {
        return Err(AppError::conflict(format!(
            "商品コード {code} は既に登録されています"
        )));
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO items (code, name, jan_code, unit, safety_stock)
         VALUES ($1, $2, NULLIF($3::text, ''), $4, $5) RETURNING id",
    )
    .bind(&code)
    .bind(req.name)
    .bind(req.jan_code)
    .bind(req.unit)
    .bind(req.safety_stock)
    .fetch_one(&mut *tx)
    .await?;
    let item = get_item(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(item)))
}

/// 楽観的ロック：画面で読み込んだ時の version と一致する場合だけ更新する
async fn update(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Valid(req): Valid<UpdateRequest>,
) -> AppResult<Json<Item>> {
    user.require_admin()?;
    let mut tx = st.pool.begin().await?;
    let n = sqlx::query(
        "UPDATE items SET name = $2, jan_code = NULLIF($3::text, ''), unit = $4, safety_stock = $5,
                active = $6, version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $7",
    )
    .bind(id)
    .bind(req.name)
    .bind(req.jan_code)
    .bind(req.unit)
    .bind(req.safety_stock)
    .bind(req.active)
    .bind(req.version)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        get_item(&mut tx, id).await?; // 存在しなければ 404
        return Err(AppError::conflict(
            "他のユーザーが先に更新しました。画面を再読み込みしてください",
        ));
    }
    let item = get_item(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(item))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/items", get(search).post(create))
        .route("/api/items/{id}", get(get_one).put(update))
}
