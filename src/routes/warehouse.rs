//! 3D 倉庫ビュー用の API。在庫・入出荷待ち・棚卸中エリア・在庫履歴の差分を 1 回で返す。
//! 読み込みの途中で在庫が動いても、画面に出す内容が食い違わないよう、1 つのスナップショットから読む。

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::AppResult;
use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};

const MAX_EVENTS: i64 = 50;
const DOCK_ORDERS: i64 = 6;

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Location {
    id: i64,
    code: String,
    zone: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Stock {
    location_id: i64,
    item_id: i64,
    item_code: String,
    item_name: String,
    unit: String,
    quantity: i32,
    allocated_qty: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct ActiveStocktake {
    id: i64,
    stocktake_no: String,
    zone: Option<String>,
    line_count: i32,
    counted_count: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct DockOrder {
    id: i64,
    order_no: String,
    partner_name: String,
    scheduled_date: NaiveDate,
    total_qty: i32,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
struct Event {
    id: i64,
    tx_type: String,
    location_id: i64,
    location_code: String,
    item_code: String,
    item_name: String,
    quantity_change: i32,
    quantity_after: i32,
    ref_no: Option<String>,
    created_by: String,
    created_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Scene {
    latest_tx_id: i64,
    locations: Vec<Location>,
    stock: Vec<Stock>,
    stocktakes: Vec<ActiveStocktake>,
    inbound_waiting: Vec<DockOrder>,
    inbound_waiting_count: i32,
    outbound_waiting: Vec<DockOrder>,
    outbound_waiting_count: i32,
    events: Vec<Event>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SceneQuery {
    since_id: Option<i64>,
    recent: Option<i64>,
}

async fn scene(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SceneQuery>,
) -> AppResult<Json<Scene>> {
    let mut tx = st.pool.begin().await?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        .execute(&mut *tx)
        .await?;

    let latest: i64 = sqlx::query_scalar("SELECT COALESCE(MAX(id), 0) FROM inventory_transactions")
        .fetch_one(&mut *tx)
        .await?;
    let events_since = |since: i64, limit: i64| {
        sqlx::query_as::<_, Event>(
            "SELECT * FROM (
               SELECT t.id, t.tx_type, t.location_id, l.code AS location_code, i.code AS item_code, i.name AS item_name,
                      t.quantity_change, t.quantity_after, t.ref_no, t.created_by, t.created_at
               FROM inventory_transactions t
               JOIN items i     ON i.id = t.item_id
               JOIN locations l ON l.id = t.location_id
               WHERE t.id > $1
               ORDER BY t.id DESC
               LIMIT $2
             ) e
             ORDER BY e.id",
        )
        .bind(since)
        .bind(limit)
    };
    let events = if let Some(recent) = q.recent {
        events_since(0, recent.clamp(1, MAX_EVENTS))
            .fetch_all(&mut *tx)
            .await?
    } else if q.since_id.is_some_and(|s| s < latest) {
        events_since(q.since_id.unwrap_or_default(), MAX_EVENTS)
            .fetch_all(&mut *tx)
            .await?
    } else {
        vec![]
    };

    let locations = sqlx::query_as::<_, Location>(
        "SELECT id, code, zone FROM locations WHERE active ORDER BY zone, code",
    )
    .fetch_all(&mut *tx)
    .await?;
    let stock = sqlx::query_as::<_, Stock>(
        "SELECT inv.location_id, i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit,
                inv.quantity, inv.allocated_qty
         FROM inventory inv
         JOIN items i     ON i.id = inv.item_id
         JOIN locations l ON l.id = inv.location_id AND l.active
         WHERE inv.quantity > 0
         ORDER BY inv.location_id, i.code",
    )
    .fetch_all(&mut *tx)
    .await?;
    let stocktakes = sqlx::query_as::<_, ActiveStocktake>(
        "SELECT s.id, s.stocktake_no, s.zone, COUNT(sl.id)::int AS line_count, COUNT(sl.counted_qty)::int AS counted_count
         FROM stocktakes s
         LEFT JOIN stocktake_lines sl ON sl.stocktake_id = s.id
         WHERE s.status = 'IN_PROGRESS'
         GROUP BY s.id
         ORDER BY s.id",
    )
    .fetch_all(&mut *tx)
    .await?;
    // 予定日が今日以前の未入荷（遅れているものが先）
    let inbound_waiting = sqlx::query_as::<_, DockOrder>(
        "SELECT o.id, o.order_no, p.name AS partner_name, o.scheduled_date,
                (SELECT COALESCE(SUM(planned_qty), 0)::int FROM inbound_order_lines WHERE inbound_order_id = o.id) AS total_qty
         FROM inbound_orders o
         JOIN partners p ON p.id = o.supplier_id
         WHERE o.status = 'PLANNED' AND o.scheduled_date <= current_date
         ORDER BY o.scheduled_date, o.id
         LIMIT $1",
    )
    .bind(DOCK_ORDERS)
    .fetch_all(&mut *tx)
    .await?;
    let outbound_waiting = sqlx::query_as::<_, DockOrder>(
        "SELECT o.id, o.order_no, p.name AS partner_name, o.scheduled_date,
                (SELECT COALESCE(SUM(ordered_qty), 0)::int FROM outbound_order_lines WHERE outbound_order_id = o.id) AS total_qty
         FROM outbound_orders o
         JOIN partners p ON p.id = o.customer_id
         WHERE o.status = 'ALLOCATED'
         ORDER BY o.scheduled_date, o.id
         LIMIT $1",
    )
    .bind(DOCK_ORDERS)
    .fetch_all(&mut *tx)
    .await?;
    let (inbound_count, outbound_count): (i32, i32) = sqlx::query_as(
        "SELECT
           (SELECT COUNT(*) FROM inbound_orders  WHERE status = 'PLANNED' AND scheduled_date <= current_date)::int,
           (SELECT COUNT(*) FROM outbound_orders WHERE status = 'ALLOCATED')::int",
    )
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;

    Ok(Json(Scene {
        latest_tx_id: latest,
        locations,
        stock,
        stocktakes,
        inbound_waiting,
        inbound_waiting_count: inbound_count,
        outbound_waiting,
        outbound_waiting_count: outbound_count,
        events,
    }))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/warehouse/scene", get(scene))
}
