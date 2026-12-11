//! テスト共通の道具。API を HTTP と同じ経路（ルーター）で呼ぶ。

#![allow(dead_code)]

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{Value, json};
use sqlx::PgPool;
use tower::ServiceExt;
use wms::config::Config;
use wms::{AppState, app, auth, demo};

/// 接続時に日本時間を設定した接続プール（本番と同じ。sqlx::test が作った DB につなぐ）
pub async fn pool(copts: sqlx::postgres::PgConnectOptions) -> PgPool {
    sqlx::postgres::PgPoolOptions::new()
        .max_connections(10)
        .after_connect(|conn, _meta| {
            Box::pin(async move {
                sqlx::query("SELECT set_config('TimeZone', 'Asia/Tokyo', false)")
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect_with(copts)
        .await
        .unwrap()
}

pub fn test_config() -> Config {
    Config {
        database_url: String::new(),
        jwt_secret: "test-secret-0123456789abcdef-0123456789".into(),
        jwt_ttl_secs: 3600,
        port: 0,
        time_zone: "Asia/Tokyo".into(),
        demo_users: true,
        demo_master_data: true,
        demo_data: false,
        demo_reset_on_startup: false,
        static_dir: "/nonexistent-static-dir".into(),
    }
}

/// マスタ（商品・ロケーション・取引先）とデモユーザーが入った状態にする。業務データ（入荷・出荷）は空。
pub async fn prepare(pool: &PgPool) -> AppState {
    let mut conn = pool.acquire().await.unwrap();
    demo::apply_master_data(&mut conn).await.unwrap();
    drop(conn);
    auth::ensure_demo_users(pool).await.unwrap();
    AppState::new(pool.clone(), test_config())
}

/// ログイン済みの API クライアント
#[derive(Clone)]
pub struct Api {
    pub app: Router,
    pub token: Option<String>,
    pub pool: PgPool,
    pub state: AppState,
}

impl Api {
    pub async fn anonymous(pool: &PgPool) -> Self {
        let state = prepare(pool).await;
        Self {
            app: app(state.clone()),
            token: None,
            pool: pool.clone(),
            state,
        }
    }

    pub async fn admin(pool: &PgPool) -> Self {
        Self::login_as(pool, "admin", "admin123").await
    }

    pub async fn login_as(pool: &PgPool, user: &str, password: &str) -> Self {
        let mut api = Self::anonymous(pool).await;
        let (status, body) = api
            .send(
                Method::POST,
                "/api/auth/login",
                Some(json!({"username": user, "password": password})),
            )
            .await;
        assert_eq!(status, StatusCode::OK, "ログインできない: {body}");
        api.token = Some(body["token"].as_str().unwrap().to_string());
        api
    }

    /// 同じ DB に、別のユーザーでログインしたクライアント
    pub async fn as_user(&self, user: &str, password: &str) -> Self {
        let mut other = self.clone();
        other.token = None;
        let (status, body) = other
            .send(
                Method::POST,
                "/api/auth/login",
                Some(json!({"username": user, "password": password})),
            )
            .await;
        assert_eq!(status, StatusCode::OK);
        other.token = Some(body["token"].as_str().unwrap().to_string());
        other
    }

    pub async fn operator(&self) -> Self {
        self.as_user("operator", "operator123").await
    }

    pub async fn send(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(path);
        if let Some(t) = &self.token {
            req = req.header("authorization", format!("Bearer {t}"));
        }
        let req = match body {
            Some(b) => req
                .header("content-type", "application/json")
                .body(Body::from(b.to_string()))
                .unwrap(),
            None => req
                .header("content-type", "application/json")
                .body(Body::empty())
                .unwrap(),
        };
        let res = self.app.clone().oneshot(req).await.unwrap();
        let status = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, value)
    }

    pub async fn get(&self, path: &str) -> Value {
        let (status, body) = self.send(Method::GET, path, None).await;
        assert_eq!(status, StatusCode::OK, "GET {path}: {body}");
        body
    }

    pub async fn post(&self, path: &str, body: Value, expected: u16) -> Value {
        let (status, res) = self.send(Method::POST, path, Some(body)).await;
        assert_eq!(status.as_u16(), expected, "POST {path}: {res}");
        res
    }

    /// 本文なしの POST（引当・出荷確定・取消など）
    pub async fn act(&self, path: &str, expected: u16) -> Value {
        let (status, res) = self.send(Method::POST, path, None).await;
        assert_eq!(status.as_u16(), expected, "POST {path}: {res}");
        res
    }

    pub async fn put(&self, path: &str, body: Value, expected: u16) -> Value {
        let (status, res) = self.send(Method::PUT, path, Some(body)).await;
        assert_eq!(status.as_u16(), expected, "PUT {path}: {res}");
        res
    }

    // ---- テストデータ ----

    pub async fn partner(&self, code: &str) -> i64 {
        self.get(&format!("/api/partners?keyword={code}")).await["content"][0]["id"]
            .as_i64()
            .unwrap()
    }

    pub async fn item(&self, code: &str) -> i64 {
        self.post(
            "/api/items",
            json!({"code": code, "name": "テスト商品", "unit": "個", "safetyStock": 0}),
            201,
        )
        .await["id"]
            .as_i64()
            .unwrap()
    }

    pub async fn location(&self, code: &str, zone: &str) -> i64 {
        self.post("/api/locations", json!({"code": code, "zone": zone}), 201)
            .await["id"]
            .as_i64()
            .unwrap()
    }

    /// 入荷予定を作って確定し、在庫を qty 個作る
    pub async fn stock(&self, item: i64, location: i64, qty: i64) {
        let order = self
            .post(
                "/api/inbound-orders",
                json!({"supplierId": self.partner("SUP-001").await, "scheduledDate": "2026-12-10",
                       "lines": [{"itemId": item, "plannedQty": qty}]}),
                201,
            )
            .await;
        let line_id = order["lines"][0]["id"].as_i64().unwrap();
        self.post(
            &format!("/api/inbound-orders/{}/receive", order["id"]),
            json!({"lines": [{"lineId": line_id, "receivedQty": qty, "locationId": location}]}),
            200,
        )
        .await;
    }

    /// 出荷指示を作る
    pub async fn outbound(&self, lines: &[(i64, i64)]) -> Value {
        let lines: Vec<Value> = lines
            .iter()
            .map(|(i, q)| json!({"itemId": i, "orderedQty": q}))
            .collect();
        self.post(
            "/api/outbound-orders",
            json!({"customerId": self.partner("CUS-001").await, "scheduledDate": "2026-12-11", "lines": lines}),
            201,
        )
        .await
    }

    /// 商品の在庫行（ロケーションごと）
    pub async fn inventory_rows(&self, item: i64) -> Vec<Value> {
        let code = self.get(&format!("/api/items/{item}")).await["code"]
            .as_str()
            .unwrap()
            .to_string();
        self.get(&format!("/api/inventory?keyword={code}")).await["content"]
            .as_array()
            .unwrap()
            .clone()
    }

    pub async fn quantity(&self, item: i64) -> i64 {
        total(&self.inventory_rows(item).await, "quantity")
    }
}

pub fn total(rows: &[Value], field: &str) -> i64 {
    rows.iter().map(|r| r[field].as_i64().unwrap()).sum()
}

pub fn id(v: &Value) -> i64 {
    v["id"].as_i64().unwrap()
}
