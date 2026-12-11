//! 出荷指示 → 引当 → 出荷確定。登録と取消は管理者、引当と出荷確定は作業者もできる。

use super::inventory::{self, AllocationRequest, AllocationResult};
use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::page::{PageParams, PageResult};
use crate::validate::{Errors, Valid, Validate, blank_to_none};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use std::collections::HashSet;

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: i64,
    pub order_no: String,
    pub scheduled_date: NaiveDate,
    pub status: String,
    pub customer_code: String,
    pub customer_name: String,
    pub line_count: i64,
    pub total_ordered_qty: i64,
    pub shipped_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub id: i64,
    pub order_no: String,
    pub scheduled_date: NaiveDate,
    pub status: String,
    pub customer_id: i64,
    pub customer_code: String,
    pub customer_name: String,
    pub note: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub allocated_by: Option<String>,
    pub allocated_at: Option<DateTime<Utc>>,
    pub shipped_by: Option<String>,
    pub shipped_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    pub id: i64,
    pub line_no: i32,
    pub item_id: i64,
    pub item_code: String,
    pub item_name: String,
    pub unit: String,
    pub ordered_qty: i32,
}

/// ピッキング指示（どの明細の商品を、どの棚から何個取るか）
#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    pub line_id: i64,
    pub item_id: i64,
    pub item_code: String,
    pub item_name: String,
    pub unit: String,
    pub location_id: i64,
    pub location_code: String,
    pub zone: String,
    pub qty: i32,
}

#[derive(Debug, Serialize)]
pub struct Detail {
    #[serde(flatten)]
    pub header: Header,
    pub lines: Vec<Line>,
    pub picks: Vec<Pick>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRequest {
    pub customer_id: Option<i64>,
    pub scheduled_date: Option<NaiveDate>,
    pub note: Option<String>,
    pub lines: Option<Vec<LineRequest>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineRequest {
    pub item_id: Option<i64>,
    pub ordered_qty: Option<i32>,
}

impl Validate for CreateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.required("customerId", &self.customer_id, "出荷先は必須です");
        e.required(
            "scheduledDate",
            &self.scheduled_date,
            "出荷予定日は必須です",
        );
        e.max_len("note", &self.note, 500, "備考は 500 文字以内です");
        match &self.lines {
            Some(lines) if !lines.is_empty() => {
                if lines.len() > 100 {
                    e.add("lines", "明細は 100 行までです");
                }
                for (i, l) in lines.iter().enumerate() {
                    e.required(&format!("lines[{i}].itemId"), &l.item_id, "商品は必須です");
                    e.required(
                        &format!("lines[{i}].orderedQty"),
                        &l.ordered_qty,
                        "数量は必須です",
                    );
                    e.min(
                        &format!("lines[{i}].orderedQty"),
                        l.ordered_qty,
                        1,
                        "数量は 1 以上です",
                    );
                }
            }
            _ => e.add("lines", "明細を 1 行以上入力してください"),
        }
        e.finish()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SearchQuery {
    keyword: Option<String>,
    status: Option<Status>,
    date_from: Option<NaiveDate>,
    date_to: Option<NaiveDate>,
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
    Ordered,
    Allocated,
    Shipped,
    Cancelled,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Self::Ordered => "ORDERED",
            Self::Allocated => "ALLOCATED",
            Self::Shipped => "SHIPPED",
            Self::Cancelled => "CANCELLED",
        }
    }
}

const SEARCH_FILTER: &str =
    "WHERE ($1::text IS NULL OR o.order_no ILIKE '%' || $1 || '%' OR p.name ILIKE '%' || $1 || '%')
       AND ($2::text IS NULL OR o.status = $2)
       AND ($3::date IS NULL OR o.scheduled_date >= $3)
       AND ($4::date IS NULL OR o.scheduled_date <= $4)";

async fn search(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PageResult<Summary>>> {
    let kw = blank_to_none(q.keyword);
    let status = q.status.map(Status::as_str);
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let content = sqlx::query_as::<_, Summary>(fmt_sql!(
        "SELECT o.id, o.order_no, o.scheduled_date, o.status,
                p.code AS customer_code, p.name AS customer_name,
                (SELECT COUNT(*) FROM outbound_order_lines l WHERE l.outbound_order_id = o.id) AS line_count,
                (SELECT COALESCE(SUM(ordered_qty), 0)::bigint FROM outbound_order_lines l WHERE l.outbound_order_id = o.id) AS total_ordered_qty,
                o.shipped_at
         FROM outbound_orders o
         JOIN partners p ON p.id = o.customer_id
         {SEARCH_FILTER}
         ORDER BY o.scheduled_date DESC, o.id DESC
         LIMIT $5 OFFSET $6"
    ))
    .bind(&kw)
    .bind(status)
    .bind(q.date_from)
    .bind(q.date_to)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(fmt_sql!(
        "SELECT COUNT(*) FROM outbound_orders o JOIN partners p ON p.id = o.customer_id {SEARCH_FILTER}"
    ))
    .bind(&kw)
    .bind(status)
    .bind(q.date_from)
    .bind(q.date_to)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(PageResult { content, total }))
}

