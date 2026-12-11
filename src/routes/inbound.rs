//! 入荷予定 → 入荷実績（検品・入庫）。登録と取消は管理者、入荷確定は作業者もできる。

use super::inventory;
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
use std::collections::{HashMap, HashSet};

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: i64,
    pub order_no: String,
    pub scheduled_date: NaiveDate,
    pub status: String,
    pub supplier_code: String,
    pub supplier_name: String,
    pub line_count: i64,
    pub total_planned_qty: i64,
    pub total_received_qty: Option<i64>,
    pub received_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub id: i64,
    pub order_no: String,
    pub scheduled_date: NaiveDate,
    pub status: String,
    pub supplier_id: i64,
    pub supplier_code: String,
    pub supplier_name: String,
    pub note: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
    pub received_by: Option<String>,
    pub received_at: Option<DateTime<Utc>>,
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
    pub planned_qty: i32,
    pub received_qty: Option<i32>,
    pub location_id: Option<i64>,
    pub location_code: Option<String>,
}

/// ヘッダーの項目を JSON の最上位に並べ、その下に明細を持つ
#[derive(Debug, Serialize)]
pub struct Detail {
    #[serde(flatten)]
    pub header: Header,
    pub lines: Vec<Line>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateRequest {
    pub supplier_id: Option<i64>,
    pub scheduled_date: Option<NaiveDate>,
    pub note: Option<String>,
    pub lines: Option<Vec<LineRequest>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineRequest {
    pub item_id: Option<i64>,
    pub planned_qty: Option<i32>,
}

impl Validate for CreateRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.required("supplierId", &self.supplier_id, "仕入先は必須です");
        e.required(
            "scheduledDate",
            &self.scheduled_date,
            "入荷予定日は必須です",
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
                        &format!("lines[{i}].plannedQty"),
                        &l.planned_qty,
                        "予定数量は必須です",
                    );
                    e.min(
                        &format!("lines[{i}].plannedQty"),
                        l.planned_qty,
                        1,
                        "予定数量は 1 以上です",
                    );
                }
            }
            _ => e.add("lines", "明細を 1 行以上入力してください"),
        }
        e.finish()
    }
}

#[derive(Deserialize)]
pub struct ReceiveRequest {
    pub lines: Option<Vec<ReceiveLine>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiveLine {
    pub line_id: Option<i64>,
    pub received_qty: Option<i32>,
    pub location_id: Option<i64>,
}

impl Validate for ReceiveRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        match &self.lines {
            Some(lines) if !lines.is_empty() => {
                for (i, l) in lines.iter().enumerate() {
                    e.required(&format!("lines[{i}].lineId"), &l.line_id, "明細は必須です");
                    e.required(
                        &format!("lines[{i}].receivedQty"),
                        &l.received_qty,
                        "入荷数量は必須です",
                    );
                    e.min(
                        &format!("lines[{i}].receivedQty"),
                        l.received_qty,
                        0,
                        "入荷数量は 0 以上です",
                    );
                }
            }
            _ => e.add("lines", "明細を入力してください"),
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
    Planned,
    Completed,
    Cancelled,
}

impl Status {
    fn as_str(self) -> &'static str {
        match self {
            Self::Planned => "PLANNED",
            Self::Completed => "COMPLETED",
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
                p.code AS supplier_code, p.name AS supplier_name,
                (SELECT COUNT(*)                  FROM inbound_order_lines l WHERE l.inbound_order_id = o.id) AS line_count,
                (SELECT COALESCE(SUM(planned_qty), 0)::bigint FROM inbound_order_lines l WHERE l.inbound_order_id = o.id) AS total_planned_qty,
                (SELECT SUM(received_qty)::bigint FROM inbound_order_lines l WHERE l.inbound_order_id = o.id) AS total_received_qty,
                o.received_at
         FROM inbound_orders o
         JOIN partners p ON p.id = o.supplier_id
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
        "SELECT COUNT(*) FROM inbound_orders o JOIN partners p ON p.id = o.supplier_id {SEARCH_FILTER}"
    ))
    .bind(&kw)
    .bind(status)
    .bind(q.date_from)
    .bind(q.date_to)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(PageResult { content, total }))
}

pub async fn get_detail(conn: &mut PgConnection, id: i64) -> AppResult<Detail> {
    let header = sqlx::query_as::<_, Header>(
        "SELECT o.id, o.order_no, o.scheduled_date, o.status,
                p.id AS supplier_id, p.code AS supplier_code, p.name AS supplier_name,
                o.note, o.created_by, o.created_at, o.received_by, o.received_at
         FROM inbound_orders o
         JOIN partners p ON p.id = o.supplier_id
         WHERE o.id = $1",
    )
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?
    .ok_or_else(|| AppError::not_found("入荷予定が見つかりません"))?;
    let lines = sqlx::query_as::<_, Line>(
        "SELECT l.id, l.line_no, i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit,
                l.planned_qty, l.received_qty, loc.id AS location_id, loc.code AS location_code
         FROM inbound_order_lines l
         JOIN items i ON i.id = l.item_id
         LEFT JOIN locations loc ON loc.id = l.location_id
         WHERE l.inbound_order_id = $1
         ORDER BY l.line_no",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Detail { header, lines })
}

pub async fn create_order(
    conn: &mut PgConnection,
    req: &CreateRequest,
    username: &str,
) -> AppResult<Detail> {
    let supplier_id = req.supplier_id.unwrap_or_default();
    let lines = req.lines.as_deref().unwrap_or_default();
    let is_supplier: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM partners WHERE id = $1 AND active AND partner_type = 'SUPPLIER')",
    )
    .bind(supplier_id)
    .fetch_one(&mut *conn)
    .await?;
    if !is_supplier {
        return Err(AppError::bad_request(
            "仕入先が正しくありません（無効または出荷先）",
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
        "SELECT 'IN-' || to_char(current_date, 'YYYYMMDD') || '-' || lpad(nextval('inbound_order_no_seq')::text, 5, '0')",
    )
    .fetch_one(&mut *conn)
    .await?;
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO inbound_orders (order_no, supplier_id, scheduled_date, note, created_by)
         VALUES ($1, $2, $3, NULLIF($4::text, ''), $5) RETURNING id",
    )
    .bind(&order_no)
    .bind(supplier_id)
    .bind(req.scheduled_date)
    .bind(&req.note)
    .bind(username)
    .fetch_one(&mut *conn)
    .await?;
    for (i, l) in lines.iter().enumerate() {
        sqlx::query("INSERT INTO inbound_order_lines (inbound_order_id, line_no, item_id, planned_qty) VALUES ($1, $2, $3, $4)")
            .bind(id)
            .bind(i as i32 + 1)
            .bind(l.item_id)
            .bind(l.planned_qty)
            .execute(&mut *conn)
            .await?;
    }
    get_detail(conn, id).await
}

