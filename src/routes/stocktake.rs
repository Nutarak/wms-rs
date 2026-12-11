//! 棚卸。開始（帳簿数を記録・対象エリアの入出庫を停止）→ 実数入力（途中保存可）→ 確定（在庫を実数に調整）。

use super::inventory::{self, Adjustment};
use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::page::{PageParams, PageResult};
use crate::validate::{Errors, Valid, Validate};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: i64,
    pub stocktake_no: String,
    pub zone: Option<String>,
    pub status: String,
    pub line_count: i64,
    pub counted_count: i64,
    pub diff_count: i64,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub id: i64,
    pub stocktake_no: String,
    pub zone: Option<String>,
    pub status: String,
    pub note: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub completed_by: Option<String>,
    pub completed_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub id: i64,
    pub item_id: i64,
    pub item_code: String,
    pub item_name: String,
    pub unit: String,
    pub location_id: i64,
    pub location_code: String,
    pub zone: String,
    pub book_qty: i32,
    pub counted_qty: Option<i32>,
    pub counted_by: Option<String>,
    pub counted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
pub struct Detail {
    #[serde(flatten)]
    pub header: Header,
    pub lines: Vec<Line>,
}

#[derive(Deserialize)]
pub struct CreateRequest {
    pub zone: Option<String>,
    pub note: Option<String>,
}

impl Validate for CreateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.max_len("zone", &self.zone, 30, "エリアは 30 文字以内です");
        e.max_len("note", &self.note, 500, "備考は 500 文字以内です");
        e.finish()
    }
}

#[derive(Deserialize)]
pub struct CountsRequest {
    pub lines: Option<Vec<Count>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Count {
    pub line_id: Option<i64>,
    pub counted_qty: Option<i32>,
}

impl Validate for CountsRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        match &self.lines {
            Some(lines) if !lines.is_empty() => {
                if lines.len() > 1000 {
                    e.add("lines", "明細は 1000 行までです");
                }
                for (i, l) in lines.iter().enumerate() {
                    e.required(&format!("lines[{i}].lineId"), &l.line_id, "明細は必須です");
                    e.min(
                        &format!("lines[{i}].countedQty"),
                        l.counted_qty,
                        0,
                        "実数は 0 以上です",
                    );
                }
            }
            _ => e.add("lines", "明細を入力してください"),
        }
        e.finish()
    }
}

#[derive(Deserialize)]
struct SearchQuery {
    status: Option<Status>,
    #[serde(default)]
    page: i64,
    #[serde(default = "d20")]
    size: i64,
}
fn d20() -> i64 {
    20
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "UPPERCASE")]
enum Status {
    #[serde(rename = "IN_PROGRESS")]
    InProgress,
    Completed,
    Cancelled,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Self::InProgress => "IN_PROGRESS",
            Self::Completed => "COMPLETED",
            Self::Cancelled => "CANCELLED",
        }
    }
}