async fn find_lines(conn: &mut PgConnection, order_id: i64) -> AppResult<Vec<Line>> {
    Ok(sqlx::query_as::<_, Line>(
        "SELECT l.id, l.line_no, i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit, l.ordered_qty
         FROM outbound_order_lines l
         JOIN items i ON i.id = l.item_id
         WHERE l.outbound_order_id = $1
         ORDER BY l.line_no",
    )
    .bind(order_id)
    .fetch_all(conn)
    .await?)
}

async fn find_allocations(
    conn: &mut PgConnection,
    order_id: i64,
) -> AppResult<Vec<AllocationResult>> {
    Ok(sqlx::query_as::<_, AllocationResult>(
        "SELECT a.line_id, a.item_id, a.location_id, a.qty
         FROM outbound_allocations a
         JOIN outbound_order_lines l ON l.id = a.line_id
         WHERE l.outbound_order_id = $1
         ORDER BY a.id",
    )
    .bind(order_id)
    .fetch_all(conn)
    .await?)
}

pub async fn get_detail(conn: &mut PgConnection, id: i64) -> AppResult<Detail> {
    let header = sqlx::query_as::<_, Header>(
        "SELECT o.id, o.order_no, o.scheduled_date, o.status,
                p.id AS customer_id, p.code AS customer_code, p.name AS customer_name,
                o.note, o.created_by, o.created_at, o.allocated_by, o.allocated_at, o.shipped_by, o.shipped_at
         FROM outbound_orders o
         JOIN partners p ON p.id = o.customer_id
         WHERE o.id = $1",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::not_found("出荷指示が見つかりません"))?;
    let lines = find_lines(conn, id).await?;
    // ピッキングリスト：歩く順番になるよう棚番順に並べる
    let picks = sqlx::query_as::<_, Pick>(
        "SELECT a.line_id, i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit,
                loc.id AS location_id, loc.code AS location_code, loc.zone, a.qty
         FROM outbound_allocations a
         JOIN outbound_order_lines l ON l.id = a.line_id
         JOIN items i ON i.id = a.item_id
         JOIN locations loc ON loc.id = a.location_id
         WHERE l.outbound_order_id = $1
         ORDER BY loc.code, i.code",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Detail {
        header,
        lines,
        picks,
    })
}

pub async fn create_order(
    conn: &mut PgConnection,
    req: &CreateRequest,
    username: &str,
) -> AppResult<Detail> {
    let customer_id = req.customer_id.unwrap_or_default();
    let lines = req.lines.as_deref().unwrap_or_default();
    let is_customer: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM partners WHERE id = $1 AND active AND partner_type = 'CUSTOMER')",
    )
    .bind(customer_id)
    .fetch_one(&mut *conn)
    .await?;
    if !is_customer {
        return Err(AppError::bad_request(
            "出荷先が正しくありません（無効または仕入先）",
        ));
    }
    let mut item_ids = HashSet::new();
    for l in lines {
        if !item_ids.insert(l.item_id.unwrap_or_default()) {
            return Err(AppError::bad_request(
                "同じ商品が複数の明細にあります。1 行にまとめてください",
            ));
        }
    }
    let ids: Vec<i64> = item_ids.iter().copied().collect();
    let active: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM items WHERE active AND id = ANY($1)")
            .bind(&ids)
            .fetch_one(&mut *conn)
            .await?;
    if active != ids.len() as i64 {
        return Err(AppError::bad_request(
            "無効または存在しない商品が含まれています",
        ));
    }
    let order_no: String = sqlx::query_scalar(
        "SELECT 'OUT-' || to_char(current_date, 'YYYYMMDD') || '-' || lpad(nextval('outbound_order_no_seq')::text, 5, '0')",
    )
    .fetch_one(&mut *conn)
    .await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO outbound_orders (order_no, customer_id, scheduled_date, note, created_by)
         VALUES ($1, $2, $3, NULLIF($4::text, ''), $5) RETURNING id",
    )
    .bind(&order_no)
    .bind(customer_id)
    .bind(req.scheduled_date)
    .bind(&req.note)
    .bind(username)
    .fetch_one(&mut *conn)
    .await?;
    for (i, l) in lines.iter().enumerate() {
        sqlx::query("INSERT INTO outbound_order_lines (outbound_order_id, line_no, item_id, ordered_qty) VALUES ($1, $2, $3, $4)")
            .bind(id)
            .bind(i as i32 + 1)
            .bind(l.item_id)
            .bind(l.ordered_qty)
            .execute(&mut *conn)
            .await?;
    }
    get_detail(conn, id).await
}

