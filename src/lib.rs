//! 倉庫管理システム（WMS）のバックエンド。Java 版（Nutarak/wms）と同じ API・DB スキーマ・業務ルールを Rust で実装したもの。

/// 動的に組み立てた SQL を sqlx に渡すための印。
/// 使ってよいのは、ソースコード内の定数（検索条件の文字列など）だけを `format!` で繋ぐ場合に限る。
/// 画面やリクエストから来た値は必ず `.bind()` で渡し、SQL の文字列には入れない。
macro_rules! fmt_sql {
    ($($t:tt)*) => {
        sqlx::AssertSqlSafe(format!($($t)*))
    };
}

pub mod auth;
pub mod config;
pub mod demo;
pub mod error;
pub mod page;
pub mod routes;
pub mod spa;
pub mod validate;

use axum::Router;
use config::Config;
use sqlx::PgPool;
use std::sync::Arc;

/// すべてのハンドラが共有する状態
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub jwt: auth::Jwt,
    pub config: Arc<Config>,
    /// 存在しないユーザーでログインされたときの照合用ハッシュ
    pub dummy_hash: Arc<String>,
}

impl AppState {
    pub fn new(pool: PgPool, config: Config) -> Self {
        let jwt = auth::Jwt::new(&config.jwt_secret, config.jwt_ttl_secs);
        let dummy_hash = bcrypt::hash("not-a-real-password", 10).expect("bcrypt");
        Self {
            pool,
            jwt,
            config: Arc::new(config),
            dummy_hash: Arc::new(dummy_hash),
        }
    }
}

/// マイグレーション（migrations/ を実行ファイルに埋め込んでいる）
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// アプリ全体のルーター。API と、同じオリジンから配信する画面（static/）。
pub fn app(state: AppState) -> Router {
    let static_dir = state.config.static_dir.clone();
    Router::new()
        .merge(auth::routes())
        .merge(routes::api())
        .merge(spa::routes(&static_dir))
        .layer(axum::middleware::from_fn(error::problem_details))
        .with_state(state)
}
