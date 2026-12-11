use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use std::str::FromStr;
use wms::config::Config;
use wms::{AppState, MIGRATOR, app, auth, demo};

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();

    if let Err(e) = run().await {
        tracing::error!("起動できませんでした: {e}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::from_env()?;
    let options = PgConnectOptions::from_str(&config.database_url)?;
    // パスワードは出さずに接続先だけログに出す
    tracing::info!(
        "DB 接続先: {}:{}/{} (user={})",
        options.get_host(),
        options.get_port(),
        options.get_database().unwrap_or(""),
        options.get_username()
    );

    // 「今日」や伝票番号の日付を日本時間で扱う（DB サーバーが UTC でもずれない）
    let time_zone = config.time_zone.clone();
    let pool = PgPoolOptions::new()
        .max_connections(10)
        .after_connect(move |conn, _meta| {
            let tz = time_zone.clone();
            Box::pin(async move {
                sqlx::query("SELECT set_config('TimeZone', $1, false)")
                    .bind(tz)
                    .execute(conn)
                    .await?;
                Ok(())
            })
        })
        .connect_with(options)
        .await?;

    MIGRATOR.run(&pool).await?;
    if config.demo_master_data {
        let mut conn = pool.acquire().await?;
        demo::apply_master_data(&mut conn).await?;
    }
    if config.demo_users {
        auth::ensure_demo_users(&pool).await?;
    }
    if config.demo_data {
        let result = if config.demo_reset_on_startup {
            demo::reset_and_seed(&pool, config.demo_master_data).await
        } else {
            demo::seed_if_empty(&pool).await
        };
        result?;
    }

    let port = config.port;
    let state = AppState::new(pool, config);
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    tracing::info!("起動しました（ポート {port}）");
    axum::serve(listener, app(state))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = terminate => {} }
}
