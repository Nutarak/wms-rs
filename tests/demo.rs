//! デモデータと画面配信のテスト。

mod common;

use axum::http::{Method, StatusCode};
use common::Api;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use wms::demo;

#[sqlx::test(migrations = "./migrations")]
async fn demo_data_is_searchable(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    demo::seed_if_empty(&pool).await.unwrap();
    assert!(
        api.get("/api/inbound-orders").await["total"]
            .as_i64()
            .unwrap()
            >= 10
    );
    assert!(
        api.get("/api/outbound-orders").await["total"]
            .as_i64()
            .unwrap()
            >= 10
    );
    assert_eq!(
        api.get("/api/stocktakes?status=COMPLETED").await["total"],
        1
    );
    assert!(api.get("/api/inventory").await["total"].as_i64().unwrap() > 0);
    let dash = api.get("/api/dashboard").await;
    assert!(dash["inboundDueToday"].as_i64().unwrap() > 0);
    assert!(dash["inboundOverdue"].as_i64().unwrap() > 0);
    assert!(dash["outboundOverdue"].as_i64().unwrap() > 0);
    assert!(dash["outboundAllocated"].as_i64().unwrap() > 0);
    assert!(dash["lowStockCount"].as_i64().unwrap() > 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn demo_stock_matches_ledger_and_allocations(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    Api::anonymous(&pool).await;
    demo::seed_if_empty(&pool).await.unwrap();
    // 在庫数は、在庫履歴の増減の合計と一致する（商品 × ロケーションごと）
    let mismatched: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inventory inv
         WHERE inv.quantity <> COALESCE((SELECT SUM(quantity_change) FROM inventory_transactions t
                                          WHERE t.item_id = inv.item_id AND t.location_id = inv.location_id), 0)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(mismatched, 0);
    // 引当済数は、引当済みの出荷指示の引当の合計と一致する
    let mismatched: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM inventory inv
         WHERE inv.allocated_qty <> COALESCE((SELECT SUM(a.qty) FROM outbound_allocations a
                                              JOIN outbound_order_lines l ON l.id = a.line_id
                                              JOIN outbound_orders o ON o.id = l.outbound_order_id
                                              WHERE o.status = 'ALLOCATED'
                                                AND a.item_id = inv.item_id AND a.location_id = inv.location_id), 0)",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(mismatched, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn demo_order_numbers_match_dates_and_nothing_is_in_the_future(
    _o: PgPoolOptions,
    copts: PgConnectOptions,
) {
    let pool = common::pool(copts).await;
    Api::anonymous(&pool).await;
    demo::seed_if_empty(&pool).await.unwrap();
    let bad: i64 = sqlx::query_scalar(
        "SELECT (SELECT COUNT(*) FROM inbound_orders  WHERE split_part(order_no, '-', 2) <> to_char(created_at, 'YYYYMMDD'))
              + (SELECT COUNT(*) FROM outbound_orders WHERE split_part(order_no, '-', 2) <> to_char(created_at, 'YYYYMMDD'))
              + (SELECT COUNT(*) FROM stocktakes      WHERE split_part(stocktake_no, '-', 2) <> to_char(created_at, 'YYYYMMDD'))",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    if bad != 0 {
        let rows: Vec<(String, String)> = sqlx::query_as(
            "SELECT order_no, to_char(created_at, 'YYYYMMDD HH24:MI TZ') FROM inbound_orders WHERE split_part(order_no, '-', 2) <> to_char(created_at, 'YYYYMMDD')
             UNION ALL SELECT order_no, to_char(created_at, 'YYYYMMDD HH24:MI TZ') FROM outbound_orders WHERE split_part(order_no, '-', 2) <> to_char(created_at, 'YYYYMMDD')
             UNION ALL SELECT stocktake_no, to_char(created_at, 'YYYYMMDD HH24:MI TZ') FROM stocktakes WHERE split_part(stocktake_no, '-', 2) <> to_char(created_at, 'YYYYMMDD')")
        .fetch_all(&pool).await.unwrap();
        panic!("{rows:?}");
    }
    let future: i64 = sqlx::query_scalar(
        "SELECT (SELECT COUNT(*) FROM inventory_transactions WHERE created_at > now() + interval '1 minute')
              + (SELECT COUNT(*) FROM inbound_orders  WHERE created_at > now() + interval '1 minute')
              + (SELECT COUNT(*) FROM outbound_orders WHERE created_at > now() + interval '1 minute')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(future, 0);
}

#[sqlx::test(migrations = "./migrations")]
async fn seeding_twice_does_not_duplicate(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    Api::anonymous(&pool).await;
    demo::seed_if_empty(&pool).await.unwrap();
    let before: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM inbound_orders")
        .fetch_one(&pool)
        .await
        .unwrap();
    demo::seed_if_empty(&pool).await.unwrap();
    let after: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM inbound_orders")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after);
}

#[sqlx::test(migrations = "./migrations")]
async fn reset_restores_demo_state_but_keeps_users(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    demo::seed_if_empty(&pool).await.unwrap();
    let items_before = api.get("/api/items?size=100").await["total"]
        .as_i64()
        .unwrap();
    let inbound_before = api.get("/api/inbound-orders").await["total"]
        .as_i64()
        .unwrap();
    // 画面から変更する：商品を足し、入荷予定を足す
    let item = api.item("T-RESET-1").await;
    let sup = api.partner("SUP-001").await;
    api.post("/api/inbound-orders", serde_json::json!({"supplierId": sup, "scheduledDate": "2026-12-11", "lines": [{"itemId": item, "plannedQty": 1}]}), 201).await;
    demo::reset_and_seed(&pool, true).await.unwrap();
    assert_eq!(
        api.get("/api/items?size=100").await["total"]
            .as_i64()
            .unwrap(),
        items_before
    );
    assert_eq!(
        api.get("/api/inbound-orders").await["total"]
            .as_i64()
            .unwrap(),
        inbound_before
    );
    // 伝票番号の連番も振り直される
    let first = api.get("/api/inbound-orders?size=100").await;
    assert!(
        first["content"]
            .as_array()
            .unwrap()
            .iter()
            .any(|o| o["orderNo"].as_str().unwrap().ends_with("-00001"))
    );
    // ユーザーは消えていない（ログインできる）
    Api::login_as(&pool, "admin", "admin123").await;
}

#[sqlx::test(migrations = "./migrations")]
async fn pages_fall_back_to_index_but_missing_files_and_api_are_404(
    _o: PgPoolOptions,
    copts: PgConnectOptions,
) {
    let pool = common::pool(copts).await;
    let dir = std::env::temp_dir().join(format!("wms-spa-{}", std::process::id()));
    std::fs::create_dir_all(dir.join("assets")).unwrap();
    std::fs::write(dir.join("index.html"), "<!doctype html><title>WMS</title>").unwrap();
    std::fs::write(dir.join("assets/app.js"), "console.log(1)").unwrap();
    let mut state = common::prepare(&pool).await;
    let mut config = (*state.config).clone();
    config.static_dir = dir.to_string_lossy().into_owned();
    state.config = std::sync::Arc::new(config);
    let api = Api {
        app: wms::app(state.clone()),
        token: None,
        pool: pool.clone(),
        state,
    };

    let get = |path: &'static str| {
        let api = api.clone();
        async move {
            let (status, _) = api.send(Method::GET, path, None).await;
            status
        }
    };
    assert_eq!(get("/").await, StatusCode::OK);
    assert_eq!(get("/inbound/12").await, StatusCode::OK); // 画面の URL → index.html
    assert_eq!(get("/assets/app.js").await, StatusCode::OK);
    assert_eq!(get("/assets/missing.js").await, StatusCode::NOT_FOUND); // ファイルがないのに HTML を返さない
    assert_eq!(get("/api/no-such-endpoint").await, StatusCode::NOT_FOUND);
    assert_eq!(get("/api/items").await, StatusCode::UNAUTHORIZED); // API は認証が必要なまま
    std::fs::remove_dir_all(&dir).ok();
}
