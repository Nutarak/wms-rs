//! API の結合テスト。Java 版（Spring Boot + Testcontainers）の業務ルールのテストを、同じ内容で移植したもの。
//! 各テストは専用の使い捨て DB で動く（環境変数 DATABASE_URL の PostgreSQL サーバーに作る）。

mod common;

use axum::http::{Method, StatusCode};
use common::{Api, id, total};
use serde_json::{Value, json};
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};

macro_rules! db_test {
    ($name:ident, |$api:ident| $body:block) => {
        #[sqlx::test(migrations = "./migrations")]
        async fn $name(_opts: PgPoolOptions, copts: PgConnectOptions) {
            let pool = common::pool(copts).await;
            let $api = Api::admin(&pool).await;
            $body
        }
    };
}

fn detail(v: &Value) -> &str {
    v["detail"].as_str().unwrap_or_default()
}

// ---------------------------------------------------------------- 認証・画面

#[sqlx::test(migrations = "./migrations")]
async fn login_returns_token_and_me(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    let me = api.get("/api/auth/me").await;
    assert_eq!(me["username"], "admin");
    assert_eq!(me["role"], "ADMIN");
    assert_eq!(me["displayName"], "管理者 太郎");
}

#[sqlx::test(migrations = "./migrations")]
async fn wrong_password_is_401(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::anonymous(&pool).await;
    let (s, body) = api
        .send(
            Method::POST,
            "/api/auth/login",
            Some(json!({"username": "admin", "password": "wrong"})),
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    assert_eq!(
        detail(&body),
        "ユーザー名またはパスワードが正しくありません"
    );
    let (s, _) = api
        .send(
            Method::POST,
            "/api/auth/login",
            Some(json!({"username": "nobody", "password": "x"})),
        )
        .await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
    let (s, _) = api
        .send(
            Method::POST,
            "/api/auth/login",
            Some(json!({"username": "", "password": ""})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[sqlx::test(migrations = "./migrations")]
async fn api_requires_auth_but_demo_accounts_do_not(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::anonymous(&pool).await;
    for path in [
        "/api/auth/me",
        "/api/items",
        "/api/dashboard",
        "/api/warehouse/scene",
        "/api/inventory",
    ] {
        let (s, _) = api.send(Method::GET, path, None).await;
        assert_eq!(s, StatusCode::UNAUTHORIZED, "{path}");
    }
    let (s, body) = api.send(Method::GET, "/api/auth/demo-accounts", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(body.as_array().unwrap().len(), 2);
    assert_eq!(body[0]["username"], "admin");
    // 改ざんしたトークンは通らない
    let mut forged = api.clone();
    forged.token = Some("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.xxxx".into());
    let (s, _) = forged.send(Method::GET, "/api/items", None).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);
}

#[sqlx::test(migrations = "./migrations")]
async fn unknown_api_is_404_and_health_is_open(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    let (s, _) = api.send(Method::GET, "/api/no-such-endpoint", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let anon = Api::anonymous(&pool).await;
    let (s, body) = anon.send(Method::GET, "/actuator/health", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(body["status"], "UP");
}

/// エラーは Java 版（Spring の ProblemDetail）と同じ形：title・status・detail・instance。type は省略
#[sqlx::test(migrations = "./migrations")]
async fn errors_are_problem_details_with_instance(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;

    let (s, body) = api.send(Method::GET, "/api/items/99999", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    assert_eq!(body["instance"], "/api/items/99999");
    assert_eq!(body["status"], 404);
    assert!(body.get("type").is_none());

    // 抽出器のエラー（数値でない ID・列挙型にない値・存在しない日付）も日本語の Problem Details（400）
    for path in [
        "/api/items/abc",
        "/api/partners?partnerType=FOO",
        "/api/inbound-orders?dateFrom=2026-13-40",
    ] {
        let (s, body) = api.send(Method::GET, path, None).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{path}");
        assert_eq!(body["title"], "入力エラー", "{path}");
        assert_eq!(
            detail(&body),
            "リクエストの形式が正しくありません",
            "{path}"
        );
        assert_eq!(body["instance"], path.split('?').next().unwrap(), "{path}");
    }

    // 入力チェックのエラーにも instance が付き、項目ごとのメッセージはそのまま
    let (s, body) = api
        .send(
            Method::POST,
            "/api/items",
            Some(json!({"code": "", "name": "", "unit": "", "safetyStock": 0})),
        )
        .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(body["instance"], "/api/items");
    assert!(body["errors"]["code"].is_string());
}

// ---------------------------------------------------------------- マスタ

db_test!(item_create_update_and_optimistic_lock, |api| {
    let created = api.post("/api/items", json!({"code": "T-1", "name": "商品", "janCode": "4901234567894", "unit": "個", "safetyStock": 5}), 201).await;
    assert_eq!(created["version"], 0);
    assert_eq!(created["active"], true);
    let item_id = id(&created);
    let updated = api
        .put(&format!("/api/items/{item_id}"), json!({"name": "改名", "janCode": "", "unit": "箱", "safetyStock": 7, "active": true, "version": 0}), 200)
        .await;
    assert_eq!(updated["version"], 1);
    assert_eq!(updated["name"], "改名");
    assert!(updated["janCode"].is_null());
    // 古い version での更新は 409
    let res = api
        .put(
            &format!("/api/items/{item_id}"),
            json!({"name": "別の人", "unit": "箱", "safetyStock": 7, "active": true, "version": 0}),
            409,
        )
        .await;
    assert!(detail(&res).contains("他のユーザーが先に更新しました"));
    // 存在しない ID は 404
    api.put(
        "/api/items/999999",
        json!({"name": "x", "unit": "個", "safetyStock": 0, "active": true, "version": 0}),
        404,
    )
    .await;
});

db_test!(item_duplicate_code_is_409, |api| {
    api.item("DUP-1").await;
    let res = api
        .post(
            "/api/items",
            json!({"code": "DUP-1", "name": "x", "unit": "個", "safetyStock": 0}),
            409,
        )
        .await;
    assert!(detail(&res).contains("DUP-1"));
});

db_test!(item_validation_returns_field_errors, |api| {
    let res = api.post("/api/items", json!({"code": "bad code!", "name": "", "janCode": "123", "unit": "", "safetyStock": -1}), 400).await;
    let e = &res["errors"];
    assert_eq!(e["code"], "商品コードは英数字とハイフンのみ使えます");
    assert_eq!(e["name"], "商品名は必須です");
    assert_eq!(e["janCode"], "JAN コードは 8 桁または 13 桁の数字です");
    assert_eq!(e["unit"], "単位は必須です");
    assert_eq!(e["safetyStock"], "安全在庫数は 0 以上です");
    assert_eq!(detail(&res), "入力内容を確認してください");
});

db_test!(item_search_and_operator_permissions, |api| {
    let all = api.get("/api/items?size=100").await;
    assert_eq!(all["total"], 8);
    let by_jan = api.get("/api/items?keyword=4901234567894").await;
    assert_eq!(by_jan["total"], 1);
    assert_eq!(by_jan["content"][0]["code"], "ITM-0001");
    let by_name = api
        .get("/api/items?keyword=%E3%83%9C%E3%83%BC%E3%83%AB%E3%83%9A%E3%83%B3")
        .await;
    assert_eq!(by_name["total"], 1);
    // 作業者は参照できるが登録・更新はできない
    let op = api.operator().await;
    assert_eq!(op.get("/api/items").await["total"], 8);
    op.post(
        "/api/items",
        json!({"code": "X-1", "name": "x", "unit": "個", "safetyStock": 0}),
        403,
    )
    .await;
    op.put(
        "/api/items/1",
        json!({"name": "x", "unit": "個", "safetyStock": 0, "active": true, "version": 0}),
        403,
    )
    .await;
    let (s, _) = api.send(Method::GET, "/api/items/999999", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
});

db_test!(location_filter_create_and_deactivate, |api| {
    let zones = api.get("/api/locations/zones").await;
    assert!(zones.as_array().unwrap().iter().any(|z| z == "冷蔵"));
    let cold = api.get("/api/locations?zone=%E5%86%B7%E8%94%B5").await;
    assert_eq!(cold["total"], 1);
    let loc = api
        .post(
            "/api/locations",
            json!({"code": "N-01-01", "zone": "N", "description": ""}),
            201,
        )
        .await;
    assert!(loc["description"].is_null());
    let updated = api
        .put(
            &format!("/api/locations/{}", id(&loc)),
            json!({"zone": "N", "active": false, "version": 0}),
            200,
        )
        .await;
    assert_eq!(updated["active"], false);
    assert_eq!(api.get("/api/locations?active=false").await["total"], 1);
    api.post(
        "/api/locations",
        json!({"code": "N-01-01", "zone": "N"}),
        409,
    )
    .await;
});

db_test!(partner_filter_and_validation, |api| {
    assert_eq!(
        api.get("/api/partners?partnerType=SUPPLIER").await["total"],
        3
    );
    assert_eq!(
        api.get("/api/partners?partnerType=CUSTOMER").await["total"],
        2
    );
    // 区分なしは 400
    let res = api
        .post(
            "/api/partners",
            json!({"code": "P-1", "name": "取引先"}),
            400,
        )
        .await;
    assert_eq!(res["errors"]["partnerType"], "区分は必須です");
    let ok = api.post("/api/partners", json!({"code": "P-1", "name": "取引先", "partnerType": "SUPPLIER", "phone": "03-1234-5678"}), 201).await;
    assert_eq!(ok["partnerType"], "SUPPLIER");
    let bad = api
        .post(
            "/api/partners",
            json!({"code": "P-2", "name": "取引先", "partnerType": "SUPPLIER", "phone": "abc"}),
            400,
        )
        .await;
    assert_eq!(bad["errors"]["phone"], "電話番号は数字とハイフンのみです");
});

// ---------------------------------------------------------------- 入荷

async fn inbound_order(api: &Api, item: i64, qty: i64) -> Value {
    api.post(
        "/api/inbound-orders",
        json!({"supplierId": api.partner("SUP-001").await, "scheduledDate": "2026-12-10", "lines": [{"itemId": item, "plannedQty": qty}]}),
        201,
    )
    .await
}

fn receive_body(order: &Value, qty: i64, location: i64) -> Value {
    json!({"lines": [{"lineId": order["lines"][0]["id"], "receivedQty": qty, "locationId": location}]})
}

db_test!(inbound_receive_increases_stock_and_history, |api| {
    let item = api.item("T-IN-1").await;
    let loc = api.location("T-IN-A", "T").await;
    let order = inbound_order(&api, item, 10).await;
    assert_eq!(order["status"], "PLANNED");
    let no = order["orderNo"].as_str().unwrap();
    assert!(no.starts_with("IN-") && no.len() == "IN-20261211-00001".len());
    let done = api
        .post(
            &format!("/api/inbound-orders/{}/receive", id(&order)),
            receive_body(&order, 8, loc),
            200,
        )
        .await;
    assert_eq!(done["status"], "COMPLETED");
    assert_eq!(done["receivedBy"], "admin");
    assert_eq!(done["lines"][0]["receivedQty"], 8);
    assert_eq!(done["lines"][0]["locationCode"], "T-IN-A");
    assert_eq!(api.quantity(item).await, 8);
    let history = api
        .get(&format!("/api/inventory/transactions?keyword={no}"))
        .await;
    assert_eq!(history["content"][0]["txType"], "INBOUND");
    assert_eq!(history["content"][0]["quantityChange"], 8);
    assert_eq!(history["content"][0]["quantityAfter"], 8);
});

db_test!(inbound_twice_to_same_location_accumulates, |api| {
    let item = api.item("T-IN-2").await;
    let loc = api.location("T-IN-B", "T").await;
    api.stock(item, loc, 5).await;
    api.stock(item, loc, 7).await;
    let rows = api.inventory_rows(item).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["quantity"], 12);
});

db_test!(inbound_cannot_be_received_twice_or_after_cancel, |api| {
    let item = api.item("T-IN-3").await;
    let loc = api.location("T-IN-C", "T").await;
    let order = inbound_order(&api, item, 5).await;
    let path = format!("/api/inbound-orders/{}/receive", id(&order));
    api.post(&path, receive_body(&order, 5, loc), 200).await;
    api.post(&path, receive_body(&order, 5, loc), 409).await;
    assert_eq!(api.quantity(item).await, 5);
    let order2 = inbound_order(&api, item, 5).await;
    let cancelled = api
        .act(&format!("/api/inbound-orders/{}/cancel", id(&order2)), 200)
        .await;
    assert_eq!(cancelled["status"], "CANCELLED");
    api.post(
        &format!("/api/inbound-orders/{}/receive", id(&order2)),
        receive_body(&order2, 5, loc),
        409,
    )
    .await;
    api.act(&format!("/api/inbound-orders/{}/cancel", id(&order2)), 409)
        .await;
});

#[sqlx::test(migrations = "./migrations")]
async fn inbound_concurrent_receive_adds_stock_once(_o: PgPoolOptions, copts: PgConnectOptions) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    let item = api.item("T-IN-4").await;
    let loc = api.location("T-IN-D", "T").await;
    let order = inbound_order(&api, item, 10).await;
    let path = format!("/api/inbound-orders/{}/receive", id(&order));
    let body = receive_body(&order, 10, loc);
    let (a, b) = tokio::join!(
        api.send(Method::POST, &path, Some(body.clone())),
        api.send(Method::POST, &path, Some(body.clone()))
    );
    let mut statuses = [a.0.as_u16(), b.0.as_u16()];
    statuses.sort_unstable();
    assert_eq!(statuses, [200, 409]);
    assert_eq!(api.quantity(item).await, 10);
}

db_test!(inbound_validation_rules, |api| {
    let item = api.item("T-IN-5").await;
    let order = inbound_order(&api, item, 5).await;
    let path = format!("/api/inbound-orders/{}/receive", id(&order));
    // 数量が 1 以上なのにロケーションがない
    let res = api
        .post(
            &path,
            json!({"lines": [{"lineId": order["lines"][0]["id"], "receivedQty": 3}]}),
            400,
        )
        .await;
    assert!(detail(&res).contains("ロケーションを指定してください"));
    // 明細が足りない
    api.post(
        &path,
        json!({"lines": [{"lineId": 999999, "receivedQty": 0}]}),
        400,
    )
    .await;
    // 仕入先に出荷先を指定 / 同じ商品の重複
    let cus = api.partner("CUS-001").await;
    api.post("/api/inbound-orders", json!({"supplierId": cus, "scheduledDate": "2026-12-10", "lines": [{"itemId": item, "plannedQty": 1}]}), 400).await;
    let sup = api.partner("SUP-001").await;
    let dup = api
        .post("/api/inbound-orders", json!({"supplierId": sup, "scheduledDate": "2026-12-10", "lines": [{"itemId": item, "plannedQty": 1}, {"itemId": item, "plannedQty": 2}]}), 400)
        .await;
    assert!(detail(&dup).contains("同じ商品"));
    // 明細なし
    let empty = api
        .post(
            "/api/inbound-orders",
            json!({"supplierId": sup, "scheduledDate": "2026-12-10", "lines": []}),
            400,
        )
        .await;
    assert_eq!(empty["errors"]["lines"], "明細を 1 行以上入力してください");
    // 予定数量 0
    let zero = api.post("/api/inbound-orders", json!({"supplierId": sup, "scheduledDate": "2026-12-10", "lines": [{"itemId": item, "plannedQty": 0}]}), 400).await;
    assert_eq!(
        zero["errors"]["lines[0].plannedQty"],
        "予定数量は 1 以上です"
    );
});

db_test!(inbound_operator_can_receive_but_not_create, |api| {
    let item = api.item("T-IN-6").await;
    let loc = api.location("T-IN-E", "T").await;
    let order = inbound_order(&api, item, 4).await;
    let op = api.operator().await;
    op.post("/api/inbound-orders", json!({"supplierId": api.partner("SUP-001").await, "scheduledDate": "2026-12-10", "lines": [{"itemId": item, "plannedQty": 1}]}), 403).await;
    let done = op
        .post(
            &format!("/api/inbound-orders/{}/receive", id(&order)),
            receive_body(&order, 4, loc),
            200,
        )
        .await;
    assert_eq!(done["receivedBy"], "operator");
    op.act(&format!("/api/inbound-orders/{}/cancel", id(&order)), 403)
        .await;
});

db_test!(inbound_search_by_status, |api| {
    let item = api.item("T-IN-7").await;
    let loc = api.location("T-IN-F", "T").await;
    let a = inbound_order(&api, item, 1).await;
    let _b = inbound_order(&api, item, 1).await;
    api.post(
        &format!("/api/inbound-orders/{}/receive", id(&a)),
        receive_body(&a, 1, loc),
        200,
    )
    .await;
    assert_eq!(
        api.get("/api/inbound-orders?status=COMPLETED").await["total"],
        1
    );
    assert_eq!(
        api.get("/api/inbound-orders?status=PLANNED").await["total"],
        1
    );
    let list = api
        .get("/api/inbound-orders?dateFrom=2026-12-10&dateTo=2026-12-10")
        .await;
    assert_eq!(list["total"], 2);
    assert_eq!(list["content"][0]["totalPlannedQty"], 1);
});

// ---------------------------------------------------------------- 出荷

db_test!(
    outbound_allocate_and_ship_reduces_stock_with_history,
    |api| {
        let item = api.item("T-OUT-1").await;
        let loc = api.location("T-OUT-A", "T").await;
        api.stock(item, loc, 10).await;
        let order = api.outbound(&[(item, 4)]).await;
        assert_eq!(order["status"], "ORDERED");
        assert!(order["orderNo"].as_str().unwrap().starts_with("OUT-"));
        let path = format!("/api/outbound-orders/{}", id(&order));
        let allocated = api.act(&format!("{path}/allocate"), 200).await;
        assert_eq!(allocated["status"], "ALLOCATED");
        assert_eq!(allocated["picks"][0]["qty"], 4);
        let rows = api.inventory_rows(item).await;
        assert_eq!(total(&rows, "quantity"), 10);
        assert_eq!(total(&rows, "allocatedQty"), 4);
        assert_eq!(total(&rows, "availableQty"), 6);
        let shipped = api.act(&format!("{path}/ship"), 200).await;
        assert_eq!(shipped["status"], "SHIPPED");
        assert_eq!(shipped["shippedBy"], "admin");
        let rows = api.inventory_rows(item).await;
        assert_eq!(total(&rows, "quantity"), 6);
        assert_eq!(total(&rows, "allocatedQty"), 0);
        let no = order["orderNo"].as_str().unwrap();
        let history = api
            .get(&format!("/api/inventory/transactions?keyword={no}"))
            .await;
        assert_eq!(history["content"][0]["txType"], "OUTBOUND");
        assert_eq!(history["content"][0]["quantityChange"], -4);
        assert_eq!(history["content"][0]["quantityAfter"], 6);
    }
);

db_test!(outbound_allocates_across_locations_in_code_order, |api| {
    let item = api.item("T-OUT-2").await;
    let b = api.location("T-OUT-B", "T").await;
    let a = api.location("T-OUT-A", "T").await; // 後で作るが棚番は A の方が若い
    api.stock(item, b, 5).await;
    api.stock(item, a, 3).await;
    let order = api.outbound(&[(item, 6)]).await;
    let allocated = api
        .act(
            &format!("/api/outbound-orders/{}/allocate", id(&order)),
            200,
        )
        .await;
    let picks = allocated["picks"].as_array().unwrap();
    assert_eq!(picks[0]["locationCode"], "T-OUT-A");
    let qtys: Vec<i64> = picks.iter().map(|p| p["qty"].as_i64().unwrap()).collect();
    assert_eq!(qtys, [3, 3]);
});

db_test!(outbound_shortage_allocates_nothing, |api| {
    let enough = api.item("T-OUT-3A").await;
    let short = api.item("T-OUT-3B").await;
    let loc = api.location("T-OUT-C", "T").await;
    api.stock(enough, loc, 10).await;
    api.stock(short, loc, 2).await;
    let order = api.outbound(&[(enough, 5), (short, 3)]).await;
    let res = api
        .act(
            &format!("/api/outbound-orders/{}/allocate", id(&order)),
            409,
        )
        .await;
    assert!(detail(&res).contains("必要 3／引当可能 2"), "{res}");
    assert_eq!(total(&api.inventory_rows(enough).await, "allocatedQty"), 0);
    assert_eq!(
        api.get(&format!("/api/outbound-orders/{}", id(&order)))
            .await["status"],
        "ORDERED"
    );
});

db_test!(
    outbound_cannot_use_stock_allocated_to_another_order,
    |api| {
        let item = api.item("T-OUT-4").await;
        let loc = api.location("T-OUT-D", "T").await;
        api.stock(item, loc, 10).await;
        let first = api.outbound(&[(item, 6)]).await;
        api.act(
            &format!("/api/outbound-orders/{}/allocate", id(&first)),
            200,
        )
        .await;
        let second = api.outbound(&[(item, 5)]).await;
        let res = api
            .act(
                &format!("/api/outbound-orders/{}/allocate", id(&second)),
                409,
            )
            .await;
        assert!(detail(&res).contains("必要 5／引当可能 4"), "{res}");
    }
);

db_test!(outbound_cancel_releases_allocation, |api| {
    let item = api.item("T-OUT-5").await;
    let loc = api.location("T-OUT-E", "T").await;
    api.stock(item, loc, 10).await;
    let order = api.outbound(&[(item, 7)]).await;
    let path = format!("/api/outbound-orders/{}", id(&order));
    api.act(&format!("{path}/allocate"), 200).await;
    let cancelled = api.act(&format!("{path}/cancel"), 200).await;
    assert_eq!(cancelled["status"], "CANCELLED");
    assert_eq!(total(&api.inventory_rows(item).await, "allocatedQty"), 0);
    assert_eq!(cancelled["picks"].as_array().unwrap().len(), 0);
    api.act(&format!("{path}/ship"), 409).await;
    api.act(&format!("{path}/cancel"), 409).await;
});

/// 複数の出荷指示を同時に引当し、それぞれの結果（ok / conflict）を返す。HTTP と同じ業務処理を別々のトランザクションで動かす。
async fn allocate_concurrently(pool: &sqlx::PgPool, ids: Vec<i64>) -> Vec<&'static str> {
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(ids.len()));
    let mut tasks = Vec::new();
    for order_id in ids {
        let pool = pool.clone();
        let barrier = barrier.clone();
        tasks.push(tokio::spawn(async move {
            let mut tx = pool.begin().await.unwrap();
            barrier.wait().await;
            match wms::routes::outbound::allocate_order(&mut tx, order_id, "admin").await {
                Ok(_) => {
                    tx.commit().await.unwrap();
                    "ok"
                }
                Err(wms::error::AppError::Conflict(_)) => "conflict",
                Err(e) => panic!("想定外のエラー: {e}"),
            }
        }));
    }
    let mut results = Vec::new();
    for t in tasks {
        results.push(t.await.unwrap());
    }
    results
}

#[sqlx::test(migrations = "./migrations")]
async fn outbound_concurrent_allocation_never_exceeds_stock(
    _o: PgPoolOptions,
    copts: PgConnectOptions,
) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    let item = api.item("T-OUT-6").await;
    let loc = api.location("T-OUT-F", "T").await;
    api.stock(item, loc, 10).await;
    // 7 個ずつの出荷指示を 2 つ → 合計 14 > 在庫 10 なので片方だけ成功するはず
    let a = id(&api.outbound(&[(item, 7)]).await);
    let b = id(&api.outbound(&[(item, 7)]).await);
    let mut results = allocate_concurrently(&pool, vec![a, b]).await;
    results.sort_unstable();
    assert_eq!(results, ["conflict", "ok"]);
    let rows = api.inventory_rows(item).await;
    assert_eq!(total(&rows, "allocatedQty"), 7);
    assert_eq!(total(&rows, "availableQty"), 3);
}

#[sqlx::test(migrations = "./migrations")]
async fn outbound_many_concurrent_allocations_stay_within_stock(
    _o: PgPoolOptions,
    copts: PgConnectOptions,
) {
    let pool = common::pool(copts).await;
    let api = Api::admin(&pool).await;
    let item = api.item("T-OUT-7").await;
    let loc = api.location("T-OUT-G", "T").await;
    api.stock(item, loc, 10).await;
    // 3 個ずつの出荷指示を 5 つ（合計 15）→ 成功は 3 つ（9 個）まで
    let mut ids = Vec::new();
    for _ in 0..5 {
        ids.push(id(&api.outbound(&[(item, 3)]).await));
    }
    let results = allocate_concurrently(&pool, ids).await;
    assert_eq!(results.iter().filter(|r| **r == "ok").count(), 3);
    assert_eq!(total(&api.inventory_rows(item).await, "allocatedQty"), 9);
}

db_test!(outbound_validation_and_permissions, |api| {
    let item = api.item("T-OUT-8").await;
    // 出荷先に仕入先を指定
    api.post("/api/outbound-orders", json!({"customerId": api.partner("SUP-001").await, "scheduledDate": "2026-12-11", "lines": [{"itemId": item, "orderedQty": 1}]}), 400).await;
    let loc = api.location("T-OUT-H", "T").await;
    api.stock(item, loc, 5).await;
    let order = api.outbound(&[(item, 2)]).await;
    let op = api.operator().await;
    op.post("/api/outbound-orders", json!({"customerId": api.partner("CUS-001").await, "scheduledDate": "2026-12-11", "lines": [{"itemId": item, "orderedQty": 1}]}), 403).await;
    let path = format!("/api/outbound-orders/{}", id(&order));
    op.act(&format!("{path}/allocate"), 200).await;
    let shipped = op.act(&format!("{path}/ship"), 200).await;
    assert_eq!(shipped["shippedBy"], "operator");
    op.act(&format!("{path}/cancel"), 403).await;
});

db_test!(available_quantity_per_item, |api| {
    let item = api.item("T-OUT-9A").await;
    let none = api.item("T-OUT-9B").await;
    api.stock(item, api.location("T-OUT-I", "T").await, 8).await;
    let res = api
        .get(&format!("/api/inventory/available?itemIds={item},{none}"))
        .await;
    assert_eq!(res[item.to_string()], 8);
    assert_eq!(res[none.to_string()], 0);
});

// ---------------------------------------------------------------- 棚卸

async fn start_stocktake(api: &Api, zone: Option<&str>, expected: u16) -> Value {
    let body = zone.map_or(json!({}), |z| json!({"zone": z}));
    api.post("/api/stocktakes", body, expected).await
}

fn line_id_of(stocktake: &Value, item: i64) -> i64 {
    stocktake["lines"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["itemId"] == item)
        .unwrap()["id"]
        .as_i64()
        .unwrap()
}

async fn save_count(api: &Api, stocktake: i64, line: i64, qty: i64, expected: u16) -> Value {
    api.put(
        &format!("/api/stocktakes/{stocktake}/counts"),
        json!({"lines": [{"lineId": line, "countedQty": qty}]}),
        expected,
    )
    .await
}

db_test!(
    stocktake_complete_adjusts_stock_and_records_variance,
    |api| {
        let a = api.item("T-ST-1A").await;
        let b = api.item("T-ST-1B").await;
        api.stock(a, api.location("T-ST-A1", "ZA").await, 10).await;
        api.stock(b, api.location("T-ST-A2", "ZA").await, 5).await;
        let st = start_stocktake(&api, Some("ZA"), 201).await;
        let sid = id(&st);
        assert_eq!(st["status"], "IN_PROGRESS");
        assert!(st["stocktakeNo"].as_str().unwrap().starts_with("ST-"));
        assert_eq!(st["lines"].as_array().unwrap().len(), 2);
        assert_eq!(
            st["lines"]
                .as_array()
                .unwrap()
                .iter()
                .find(|l| l["itemId"] == a)
                .unwrap()["bookQty"],
            10
        );
        // A だけ入力して確定 → 未入力があるので 400
        save_count(&api, sid, line_id_of(&st, a), 8, 200).await;
        let res = api
            .act(&format!("/api/stocktakes/{sid}/complete"), 400)
            .await;
        assert!(detail(&res).contains("未入力の明細が 1 件"));
        save_count(&api, sid, line_id_of(&st, b), 5, 200).await;
        let done = api
            .act(&format!("/api/stocktakes/{sid}/complete"), 200)
            .await;
        assert_eq!(done["status"], "COMPLETED");
        assert_eq!(api.quantity(a).await, 8);
        assert_eq!(api.quantity(b).await, 5);
        let no = st["stocktakeNo"].as_str().unwrap();
        let history = api
            .get(&format!("/api/inventory/transactions?keyword={no}"))
            .await;
        assert_eq!(history["total"], 1); // 差異のない B は履歴なし
        assert_eq!(history["content"][0]["txType"], "ADJUST");
        assert_eq!(history["content"][0]["quantityChange"], -2);
        let list = api.get("/api/stocktakes?status=COMPLETED").await;
        assert_eq!(list["content"][0]["diffCount"], 1);
    }
);

db_test!(stocktake_freezes_zone_until_cancelled, |api| {
    let item = api.item("T-ST-2").await;
    let loc = api.location("T-ST-B1", "ZB").await;
    api.stock(item, loc, 10).await;
    let allocated = id(&api.outbound(&[(item, 3)]).await);
    api.act(&format!("/api/outbound-orders/{allocated}/allocate"), 200)
        .await;
    let sid = id(&start_stocktake(&api, Some("ZB"), 201).await);
    // 出荷できない
    let ship = api
        .act(&format!("/api/outbound-orders/{allocated}/ship"), 409)
        .await;
    assert!(detail(&ship).contains("棚卸中"));
    // 新しい引当もできない（棚卸中の在庫は引当可能数に入らない）
    let new_order = id(&api.outbound(&[(item, 1)]).await);
    let alloc = api
        .act(&format!("/api/outbound-orders/{new_order}/allocate"), 409)
        .await;
    assert!(detail(&alloc).contains("引当可能 0"), "{alloc}");
    // 入庫もできない
    let inbound = inbound_order(&api, item, 1).await;
    let recv = api
        .post(
            &format!("/api/inbound-orders/{}/receive", id(&inbound)),
            receive_body(&inbound, 1, loc),
            400,
        )
        .await;
    assert!(detail(&recv).contains("棚卸中のため入庫できません"));
    // 取消すると出荷できる
    api.act(&format!("/api/stocktakes/{sid}/cancel"), 200).await;
    api.act(&format!("/api/outbound-orders/{allocated}/ship"), 200)
        .await;
    assert_eq!(api.quantity(item).await, 7);
});

db_test!(stocktake_cannot_complete_below_allocated_qty, |api| {
    let item = api.item("T-ST-3").await;
    api.stock(item, api.location("T-ST-C1", "ZC").await, 10)
        .await;
    let order = id(&api.outbound(&[(item, 6)]).await);
    api.act(&format!("/api/outbound-orders/{order}/allocate"), 200)
        .await;
    let st = start_stocktake(&api, Some("ZC"), 201).await;
    let sid = id(&st);
    save_count(&api, sid, line_id_of(&st, item), 4, 200).await;
    let res = api
        .act(&format!("/api/stocktakes/{sid}/complete"), 409)
        .await;
    assert!(detail(&res).contains("実数 4、引当済 6"), "{res}");
    assert_eq!(api.quantity(item).await, 10);
    api.act(&format!("/api/stocktakes/{sid}/cancel"), 200).await;
});

db_test!(stocktake_overlap_is_rejected, |api| {
    api.stock(
        api.item("T-ST-4").await,
        api.location("T-ST-D1", "ZD").await,
        1,
    )
    .await;
    let sid = id(&start_stocktake(&api, Some("ZD"), 201).await);
    let res = start_stocktake(&api, Some("ZD"), 409).await;
    assert!(detail(&res).contains("棚卸中のものがあります"));
    start_stocktake(&api, None, 409).await; // 全エリアも重なる
    api.act(&format!("/api/stocktakes/{sid}/cancel"), 200).await;
});

db_test!(stocktake_empty_or_unknown_zone_is_rejected, |api| {
    api.location("T-ST-E1", "ZE").await;
    let res = start_stocktake(&api, Some("ZE"), 400).await;
    assert!(detail(&res).contains("在庫がありません"));
    start_stocktake(&api, Some("NO-SUCH-ZONE"), 400).await;
});

db_test!(
    stocktake_operator_can_count_but_not_start_or_complete,
    |api| {
        let item = api.item("T-ST-5").await;
        api.stock(item, api.location("T-ST-F1", "ZF").await, 3)
            .await;
        let op = api.operator().await;
        op.post("/api/stocktakes", json!({"zone": "ZF"}), 403).await;
        let st = start_stocktake(&api, Some("ZF"), 201).await;
        let sid = id(&st);
        let saved = save_count(&op, sid, line_id_of(&st, item), 3, 200).await;
        assert_eq!(saved["lines"][0]["countedBy"], "operator");
        op.act(&format!("/api/stocktakes/{sid}/complete"), 403)
            .await;
        api.act(&format!("/api/stocktakes/{sid}/complete"), 200)
            .await;
        // 数え直しで未入力に戻すことはできるが、確定済みは変更できない
        save_count(&api, sid, line_id_of(&st, item), 3, 409).await;
    }
);

// ---------------------------------------------------------------- 3D 倉庫ビュー

db_test!(scene_since_id_returns_events_oldest_first, |api| {
    let loc = api.location("T-WH-A", "ZW1").await;
    let item = api.item("T-WH-1").await;
    let before = api.get("/api/warehouse/scene").await;
    let since = before["latestTxId"].as_i64().unwrap();
    let waiting_before = before["outboundWaitingCount"].as_i64().unwrap();
    api.stock(item, loc, 20).await;
    let order = id(&api.outbound(&[(item, 7)]).await);
    api.act(&format!("/api/outbound-orders/{order}/allocate"), 200)
        .await;
    let scene = api
        .get(&format!("/api/warehouse/scene?sinceId={since}"))
        .await;
    assert!(scene["latestTxId"].as_i64().unwrap() > since);
    let stock: Vec<&Value> = scene["stock"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|s| s["locationId"] == loc)
        .collect();
    assert_eq!(stock[0]["quantity"], 20);
    assert_eq!(stock[0]["allocatedQty"], 7);
    // 引当済みの出荷指示は「出荷待ち」として数えられる
    assert_eq!(
        scene["outboundWaitingCount"].as_i64().unwrap(),
        waiting_before + 1
    );
    api.act(&format!("/api/outbound-orders/{order}/ship"), 200)
        .await;
    let after = api
        .get(&format!("/api/warehouse/scene?sinceId={since}"))
        .await;
    let events: Vec<&Value> = after["events"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["locationId"] == loc)
        .collect();
    assert_eq!(events[0]["txType"], "INBOUND");
    assert_eq!(events[1]["txType"], "OUTBOUND");
    assert_eq!(events[0]["quantityChange"], 20);
    assert_eq!(events[1]["quantityChange"], -7);
    // 最新 ID を渡すと、新しい履歴はない
    let latest = after["latestTxId"].as_i64().unwrap();
    let none = api
        .get(&format!("/api/warehouse/scene?sinceId={latest}"))
        .await;
    assert!(none["events"].as_array().unwrap().is_empty());
});

db_test!(scene_without_since_id_returns_active_stocktakes, |api| {
    api.stock(
        api.item("T-WH-2").await,
        api.location("T-WH-B", "ZW2").await,
        5,
    )
    .await;
    start_stocktake(&api, Some("ZW2"), 201).await;
    let scene = api.get("/api/warehouse/scene").await;
    assert!(scene["events"].as_array().unwrap().is_empty());
    let st = scene["stocktakes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["zone"] == "ZW2")
        .unwrap();
    assert_eq!(st["lineCount"], 1);
    assert_eq!(st["countedCount"], 0);
    assert!(
        scene["locations"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["zone"] == "ZW2")
    );
});

db_test!(scene_recent_returns_requested_count, |api| {
    let item = api.item("T-WH-3").await;
    let loc = api.location("T-WH-C", "ZW3").await;
    api.stock(item, loc, 3).await;
    api.stock(item, loc, 4).await;
    let scene = api.get("/api/warehouse/scene?recent=2").await;
    let events = scene["events"].as_array().unwrap();
    assert_eq!(events.len(), 2);
    assert_eq!(events[1]["id"], scene["latestTxId"]);
});

// ---------------------------------------------------------------- ダッシュボード

db_test!(
    dashboard_counts_today_in_jst_and_seven_day_movements,
    |api| {
        let before = api.get("/api/dashboard").await;
        let jst_today = chrono::Utc::now()
            .with_timezone(&chrono::FixedOffset::east_opt(9 * 3600).unwrap())
            .date_naive()
            .to_string();
        assert_eq!(before["today"], jst_today.as_str());
        assert_eq!(before["movements"].as_array().unwrap().len(), 7);
        assert_eq!(before["movements"][6]["date"], jst_today.as_str());
        let in_before = before["movements"][6]["inboundQty"].as_i64().unwrap();
        let out_before = before["movements"][6]["outboundQty"].as_i64().unwrap();
        let item = api.item("T-DB-1").await;
        api.stock(item, api.location("T-DB-A", "ZD1").await, 12)
            .await;
        let order = id(&api.outbound(&[(item, 5)]).await);
        api.act(&format!("/api/outbound-orders/{order}/allocate"), 200)
            .await;
        api.act(&format!("/api/outbound-orders/{order}/ship"), 200)
            .await;
        let after = api.get("/api/dashboard").await;
        assert_eq!(
            after["movements"][6]["inboundQty"].as_i64().unwrap(),
            in_before + 12
        );
        assert_eq!(
            after["movements"][6]["outboundQty"].as_i64().unwrap(),
            out_before + 5
        );
    }
);

db_test!(dashboard_low_stock_alert, |api| {
    let item = api
        .post(
            "/api/items",
            json!({"code": "T-LOW-1", "name": "安全在庫テスト", "unit": "個", "safetyStock": 10}),
            201,
        )
        .await;
    api.stock(id(&item), api.location("T-DB-B", "ZD2").await, 3)
        .await;
    let res = api.get("/api/dashboard").await;
    let low = res["lowStock"]
        .as_array()
        .unwrap()
        .iter()
        .find(|l| l["itemCode"] == "T-LOW-1")
        .expect("在庫アラートに出る");
    assert_eq!(low["availableQty"], 3);
    assert!(res["lowStockCount"].as_i64().unwrap() >= 1);
});
