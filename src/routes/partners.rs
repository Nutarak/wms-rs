//! 取引先マスタ（仕入先・出荷先）。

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
pub struct Partner {
    pub id: i64,
    pub code: String,
    pub name: String,
    pub partner_type: String,
    pub phone: Option<String>,
    pub address: Option<String>,
    pub active: bool,
    pub version: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
enum PartnerType {
    Supplier,
    Customer,
}

impl PartnerType {
    fn as_str(self) -> &'static str {
        match self {
            Self::Supplier => "SUPPLIER",
            Self::Customer => "CUSTOMER",
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateRequest {
    code: Option<String>,
    name: Option<String>,
    partner_type: Option<PartnerType>,
    phone: Option<String>,
    address: Option<String>,
}

impl Validate for CreateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("code", &self.code, "取引先コードは必須です");
        e.max_len("code", &self.code, 30, "取引先コードは 30 文字以内です");
        e.code_chars(
            "code",
            &self.code,
            "取引先コードは英数字とハイフンのみ使えます",
        );
        e.not_blank("name", &self.name, "取引先名は必須です");
        e.max_len("name", &self.name, 200, "取引先名は 200 文字以内です");
        e.required("partnerType", &self.partner_type, "区分は必須です");
        e.max_len("phone", &self.phone, 30, "電話番号は 30 文字以内です");
        e.phone("phone", &self.phone);
        e.max_len("address", &self.address, 300, "住所は 300 文字以内です");
        e.finish()
    }
}

#[derive(Deserialize)]
struct UpdateRequest {
    name: Option<String>,
    phone: Option<String>,
    address: Option<String>,
    active: Option<bool>,
    version: Option<i32>,
}

impl Validate for UpdateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("name", &self.name, "取引先名は必須です");
        e.max_len("name", &self.name, 200, "取引先名は 200 文字以内です");
        e.max_len("phone", &self.phone, 30, "電話番号は 30 文字以内です");
        e.phone("phone", &self.phone);
        e.max_len("address", &self.address, 300, "住所は 300 文字以内です");
        e.required("active", &self.active, "有効／無効は必須です");
        e.required("version", &self.version, "バージョンは必須です");
        e.finish()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchQuery {
    keyword: Option<String>,
    partner_type: Option<PartnerType>,
    active: Option<bool>,
    #[serde(default)]
    page: i64,
    #[serde(default = "d20")]
    size: i64,
}
fn d20() -> i64 {
    20
}

const SELECT: &str = "SELECT id, code, name, partner_type, phone, address, active, version, updated_at FROM partners";

pub async fn get_partner(conn: &mut PgConnection, id: i64) -> AppResult<Partner> {
    sqlx::query_as::<_, Partner>(fmt_sql!("{SELECT} WHERE id = $1"))
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| AppError::not_found("取引先が見つかりません"))
}

async fn search(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PageResult<Partner>>> {
    let kw = blank_to_none(q.keyword);
    let ty = q.partner_type.map(PartnerType::as_str);
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let filter =
        "WHERE ($1::text IS NULL OR code ILIKE '%' || $1 || '%' OR name ILIKE '%' || $1 || '%')
                  AND ($2::text IS NULL OR partner_type = $2)
                  AND ($3::boolean IS NULL OR active = $3)";
    let content = sqlx::query_as::<_, Partner>(fmt_sql!(
        "{SELECT} {filter} ORDER BY code LIMIT $4 OFFSET $5"
    ))
    .bind(&kw)
    .bind(ty)
    .bind(q.active)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(fmt_sql!("SELECT COUNT(*) FROM partners {filter}"))
        .bind(&kw)
        .bind(ty)
        .bind(q.active)
        .fetch_one(&st.pool)
        .await?;
    Ok(Json(PageResult { content, total }))
}

async fn get_one(
    State(st): State<AppState>,
    _u: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Partner>> {
    let mut conn = st.pool.acquire().await?;
    Ok(Json(get_partner(&mut conn, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: AuthUser,
    Valid(req): Valid<CreateRequest>,
) -> AppResult<(StatusCode, Json<Partner>)> {
    user.require_admin()?;
    let code = req.code.unwrap_or_default();
    let mut tx = st.pool.begin().await?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM partners WHERE code = $1)")
        .bind(&code)
        .fetch_one(&mut *tx)
        .await?;
    if exists {
        return Err(AppError::conflict(format!(
            "取引先コード {code} は既に登録されています"
        )));
    }
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO partners (code, name, partner_type, phone, address)
         VALUES ($1, $2, $3, NULLIF($4::text, ''), NULLIF($5::text, '')) RETURNING id",
    )
    .bind(&code)
    .bind(req.name)
    .bind(req.partner_type.map(PartnerType::as_str))
    .bind(req.phone)
    .bind(req.address)
    .fetch_one(&mut *tx)
    .await?;
    let p = get_partner(&mut tx, id).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(p)))
}

async fn update(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Valid(req): Valid<UpdateRequest>,
) -> AppResult<Json<Partner>> {
    user.require_admin()?;
    let mut tx = st.pool.begin().await?;
    let n = sqlx::query(
        "UPDATE partners SET name = $2, phone = NULLIF($3::text, ''), address = NULLIF($4::text, ''),
                active = $5, version = version + 1, updated_at = now()
         WHERE id = $1 AND version = $6",
    )
    .bind(id)
    .bind(req.name)
    .bind(req.phone)
    .bind(req.address)
    .bind(req.active)
    .bind(req.version)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        get_partner(&mut tx, id).await?;
        return Err(AppError::conflict(
            "他のユーザーが先に更新しました。画面を再読み込みしてください",
        ));
    }
    let p = get_partner(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(p))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/partners", get(search).post(create))
        .route("/api/partners/{id}", get(get_one).put(update))
}