pub async fn receive_order(
    conn: &mut PgConnection,
    id: i64,
    req: &ReceiveRequest,
    username: &str,
) -> AppResult<Detail> {
    let order = get_detail(conn, id).await?;
    if order.header.status != "PLANNED" {
        return Err(AppError::conflict(
            "この入荷予定は既に確定または取消されています",
        ));
    }
    // 入力された明細が、入荷予定の明細とちょうど一致すること
    let input_lines = req.lines.as_deref().unwrap_or_default();
    let mut input: HashMap<i64, &ReceiveLine> = HashMap::new();
    for l in input_lines {
        input.insert(l.line_id.unwrap_or_default(), l);
    }
    let order_line_ids: HashSet<i64> = order.lines.iter().map(|l| l.id).collect();
    let input_ids: HashSet<i64> = input.keys().copied().collect();
    if input.len() != input_lines.len() || input_ids != order_line_ids {
        return Err(AppError::bad_request(
            "すべての明細の入荷数量を入力してください",
        ));
    }
    let mut location_ids = HashSet::new();
    for l in input_lines {
        if l.received_qty.unwrap_or(0) > 0 {
            match l.location_id {
                Some(loc) => {
                    location_ids.insert(loc);
                }
                None => {
                    return Err(AppError::bad_request(
                        "入荷数量が 1 以上の明細はロケーションを指定してください",
                    ));
                }
            }
        }
    }
    if !location_ids.is_empty() {
        let ids: Vec<i64> = location_ids.iter().copied().collect();
        let active: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM locations WHERE active AND id = ANY($1)")
                .bind(&ids)
                .fetch_one(&mut *conn)
                .await?;
        if active != ids.len() as i64 {
            return Err(AppError::bad_request(
                "無効または存在しないロケーションが含まれています",
            ));
        }
    }
    // 状態を先に更新する。同時に 2 人が確定しても、更新できるのは 1 人だけ（二重入庫の防止）
    let marked = sqlx::query(
        "UPDATE inbound_orders SET status = 'COMPLETED', received_by = $2, received_at = now(), updated_at = now()
         WHERE id = $1 AND status = 'PLANNED'",
    )
    .bind(id)
    .bind(username)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if marked == 0 {
        return Err(AppError::conflict(
            "他のユーザーが先に確定しました。画面を再読み込みしてください",
        ));
    }
    for line in &order.lines {
        let inp = input[&line.id];
        let qty = inp.received_qty.unwrap_or(0);
        let location_id = if qty > 0 { inp.location_id } else { None };
        sqlx::query(
            "UPDATE inbound_order_lines SET received_qty = $2, location_id = $3 WHERE id = $1",
        )
        .bind(line.id)
        .bind(qty)
        .bind(location_id)
        .execute(&mut *conn)
        .await?;
        if qty > 0 {
            inventory::receive(
                conn,
                line.item_id,
                location_id.unwrap_or_default(),
                qty,
                &order.header.order_no,
                username,
            )
            .await?;
        }
    }
    get_detail(conn, id).await
}

pub async fn cancel_order(conn: &mut PgConnection, id: i64) -> AppResult<Detail> {
    let n = sqlx::query("UPDATE inbound_orders SET status = 'CANCELLED', updated_at = now() WHERE id = $1 AND status = 'PLANNED'")
        .bind(id)
        .execute(&mut *conn)
        .await?
        .rows_affected();
    if n == 0 {
        get_detail(conn, id).await?; // 存在しなければ 404
        return Err(AppError::conflict("入荷予定の状態のものだけ取消できます"));
    }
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

async fn receive(
    State(st): State<AppState>,
    user: AuthUser,
    Path(id): Path<i64>,
    Valid(req): Valid<ReceiveRequest>,
) -> AppResult<Json<Detail>> {
    let mut tx = st.pool.begin().await?;
    let d = receive_order(&mut tx, id, &req, &user.username).await?;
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
    let d = cancel_order(&mut tx, id).await?;
    tx.commit().await?;
    Ok(Json(d))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/inbound-orders", get(search).post(create))
        .route("/api/inbound-orders/{id}", get(get_one))
        .route("/api/inbound-orders/{id}/receive", post(receive))
        .route("/api/inbound-orders/{id}/cancel", post(cancel))
}
