//! 在庫。数量を変える処理（入庫・引当・引当解除・出庫・棚卸調整）はすべてここを通し、
//! 変えるたびに在庫履歴（inventory_transactions）を残す。呼び出し側のトランザクションの中で実行すること。

use crate::AppState;
use crate::auth::AuthUser;
use crate::error::{AppError, AppResult};
use crate::page::{PageParams, PageResult};
use crate::validate::blank_to_none;
use axum::extract::{Query, RawQuery, State};
use axum::routing::get;
use axum::{Json, Router};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use sqlx::PgConnection;
use std::collections::{BTreeMap, HashMap};

/// 棚卸中のロケーションを除く条件（l は locations の別名）。全エリア棚卸（zone IS NULL）はすべてが対象。
macro_rules! not_frozen {
    () => {
        "NOT EXISTS (SELECT 1 FROM stocktakes s WHERE s.status = 'IN_PROGRESS' AND (s.zone IS NULL OR s.zone = l.zone))"
    };
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InventoryRow {
    pub item_id: i64,
    pub item_code: String,
    pub item_name: String,
    pub unit: String,
    pub location_id: i64,
    pub location_code: String,
    pub zone: String,
    pub quantity: i32,
    pub allocated_qty: i32,
    pub available_qty: i32,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InventoryTransaction {
    pub id: i64,
    pub item_code: String,
    pub item_name: String,
    pub location_code: String,
    pub tx_type: String,
    pub quantity_change: i32,
    pub quantity_after: i32,
    pub ref_no: Option<String>,
    pub created_by: String,
    pub created_at: DateTime<Utc>,
}

/// 引当する明細
pub struct AllocationRequest {
    pub line_id: i64,
    pub item_id: i64,
    pub item_code: String,
    pub qty: i32,
}

/// 引当の結果（どの明細の商品を、どのロケーションから何個出すか）
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct AllocationResult {
    pub line_id: i64,
    pub item_id: i64,
    pub location_id: i64,
    pub qty: i32,
}

/// 棚卸の確定で在庫を直す 1 件
pub struct Adjustment {
    pub item_id: i64,
    pub location_id: i64,
    pub item_code: String,
    pub location_code: String,
    pub counted_qty: i32,
}

#[derive(Debug, sqlx::FromRow)]
struct StockRow {
    id: i64,
    item_id: i64,
    location_id: i64,
    location_code: String,
    quantity: i32,
    allocated_qty: i32,
}

#[derive(Clone, Copy)]
pub enum TxType {
    Inbound,
    Outbound,
    Adjust,
}

impl TxType {
    fn as_str(self) -> &'static str {
        match self {
            Self::Inbound => "INBOUND",
            Self::Outbound => "OUTBOUND",
            Self::Adjust => "ADJUST",
        }
    }
}

#[allow(clippy::too_many_arguments)] // 履歴 1 行ぶんの列をそのまま渡す内部関数
async fn insert_transaction(
    conn: &mut PgConnection,
    item_id: i64,
    location_id: i64,
    tx_type: TxType,
    change: i32,
    after: i32,
    ref_no: &str,
    created_by: &str,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO inventory_transactions
           (item_id, location_id, tx_type, quantity_change, quantity_after, ref_no, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(item_id)
    .bind(location_id)
    .bind(tx_type.as_str())
    .bind(change)
    .bind(after)
    .bind(ref_no)
    .bind(created_by)
    .execute(conn)
    .await?;
    Ok(())
}

/// 棚卸中のロケーションの棚番を返す
async fn frozen_location_codes(
    conn: &mut PgConnection,
    location_ids: &[i64],
) -> AppResult<Vec<String>> {
    Ok(sqlx::query_scalar(concat!(
        "SELECT l.code FROM locations l WHERE l.id = ANY($1) AND NOT ",
        not_frozen!(),
        " ORDER BY l.code"
    ))
    .bind(location_ids)
    .fetch_all(conn)
    .await?)
}

/// 入庫。行があれば加算、なければ作成（UPSERT）して、更新後の数量を返す。
pub async fn receive(
    conn: &mut PgConnection,
    item_id: i64,
    location_id: i64,
    qty: i32,
    ref_no: &str,
    username: &str,
) -> AppResult<i32> {
    assert!(qty > 0, "qty must be positive");
    let frozen = frozen_location_codes(conn, &[location_id]).await?;
    if let Some(code) = frozen.first() {
        return Err(AppError::bad_request(format!(
            "ロケーション {code} は棚卸中のため入庫できません"
        )));
    }
    let after: i32 = sqlx::query_scalar(
        "INSERT INTO inventory (item_id, location_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (item_id, location_id)
         DO UPDATE SET quantity = inventory.quantity + EXCLUDED.quantity, updated_at = now()
         RETURNING quantity",
    )
    .bind(item_id)
    .bind(location_id)
    .bind(qty)
    .fetch_one(&mut *conn)
    .await?;
    insert_transaction(
        conn,
        item_id,
        location_id,
        TxType::Inbound,
        qty,
        after,
        ref_no,
        username,
    )
    .await?;
    Ok(after)
}

/// 引当。棚番の順に、引当可能数のある棚から割り当てる。
///
/// 悲観ロック：対象の在庫行を FOR UPDATE でロックしてから計算する。引当が終わる（トランザクションが終わる）まで、
/// 他の引当・出庫は同じ行を変更できないので、同じ在庫を取り合っても二重に引き当てない。
/// 常に inventory.id 順にロックするので、デッドロックにもならない。
pub async fn allocate(
    conn: &mut PgConnection,
    requests: &[AllocationRequest],
) -> AppResult<Vec<AllocationResult>> {
    let mut item_ids: Vec<i64> = requests.iter().map(|r| r.item_id).collect();
    item_ids.sort_unstable();
    item_ids.dedup();

    let locked: Vec<StockRow> = sqlx::query_as(concat!(
        "SELECT inv.id, inv.item_id, inv.location_id, l.code AS location_code, inv.quantity, inv.allocated_qty
         FROM inventory inv
         JOIN locations l ON l.id = inv.location_id
         WHERE inv.item_id = ANY($1) AND l.active AND ",
        not_frozen!(),
        " AND inv.quantity > inv.allocated_qty
         ORDER BY inv.id
         FOR UPDATE OF inv"
    ))
    .bind(&item_ids)
    .fetch_all(&mut *conn)
    .await?;

    let mut by_item: HashMap<i64, Vec<&StockRow>> = HashMap::new();
    for row in &locked {
        by_item.entry(row.item_id).or_default().push(row);
    }
    for rows in by_item.values_mut() {
        rows.sort_by(|a, b| a.location_code.cmp(&b.location_code));
    }

    let mut results = Vec::new();
    let mut shortages = Vec::new();
    let mut used_by_row: BTreeMap<i64, i32> = BTreeMap::new();
    for req in requests {
        let mut remaining = req.qty;
        let mut available_total = 0;
        for row in by_item.get(&req.item_id).map(Vec::as_slice).unwrap_or(&[]) {
            let available =
                row.quantity - row.allocated_qty - used_by_row.get(&row.id).copied().unwrap_or(0);
            available_total += available.max(0);
            if remaining == 0 || available <= 0 {
                continue;
            }
            let take = available.min(remaining);
            results.push(AllocationResult {
                line_id: req.line_id,
                item_id: req.item_id,
                location_id: row.location_id,
                qty: take,
            });
            *used_by_row.entry(row.id).or_insert(0) += take;
            remaining -= take;
        }
        if remaining > 0 {
            shortages.push(format!(
                "{}（必要 {}／引当可能 {}）",
                req.item_code, req.qty, available_total
            ));
        }
    }
    if !shortages.is_empty() {
        return Err(AppError::conflict(format!(
            "在庫が不足しているため引当できません：{}",
            shortages.join("、")
        )));
    }
    for (inventory_id, qty) in used_by_row {
        sqlx::query("UPDATE inventory SET allocated_qty = allocated_qty + $2, updated_at = now() WHERE id = $1")
            .bind(inventory_id)
            .bind(qty)
            .execute(&mut *conn)
            .await?;
    }
    Ok(results)
}

/// 引当の解除（出荷指示の取消）。在庫数は変わらず、引当済数だけ戻る。
pub async fn release(conn: &mut PgConnection, allocations: &[AllocationResult]) -> AppResult<()> {
    for a in allocations {
        sqlx::query(
            "UPDATE inventory SET allocated_qty = allocated_qty - $3, updated_at = now()
             WHERE item_id = $1 AND location_id = $2",
        )
        .bind(a.item_id)
        .bind(a.location_id)
        .bind(a.qty)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// 出荷確定。引当済みの数量を、在庫数と引当済数の両方から減らす。
pub async fn ship(
    conn: &mut PgConnection,
    allocations: &[AllocationResult],
    ref_no: &str,
    username: &str,
) -> AppResult<()> {
    let mut location_ids: Vec<i64> = allocations.iter().map(|a| a.location_id).collect();
    location_ids.sort_unstable();
    location_ids.dedup();
    let frozen = frozen_location_codes(conn, &location_ids).await?;
    if !frozen.is_empty() {
        return Err(AppError::conflict(format!(
            "ロケーション {} は棚卸中のため出荷できません。棚卸の確定後に出荷してください",
            frozen.join("、")
        )));
    }
    for a in allocations {
        let after: i32 = sqlx::query_scalar(
            "UPDATE inventory
             SET quantity = quantity - $3, allocated_qty = allocated_qty - $3, updated_at = now()
             WHERE item_id = $1 AND location_id = $2
             RETURNING quantity",
        )
        .bind(a.item_id)
        .bind(a.location_id)
        .bind(a.qty)
        .fetch_one(&mut *conn)
        .await?;
        insert_transaction(
            conn,
            a.item_id,
            a.location_id,
            TxType::Outbound,
            -a.qty,
            after,
            ref_no,
            username,
        )
        .await?;
    }
    Ok(())
}

/// 棚卸の確定。在庫数を実数に直し、差異を「棚卸調整」として履歴に残す。
/// 実数が引当済数より少ないと、出荷を約束した在庫が消えてしまうので確定できない。
pub async fn adjust(
    conn: &mut PgConnection,
    adjustments: &[Adjustment],
    ref_no: &str,
    username: &str,
) -> AppResult<()> {
    if adjustments.is_empty() {
        return Ok(());
    }
    let item_ids: Vec<i64> = adjustments.iter().map(|a| a.item_id).collect();
    let location_ids: Vec<i64> = adjustments.iter().map(|a| a.location_id).collect();
    let rows: Vec<StockRow> = sqlx::query_as(
        "SELECT inv.id, inv.item_id, inv.location_id, l.code AS location_code, inv.quantity, inv.allocated_qty
         FROM inventory inv
         JOIN locations l ON l.id = inv.location_id
         JOIN unnest($1::bigint[], $2::bigint[]) AS t(item_id, location_id)
           ON t.item_id = inv.item_id AND t.location_id = inv.location_id
         ORDER BY inv.id
         FOR UPDATE OF inv",
    )
    .bind(&item_ids)
    .bind(&location_ids)
    .fetch_all(&mut *conn)
    .await?;
    let by_key: HashMap<(i64, i64), &StockRow> = rows
        .iter()
        .map(|r| ((r.item_id, r.location_id), r))
        .collect();

    let errors: Vec<String> = adjustments
        .iter()
        .filter_map(|a| {
            let row = by_key.get(&(a.item_id, a.location_id))?;
            (a.counted_qty < row.allocated_qty).then(|| {
                format!(
                    "{} / {}（実数 {}、引当済 {}）",
                    a.location_code, a.item_code, a.counted_qty, row.allocated_qty
                )
            })
        })
        .collect();
    if !errors.is_empty() {
        return Err(AppError::conflict(format!(
            "実数が出荷のための引当済数より少ないため確定できません。出荷指示を取消してから確定してください：{}",
            errors.join("、")
        )));
    }
    for a in adjustments {
        let Some(row) = by_key.get(&(a.item_id, a.location_id)) else {
            continue;
        };
        let diff = a.counted_qty - row.quantity;
        if diff == 0 {
            continue;
        }
        sqlx::query("UPDATE inventory SET quantity = $2, updated_at = now() WHERE id = $1")
            .bind(row.id)
            .bind(a.counted_qty)
            .execute(&mut *conn)
            .await?;
        insert_transaction(
            conn,
            a.item_id,
            a.location_id,
            TxType::Adjust,
            diff,
            a.counted_qty,
            ref_no,
            username,
        )
        .await?;
    }
    Ok(())
}

// ----------------------------------------------------------------------------
// 照会 API
// ----------------------------------------------------------------------------

#[derive(Deserialize)]
struct SearchQuery {
    keyword: Option<String>,
    zone: Option<String>,
    #[serde(default)]
    page: i64,
    #[serde(default = "d20")]
    size: i64,
}
fn d20() -> i64 {
    20
}

async fn search(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<SearchQuery>,
) -> AppResult<Json<PageResult<InventoryRow>>> {
    let kw = blank_to_none(q.keyword);
    let zone = blank_to_none(q.zone);
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let content = sqlx::query_as::<_, InventoryRow>(
        "SELECT i.id AS item_id, i.code AS item_code, i.name AS item_name, i.unit,
                l.id AS location_id, l.code AS location_code, l.zone,
                inv.quantity, inv.allocated_qty, inv.quantity - inv.allocated_qty AS available_qty, inv.updated_at
         FROM inventory inv
         JOIN items i     ON i.id = inv.item_id
         JOIN locations l ON l.id = inv.location_id
         WHERE inv.quantity > 0
           AND ($1::text IS NULL OR i.code ILIKE '%' || $1 || '%' OR i.name ILIKE '%' || $1 || '%' OR l.code ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR l.zone = $2)
         ORDER BY i.code, l.code
         LIMIT $3 OFFSET $4",
    )
    .bind(&kw)
    .bind(&zone)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)
         FROM inventory inv
         JOIN items i     ON i.id = inv.item_id
         JOIN locations l ON l.id = inv.location_id
         WHERE inv.quantity > 0
           AND ($1::text IS NULL OR i.code ILIKE '%' || $1 || '%' OR i.name ILIKE '%' || $1 || '%' OR l.code ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR l.zone = $2)",
    )
    .bind(&kw)
    .bind(&zone)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(PageResult { content, total }))
}

/// 商品ごとの引当可能数（出荷指示の登録画面で「在庫が足りるか」を見せる）。
/// 無効なロケーションと棚卸中のロケーションは数えない。在庫のない商品は 0。
async fn available(
    State(st): State<AppState>,
    _u: AuthUser,
    RawQuery(raw): RawQuery,
) -> AppResult<Json<BTreeMap<i64, i32>>> {
    // itemIds=1,2,3 も itemIds=1&itemIds=2 も受け付ける
    let mut ids: Vec<i64> = Vec::new();
    for pair in raw.unwrap_or_default().split('&') {
        if let Some(v) = pair.strip_prefix("itemIds=") {
            ids.extend(
                v.replace("%2C", ",")
                    .replace("%2c", ",")
                    .split(',')
                    .filter_map(|s| s.trim().parse::<i64>().ok()),
            );
        }
    }
    if ids.is_empty() {
        return Err(AppError::bad_request("itemIds を指定してください"));
    }
    ids.sort_unstable();
    ids.dedup();
    ids.truncate(100);
    let mut result: BTreeMap<i64, i32> = ids.iter().map(|id| (*id, 0)).collect();
    let rows: Vec<(i64, i32)> = sqlx::query_as(concat!(
        "SELECT inv.item_id, SUM(inv.quantity - inv.allocated_qty)::int
         FROM inventory inv
         JOIN locations l ON l.id = inv.location_id AND l.active AND ",
        not_frozen!(),
        " WHERE inv.item_id = ANY($1)
         GROUP BY inv.item_id"
    ))
    .bind(&ids)
    .fetch_all(&st.pool)
    .await?;
    for (id, qty) in rows {
        result.insert(id, qty);
    }
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TxQuery {
    keyword: Option<String>,
    tx_type: Option<TxTypeParam>,
    #[serde(default)]
    page: i64,
    #[serde(default = "d20")]
    size: i64,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "UPPERCASE")]
enum TxTypeParam {
    Inbound,
    Outbound,
    Adjust,
}

async fn transactions(
    State(st): State<AppState>,
    _u: AuthUser,
    Query(q): Query<TxQuery>,
) -> AppResult<Json<PageResult<InventoryTransaction>>> {
    let kw = blank_to_none(q.keyword);
    let ty = q.tx_type.map(|t| match t {
        TxTypeParam::Inbound => "INBOUND",
        TxTypeParam::Outbound => "OUTBOUND",
        TxTypeParam::Adjust => "ADJUST",
    });
    let page = PageParams {
        page: q.page,
        size: q.size,
    };
    let content = sqlx::query_as::<_, InventoryTransaction>(
        "SELECT t.id, i.code AS item_code, i.name AS item_name, l.code AS location_code,
                t.tx_type, t.quantity_change, t.quantity_after, t.ref_no, t.created_by, t.created_at
         FROM inventory_transactions t
         JOIN items i     ON i.id = t.item_id
         JOIN locations l ON l.id = t.location_id
         WHERE ($1::text IS NULL OR i.code ILIKE '%' || $1 || '%' OR i.name ILIKE '%' || $1 || '%' OR t.ref_no ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR t.tx_type = $2)
         ORDER BY t.id DESC
         LIMIT $3 OFFSET $4",
    )
    .bind(&kw)
    .bind(ty)
    .bind(page.limit())
    .bind(page.offset())
    .fetch_all(&st.pool)
    .await?;
    let total: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)
         FROM inventory_transactions t
         JOIN items i ON i.id = t.item_id
         WHERE ($1::text IS NULL OR i.code ILIKE '%' || $1 || '%' OR i.name ILIKE '%' || $1 || '%' OR t.ref_no ILIKE '%' || $1 || '%')
           AND ($2::text IS NULL OR t.tx_type = $2)",
    )
    .bind(&kw)
    .bind(ty)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(PageResult { content, total }))
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/inventory", get(search))
        .route("/api/inventory/available", get(available))
        .route("/api/inventory/transactions", get(transactions))
}
