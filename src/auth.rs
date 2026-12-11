//! 認証。POST /api/auth/login でユーザー名とパスワードを検証して JWT（HS256）を発行し、
//! 以降の API は Authorization: Bearer <JWT> を要求する。サーバー側にセッションは持たない。

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::validate::{Errors, Valid, Validate};
use axum::extract::{FromRequestParts, State};
use axum::http::header::AUTHORIZATION;
use axum::http::request::Parts;
use axum::{Json, Router, routing::get, routing::post};
use chrono::Utc;
use jsonwebtoken::{Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use sqlx::PgPool;

const ISSUER: &str = "wms";

/// JWT の中身
#[derive(Debug, Serialize, Deserialize)]
struct Claims {
    sub: String,
    roles: Vec<String>,
    iss: String,
    iat: i64,
    exp: i64,
}

/// JWT の署名鍵と有効期間
#[derive(Clone)]
pub struct Jwt {
    encoding: EncodingKey,
    decoding: DecodingKey,
    ttl_secs: i64,
}

impl Jwt {
    pub fn new(secret: &str, ttl_secs: i64) -> Self {
        Self {
            encoding: EncodingKey::from_secret(secret.as_bytes()).expect("JWT 署名鍵"),
            decoding: DecodingKey::from_secret(secret.as_bytes()).expect("JWT 検証鍵"),
            ttl_secs,
        }
    }

    pub fn issue(&self, user: &AppUser) -> AppResult<String> {
        let now = Utc::now().timestamp();
        let claims = Claims {
            sub: user.username.clone(),
            roles: vec![user.role.clone()],
            iss: ISSUER.into(),
            iat: now,
            exp: now + self.ttl_secs,
        };
        jsonwebtoken::encode(&Header::new(Algorithm::HS256), &claims, &self.encoding)
            .map_err(|e| AppError::Internal(format!("トークンを発行できません: {e}")))
    }

    fn verify(&self, token: &str) -> Option<Claims> {
        let mut v = Validation::new(Algorithm::HS256);
        v.set_issuer(&[ISSUER]);
        v.set_required_spec_claims(&["exp", "sub", "iss"]);
        jsonwebtoken::decode::<Claims>(token, &self.decoding, &v)
            .ok()
            .map(|d| d.claims)
    }
}

/// ログイン中のユーザー。ハンドラの引数に書くと、Bearer トークンの検証が行われる。
#[derive(Debug, Clone)]
pub struct AuthUser {
    pub username: String,
    roles: Vec<String>,
}

impl AuthUser {
    /// 管理者だけができる操作（マスタ登録、入荷予定・出荷指示・棚卸の登録など）
    pub fn require_admin(&self) -> AppResult<()> {
        if self.roles.iter().any(|r| r == "ADMIN") {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let unauthorized = || AppError::Unauthorized("認証が必要です。ログインしてください".into());
        let header = parts
            .headers
            .get(AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .ok_or_else(unauthorized)?;
        let token = header.strip_prefix("Bearer ").ok_or_else(unauthorized)?;
        let claims = state.jwt.verify(token).ok_or_else(unauthorized)?;
        Ok(AuthUser {
            username: claims.sub,
            roles: claims.roles,
        })
    }
}

/// users テーブルの 1 行
#[derive(Debug, sqlx::FromRow)]
pub struct AppUser {
    pub username: String,
    pub password_hash: String,
    pub display_name: String,
    pub role: String,
    pub enabled: bool,
}

/// デモ用アカウント。ログイン画面のワンクリックログインにも使う。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DemoAccount {
    pub username: &'static str,
    pub password: &'static str,
    pub display_name: &'static str,
    pub role: &'static str,
}

pub const DEMO_ACCOUNTS: [DemoAccount; 2] = [
    DemoAccount {
        username: "admin",
        password: "admin123",
        display_name: "管理者 太郎",
        role: "ADMIN",
    },
    DemoAccount {
        username: "operator",
        password: "operator123",
        display_name: "作業者 花子",
        role: "OPERATOR",
    },
];

/// デモ用ユーザーを作成する（存在しない場合のみ）。本番では DEMO_USERS_ENABLED=false にする。
pub async fn ensure_demo_users(pool: &PgPool) -> AppResult<()> {
    for a in &DEMO_ACCOUNTS {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM users WHERE username = $1)")
                .bind(a.username)
                .fetch_one(pool)
                .await?;
        if exists {
            continue;
        }
        let password = a.password.to_string();
        let hash = tokio::task::spawn_blocking(move || bcrypt::hash(password, 10))
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?
            .map_err(|e| AppError::Internal(e.to_string()))?;
        sqlx::query("INSERT INTO users (username, password_hash, display_name, role) VALUES ($1, $2, $3, $4)")
            .bind(a.username)
            .bind(hash)
            .bind(a.display_name)
            .bind(a.role)
            .execute(pool)
            .await?;
        tracing::info!("デモユーザーを作成しました: {}", a.username);
    }
    Ok(())
}

#[derive(Deserialize)]
struct LoginRequest {
    username: Option<String>,
    password: Option<String>,
}

impl Validate for LoginRequest {
    fn validate(&self) -> AppResult<()> {
        let mut e = Errors::new();
        e.not_blank("username", &self.username, "ユーザー名は必須です");
        e.not_blank("password", &self.password, "パスワードは必須です");
        e.finish()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UserInfo {
    username: String,
    display_name: String,
    role: String,
}

impl From<AppUser> for UserInfo {
    fn from(u: AppUser) -> Self {
        Self {
            username: u.username,
            display_name: u.display_name,
            role: u.role,
        }
    }
}

#[derive(Serialize)]
struct LoginResponse {
    token: String,
    user: UserInfo,
}

async fn find_user(pool: &PgPool, username: &str) -> AppResult<Option<AppUser>> {
    Ok(sqlx::query_as::<_, AppUser>(
        "SELECT username, password_hash, display_name, role, enabled FROM users WHERE username = $1",
    )
    .bind(username)
    .fetch_optional(pool)
    .await?)
}

/// ログイン。失敗時は 401。ユーザーがいない場合もパスワードの照合を行い、応答時間でユーザーの有無が分からないようにする。
async fn login(
    State(st): State<AppState>,
    Valid(req): Valid<LoginRequest>,
) -> AppResult<Json<LoginResponse>> {
    let username = req.username.unwrap_or_default();
    let password = req.password.unwrap_or_default();
    let user = find_user(&st.pool, &username).await?;
    // ユーザーがいないときも、ダミーのハッシュと照合する（必ず失敗する）
    let hash = user
        .as_ref()
        .map(|u| u.password_hash.clone())
        .unwrap_or_else(|| st.dummy_hash.to_string());
    let ok = tokio::task::spawn_blocking(move || bcrypt::verify(password, &hash).unwrap_or(false))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    match user {
        Some(u) if ok && u.enabled => {
            let token = st.jwt.issue(&u)?;
            Ok(Json(LoginResponse {
                token,
                user: u.into(),
            }))
        }
        _ => Err(AppError::Unauthorized(
            "ユーザー名またはパスワードが正しくありません".into(),
        )),
    }
}

async fn me(State(st): State<AppState>, user: AuthUser) -> AppResult<Json<UserInfo>> {
    let u = find_user(&st.pool, &user.username)
        .await?
        .ok_or_else(|| AppError::Unauthorized("ユーザーが見つかりません".into()))?;
    Ok(Json(u.into()))
}

/// ログイン画面に出すデモアカウント一覧（ログイン不要）。無効のときは空。
async fn demo_accounts(State(st): State<AppState>) -> Json<Vec<&'static DemoAccount>> {
    Json(if st.config.demo_users {
        DEMO_ACCOUNTS.iter().collect()
    } else {
        vec![]
    })
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/auth/login", post(login))
        .route("/api/auth/me", get(me))
        .route("/api/auth/demo-accounts", get(demo_accounts))
}
