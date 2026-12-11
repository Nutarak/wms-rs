//! ダッシュボード。今日の入出荷、遅延、安全在庫割れ、直近 7 日の入出庫数。
//! 「今日」は DB 接続時に設定した日本時間（APP_TIME_ZONE）で数える。

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::AppResult;
use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::NaiveDate;
use serde::Serialize;

const LOW_STOCK_LIMIT: i64 = 10;
const MOVEMENT_DAYS: i32 = 7;

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Counts {
    inbound_due_today: i32,
    inbound_overdue: i32,
    inbound_received_today: i32,
    outbound_due_today: i32,
    outbound_overdue: i32,
    outbound_unallocated: i32,
    outbound_allocated: i32,
    outbound_shipped_today: i32,
    low_stock_count: i32,
    today: NaiveDate,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ActiveStocktake {
    id: i64,
    stocktake_no: String,
    zone: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct LowStock {
    item_id: i64,
    item_code: String,
    item_name: String,
    unit: String,
    safety_stock: i32,
    quantity: i32,
    available_qty: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct DailyMovement {
    date: NaiveDate,
    inbound_qty: i32,
    outbound_qty: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Summary {
    today: NaiveDate,
    inbound_due_today: i32,
    inbound_overdue: i32,
    inbound_received_today: i32,
    outbound_due_today: i32,
    outbound_overdue: i32,
    outbound_unallocated: i32,
    outbound_allocated: i32,
    outbound_shipped_today: i32,
    active_stocktakes: Vec<ActiveStocktake>,
    low_stock_count: i32,
    low_stock: Vec<LowStock>,
    movements: Vec<DailyMovement>,
}

/// 商品ごとの在庫数・引当可能数の合計（在庫がない商品は 0）
macro_rules! item_stock {
    () => {
        "SELECT i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit, i.safety_stock,
                COALESCE(SUM(inv.quantity), 0)::int                     AS quantity,
                COALESCE(SUM(inv.quantity - inv.allocated_qty), 0)::int AS available_qty
         FROM items i
         LEFT JOIN inventory inv ON inv.item_id = i.id
         WHERE i.active AND i.safety_stock > 0
         GROUP BY i.id"
    };
}

async fn summary(State(st): State<AppState>, _u: AuthUser) -> AppResult<Json<Summary>> {
    let mut tx = st.pool.begin().await?;
    sqlx::query("SET TRANSACTION READ ONLY")
        .execute(&mut *tx)
        .await?;
    let c = sqlx::query_as::<_, Counts>(concat!(
        "SELECT
           (SELECT COUNT(*) FROM inbound_orders  WHERE status = 'PLANNED' AND scheduled_date = current_date)::int                 AS inbound_due_today,
           (SELECT COUNT(*) FROM inbound_orders  WHERE status = 'PLANNED' AND scheduled_date < current_date)::int                 AS inbound_overdue,
           (SELECT COUNT(*) FROM inbound_orders  WHERE status = 'COMPLETED' AND received_at::date = current_date)::int            AS inbound_received_today,
           (SELECT COUNT(*) FROM outbound_orders WHERE status IN ('ORDERED', 'ALLOCATED') AND scheduled_date = current_date)::int AS outbound_due_today,
           (SELECT COUNT(*) FROM outbound_orders WHERE status IN ('ORDERED', 'ALLOCATED') AND scheduled_date < current_date)::int AS outbound_overdue,
           (SELECT COUNT(*) FROM outbound_orders WHERE status = 'ORDERED')::int                                                   AS outbound_unallocated,
           (SELECT COUNT(*) FROM outbound_orders WHERE status = 'ALLOCATED')::int                                                 AS outbound_allocated,
           (SELECT COUNT(*) FROM outbound_orders WHERE status = 'SHIPPED' AND shipped_at::date = current_date)::int               AS outbound_shipped_today,
           (SELECT COUNT(*) FROM (", item_stock!(), ") s WHERE s.available_qty < s.safety_stock)::int                             AS low_stock_count,
           current_date AS today"
    ))
    .fetch_one(&mut *tx)
    .await?;
    let active_stocktakes = sqlx::query_as::<_, ActiveStocktake>(
        "SELECT id, stocktake_no, zone FROM stocktakes WHERE status = 'IN_PROGRESS' ORDER BY id",
    )
    .fetch_all(&mut *tx)
    .await?;
    // 不足率（引当可能数 ÷ 安全在庫数）が低い順
    let low_stock = sqlx::query_as::<_, LowStock>(concat!(
        "SELECT * FROM (",
        item_stock!(),
        ") s
         WHERE s.available_qty < s.safety_stock
         ORDER BY s.available_qty::numeric / s.safety_stock, s.item_code
         LIMIT $1"
    ))
    .bind(LOW_STOCK_LIMIT)
    .fetch_all(&mut *tx)
    .await?;
    // 直近 N 日（今日を含む）の日ごとの入庫数・出庫数。動きのない日も 0 で返す
    let movements = sqlx::query_as::<_, DailyMovement>(
        "SELECT d::date AS date,
                COALESCE(SUM(t.quantity_change) FILTER (WHERE t.tx_type = 'INBOUND'), 0)::int   AS inbound_qty,
                COALESCE(-SUM(t.quantity_change) FILTER (WHERE t.tx_type = 'OUTBOUND'), 0)::int AS outbound_qty
         FROM generate_series(current_date - ($1::int - 1), current_date, interval '1 day') AS d
         LEFT JOIN inventory_transactions t ON t.created_at::date = d::date
         GROUP BY d
         ORDER BY d",
    )
    .bind(MOVEMENT_DAYS)
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(Summary {
        today: c.today,
        inbound_due_today: c.inbound_due_today,
        inbound_overdue: c.inbound_overdue,
        inbound_received_today: c.inbound_received_today,
        outbound_due_today: c.outbound_due_today,
        outbound_overdue: c.outbound_overdue,
        outbound_unallocated: c.outbound_unallocated,
        outbound_allocated: c.outbound_allocated,
        outbound_shipped_today: c.outbound_shipped_today,
        active_stocktakes,
        low_stock_count: c.low_stock_count,
        low_stock,
        movements,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/dashboard", get(summary))
}