/// 状態の行をロックして読む（同じ出荷指示を同時に引当・出荷・取消できないようにする）
async fn lock_status(conn: &mut PgConnection, id: i64) -> AppResult<String> {
    sqlx::query_scalar("SELECT status FROM outbound_orders WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_optional(conn)
        .await?
        .ok_or_else(|| AppError::not_found("出荷指示が見つかりません"))
}

async fn require_status(
    conn: &mut PgConnection,
    id: i64,
    expected: &str,
    message: &str,
) -> AppResult<()> {
    let current = lock_status(conn, id).await?;
    if current != expected {
        return Err(AppError::conflict(format!(
            "{message}（現在の状態：{current}）"
        )));
    }
    Ok(())
}

async fn update_status(
    conn: &mut PgConnection,
    id: i64,
    status: &str,
    username: &str,
) -> AppResult<()> {
    let query = match status {
        "ALLOCATED" => sqlx::query(
            "UPDATE outbound_orders SET status = $2, allocated_by = $3, allocated_at = now(), updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(status)
        .bind(username),
        "SHIPPED" => sqlx::query(
            "UPDATE outbound_orders SET status = $2, shipped_by = $3, shipped_at = now(), updated_at = now() WHERE id = $1",
        )
        .bind(id)
        .bind(status)
        .bind(username),
        _ => sqlx::query("UPDATE outbound_orders SET status = $2, updated_at = now() WHERE id = $1")
            .bind(id)
            .bind(status),
    };
    query.execute(conn).await?;
    Ok(())
}

pub async fn allocate_order(conn: &mut PgConnection, id: i64, username: &str) -> AppResult<Detail> {
    require_status(conn, id, "ORDERED", "出荷指示の状態のものだけ引当できます").await?;
    let requests: Vec<AllocationRequest> = find_lines(conn, id)
        .await?
        .into_iter()
        .map(|l| AllocationRequest {
            line_id: l.id,
            item_id: l.item_id,
            item_code: l.item_code,
            qty: l.ordered_qty,
        })
        .collect();
    let results = inventory::allocate(conn, &requests).await?;
    for a in &results {
        sqlx::query("INSERT INTO outbound_allocations (line_id, item_id, location_id, qty) VALUES ($1, $2, $3, $4)")
            .bind(a.line_id)
            .bind(a.item_id)
            .bind(a.location_id)
            .bind(a.qty)
            .execute(&mut *conn)
            .await?;
    }
    update_status(conn, id, "ALLOCATED", username).await?;
    get_detail(conn, id).await
}

pub async fn ship_order(conn: &mut PgConnection, id: i64, username: &str) -> AppResult<Detail> {
    require_status(conn, id, "ALLOCATED", "引当済みのものだけ出荷確定できます").await?;
    let order_no = get_detail(conn, id).await?.header.order_no;
    let allocations = find_allocations(conn, id).await?;
    inventory::ship(conn, &allocations, &order_no, username).await?;
    update_status(conn, id, "SHIPPED", username).await?;
    get_detail(conn, id).await
}

pub async fn cancel_order(conn: &mut PgConnection, id: i64, username: &str) -> AppResult<Detail> {
    let current = lock_status(conn, id).await?;
    if current == "SHIPPED" || current == "CANCELLED" {
        return Err(AppError::conflict(
            "出荷済み・取消済みのものは取消できません",
        ));
    }
    if current == "ALLOCATED" {
        let allocations = find_allocations(conn, id).await?;
        inventory::release(conn, &allocations).await?;
        sqlx::query(
            "DELETE FROM outbound_allocations
             WHERE line_id IN (SELECT id FROM outbound_order_lines WHERE outbound_order_id = $1)",
        )
        .bind(id)
        .execute(&mut *conn)
        .await?;
    }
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
    let d = create_order(&mut tx, &req, &user.username).await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(d)))
}

async fn allocate(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Detail>> {
    let mut tx = st.pool.begin().await?;
    let d = allocate_order(&mut tx, id, &user.username).await?;
    tx.commit().await?;
    Ok(Json(d))
}

async fn ship(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
) -> AppResult<Json<Detail>> {
    let mut tx = st.pool.begin().await?;
    let d = ship_order(&mut tx, id, &user.username).await?;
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
    let d = cancel_order(&mut tx, id, &user.username).await?;
    tx.commit().await?;
    Ok(Json(d))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/outbound-orders", get(search).post(create))
        .route("/api/outbound-orders/{id}", get(get_one))
        .route("/api/outbound-orders/{id}/allocate", post(allocate))
        .route("/api/outbound-orders/{id}/ship", post(ship))
        .route("/api/outbound-orders/{id}/cancel", post(cancel))
}
