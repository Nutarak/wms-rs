//! 環境変数から読む設定。名前と既定値は Java 版（Spring Boot）に合わせている。

use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub jwt_secret: String,
    pub jwt_ttl_secs: i64,
    pub port: u16,
    pub time_zone: String,
    pub demo_users: bool,
    pub demo_master_data: bool,
    pub demo_data: bool,
    pub demo_reset_on_startup: bool,
    pub static_dir: String,
}

/// 開発用の既定値。本番では必ず環境変数 JWT_SECRET で上書きすること（32 バイト以上）
const DEV_JWT_SECRET: &str = "dev-only-secret-change-me-0123456789abcdef";

fn flag(name: &str, default: bool) -> bool {
    match env::var(name) {
        Ok(v) => matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes"),
        Err(_) => default,
    }
}

/// Neon などが発行する接続文字列を整える。
/// `psql 'postgresql://...'` のようにコマンドごと貼り付けられても、前後の空白・改行・引用符・`psql ` を取り除いて使う。
pub fn clean_database_url(raw: &str) -> String {
    let s: String = raw.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    let s = s.trim_start_matches(|c: char| !c.is_ascii_lowercase());
    let s = s.strip_prefix("psql").map(str::trim_start).unwrap_or(s);
    let s = s.trim_start_matches(['"', '\'']);
    let s = s.trim_end_matches(|c: char| c == '"' || c == '\'' || c.is_whitespace());
    s.to_string()
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let database_url = match env::var("DATABASE_URL") {
            Ok(v) => clean_database_url(&v),
            Err(_) => format!(
                "postgres://{}:{}@{}",
                env::var("DB_USER").unwrap_or_else(|_| "wms".into()),
                env::var("DB_PASSWORD").unwrap_or_else(|_| "wms".into()),
                env::var("DB_HOST").unwrap_or_else(|_| "localhost:5433/wms".into()),
            ),
        };
        if !(database_url.starts_with("postgres://") || database_url.starts_with("postgresql://")) {
            let head: String = database_url.chars().take(12).collect();
            return Err(format!(
                "DATABASE_URL の形式が違います（postgresql:// で始まる接続文字列を設定してください）。先頭: {head}..."
            ));
        }
        let jwt_secret = env::var("JWT_SECRET").unwrap_or_else(|_| DEV_JWT_SECRET.into());
        if jwt_secret.len() < 32 {
            return Err("JWT_SECRET は 32 バイト以上にしてください".into());
        }
        Ok(Self {
            database_url,
            jwt_secret,
            jwt_ttl_secs: 8 * 3600,
            port: env::var("PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(8080),
            time_zone: env::var("APP_TIME_ZONE").unwrap_or_else(|_| "Asia/Tokyo".into()),
            demo_users: flag("DEMO_USERS_ENABLED", true),
            demo_master_data: flag("DEMO_MASTER_DATA", true),
            demo_data: flag("DEMO_DATA_ENABLED", true),
            demo_reset_on_startup: flag("DEMO_DATA_RESET_ON_STARTUP", false),
            static_dir: env::var("STATIC_DIR").unwrap_or_else(|_| "static".into()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::clean_database_url;

    #[test]
    fn cleans_pasted_psql_command() {
        assert_eq!(
            clean_database_url("psql 'postgresql://u:p@h/db?sslmode=require'\n"),
            "postgresql://u:p@h/db?sslmode=require"
        );
        assert_eq!(
            clean_database_url("  \"postgres://u:p@h/db\"  "),
            "postgres://u:p@h/db"
        );
        assert_eq!(
            clean_database_url("postgresql://u:p@h/db"),
            "postgresql://u:p@h/db"
        );
    }
}