async fn search(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PageResult<Summary>>> {
    let status = q.status.map(Status::as_str);
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let content = sqlx::query_as::<_, Summary>(
        "SELECT s.id, s.stocktake_no, s.zone, s.status,
                (SELECT COUNT(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id) AS line_count,
                (SELECT COUNT(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id AND l.counted_qty IS NOT NULL) AS counted_count,
                (SELECT COUNT(*) FROM stocktake_lines l WHERE l.stocktake_id = s.id AND l.counted_qty <> l.book_qty) AS diff_count,
                s.created_by, s.created_at, s.completed_at
         FROM stocktakes s
         WHERE ($1::text IS NULL OR s.status = $1)
         ORDER BY s.id DESC
         LIMIT $2 OFFSET $3",
    )
    .bind(status)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM stocktakes s WHERE ($1::text IS NULL OR s.status = $1)",
    )
    .bind(status)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(PageResult { content, total }))
}

pub async fn get_detail(conn: &mut PgConnection, id: i64) -> AppResult<Detail> {
    let header = sqlx::query_as::<_, Header>(
        "SELECT id, stocktake_no, zone, status, note, created_by, created_at, completed_by, completed_at
         FROM stocktakes WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::not_found("棚卸が見つかりません"))?;
    // 棚番順（数える人が歩く順番）
    let lines = sqlx::query_as::<_, Line>(
        "SELECT l.id, i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit,
                loc.id AS location_id, loc.code AS location_code, loc.zone,
                l.book_qty, l.counted_qty, l.counted_by, l.counted_at
         FROM stocktake_lines l
         JOIN items i ON i.id = l.item_id
         JOIN locations loc ON loc.id = l.location_id
         WHERE l.stocktake_id = $1
         ORDER BY loc.code, i.code",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Detail { header, lines })
}

/// 棚卸の開始。対象エリアの在庫を帳簿数として記録する。
pub async fn create_stocktake(
    conn: &mut PgConnection,
    req: &CreateRequest,
    username: &str,
) -> AppResult<Detail> {
    let zone = req
        .zone
        .as_deref()
        .map(str::trim)
        .filter(|z| !z.is_empty())
        .map(str::to_string);
    // 同時に 2 つの棚卸を開始して、エリアの重複チェックをすり抜けないようにする
    sqlx::query("LOCK TABLE stocktakes IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *conn)
        .await?;
    if let Some(z) = &zone {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM locations WHERE zone = $1)")
                .bind(z)
                .fetch_one(&mut *conn)
                .await?;
        if !exists {
            return Err(AppError::bad_request(format!("エリア {z} はありません")));
        }
    }
    let overlapping: Vec<String> = sqlx::query_scalar(
        "SELECT stocktake_no FROM stocktakes
         WHERE status = 'IN_PROGRESS' AND ($1::text IS NULL OR zone IS NULL OR zone = $1)
         ORDER BY id",
    )
    .bind(&zone)
    .fetch_all(&mut *conn)
    .await?;
    if !overlapping.is_empty() {
        return Err(AppError::conflict(format!(
            "対象エリアで棚卸中のものがあります：{}",
            overlapping.join("、")
        )));
    }
    let no: String = sqlx::query_scalar(
        "SELECT 'ST-' || to_char(current_date, 'YYYYMMDD') || '-' || lpad(nextval('stocktake_no_seq')::text, 5, '0')",
    )
    .fetch_one(&mut *conn)
    .await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO stocktakes (stocktake_no, zone, note, created_by)
         VALUES ($1, $2, NULLIF($3::text, ''), $4) RETURNING id",
    )
    .bind(&no)
    .bind(&zone)
    .bind(&req.note)
    .bind(username)
    .fetch_one(&mut *conn)
    .await?;
    let inserted = sqlx::query(
        "INSERT INTO stocktake_lines (stocktake_id, item_id, location_id, book_qty)
         SELECT $1, inv.item_id, inv.location_id, inv.quantity
         FROM inventory inv
         JOIN locations l ON l.id = inv.location_id
         WHERE inv.quantity > 0 AND ($2::text IS NULL OR l.zone = $2)",
    )
    .bind(id)
    .bind(&zone)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if inserted == 0 {
        return Err(AppError::bad_request("対象エリアに在庫がありません"));
    }
    get_detail(conn, id).await
}

async fn require_in_progress(conn: &mut PgConnection, id: i64) -> AppResult<()> {
    let status: String =
        sqlx::query_scalar("SELECT status FROM stocktakes WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(conn)
            .await?
            .ok_or_else(|| AppError::not_found("棚卸が見つかりません"))?;
    if status != "IN_PROGRESS" {
        return Err(AppError::conflict(
            "この棚卸は既に確定または取消されています",
        ));
    }
    Ok(())
}

pub async fn save_counts(
    conn: &mut PgConnection,
    id: i64,
    req: &CountsRequest,
    username: &str,
) -> AppResult<Detail> {
    require_in_progress(conn, id).await?;
    for c in req.lines.as_deref().unwrap_or_default() {
        let line_id = c.line_id.unwrap_or_default();
        let n = sqlx::query(
            "UPDATE stocktake_lines SET
               counted_qty = $3,
               counted_by  = CASE WHEN $3::int IS NULL THEN NULL ELSE $4 END,
               counted_at  = CASE WHEN $3::int IS NULL THEN NULL ELSE now() END
             WHERE id = $1 AND stocktake_id = $2",
        )
        .bind(line_id)
        .bind(id)
        .bind(c.counted_qty)
        .bind(username)
        .execute(&mut *conn)
        .await?
        .rows_affected();
        if n == 0 {
            return Err(AppError::bad_request(format!(
                "この棚卸の明細ではありません（明細 ID：{line_id}）"
            )));
        }
    }
    get_detail(conn, id).await
}

async fn update_status(
    conn: &mut PgConnection,
    id: i64,
    status: &str,
    username: &str,
) -> AppResult<()> {
    if status == "COMPLETED" {
        sqlx::query("UPDATE stocktakes SET status = $2, completed_by = $3, completed_at = now(), updated_at = now() WHERE id = $1")
            .bind(id)
            .bind(status)
            .bind(username)
            .execute(conn)
            .await?;
    } else {
        sqlx::query("UPDATE stocktakes SET status = $2, updated_at = now() WHERE id = $1")
            .bind(id)
            .bind(status)
            .execute(conn)
            .await?;
    }
    Ok(())
}

pub async fn complete_stocktake(
    conn: &mut PgConnection,
    id: i64,
    username: &str,
) -> AppResult<Detail> {
    require_in_progress(conn, id).await?;
    let detail = get_detail(conn, id).await?;
    let not_counted = detail
        .lines
        .iter()
        .filter(|l| l.counted_qty.is_none())
        .count();
    if not_counted > 0 {
        return Err(AppError::bad_request(format!(
            "実数が未入力の明細が {not_counted} 件あります"
        )));
    }
    let adjustments: Vec<Adjustment> = detail
        .lines
        .iter()
        .map(|l| Adjustment {
            item_id: l.item_id,
            location_id: l.location_id,
            item_code: l.item_code.clone(),
            location_code: l.location_code.clone(),
            counted_qty: l.counted_qty.unwrap_or_default(),
        })
        .collect();
    inventory::adjust(conn, &adjustments, &detail.header.stocktake_no, username).await?;
    update_status(conn, id, "COMPLETED", username).await?;
    get_detail(conn, id).await
}

pub async fn cancel_stocktake(
    conn: &mut PgConnection,
    id: i64,
    username: &str,
) -> AppResult<Detail> {
    require_in_progress(conn, id).await?;
    update_status(conn, id, "CANCELLED", username).await?;
    get_detail(conn, id).await
}

async fn get_one(
    State(st): State<AppState>,
    _u: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Detail>> {
    let mut conn = st.pool.acquire().await?;
    Ok(Json(get_detail(&mut conn, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: AuthUser,
    Valid(req): Valid<CreateRequest>,
) -> AppResult<(StatusCode, Json<Detail>)> {
    user.require_admin()?;
    let mut tx = st.pool.begin().await?;
    let d = create_stocktake(&mut tx, &req, &user.username).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(d)))
}

async fn counts(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Valid(req): Valid<CountsRequest>,
) -> AppResult<Json<Detail>> {
    let mut tx = st.pool.begin().await?;
    let d = save_counts(&mut tx, id, &req, &user.username).await?;
    tx.commit().await?;
    Ok(Json(d))
}

async fn complete(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Detail>> {
    user.require_admin()?;
    let mut tx = st.pool.begin().await?;
    let d = complete_stocktake(&mut tx, id, &user.username).await?;
    tx.commit().await?;
    Ok(Json(d))
}

async fn cancel(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Detail>> {
    user.require_admin()?;
    let mut tx = st.pool.begin().await?;
    let d = cancel_stocktake(&mut tx, id, &user.username).await?;
    tx.commit().await?;
    Ok(Json(d))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/stocktakes", get(search).post(create))
        .route("/api/stocktakes/{id}", get(get_one))
        .route("/api/stocktakes/{id}/counts", put(counts))
        .route("/api/stocktakes/{id}/complete", post(complete))
        .route("/api/stocktakes/{id}/cancel", post(cancel))
}
