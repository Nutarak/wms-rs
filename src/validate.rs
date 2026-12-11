//! 入力チェック。項目名は JSON のキー（camelCase）で返し、画面の項目の下にメッセージを出せるようにする。

use crate::error::AppError;
use axum::extract::{FromRequest, Request};
use serde::de::DeserializeOwned;

/// 項目ごとのエラーを集める。
#[derive(Default)]
pub struct Errors(Vec<(String, String)>);

impl Errors {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add(&mut self, field: &str, msg: &str) {
        self.0.push((field.to_string(), msg.to_string()));
    }

    /// 必須（null・空・空白のみは不可）
    pub fn not_blank(&mut self, field: &str, v: &Option<String>, msg: &str) {
        if v.as_deref().is_none_or(|s| s.trim().is_empty()) {
            self.add(field, msg);
        }
    }

    pub fn required<T>(&mut self, field: &str, v: &Option<T>, msg: &str) {
        if v.is_none() {
            self.add(field, msg);
        }
    }

    pub fn max_len(&mut self, field: &str, v: &Option<String>, max: usize, msg: &str) {
        if v.as_deref().is_some_and(|s| s.chars().count() > max) {
            self.add(field, msg);
        }
    }

    pub fn min(&mut self, field: &str, v: Option<i32>, min: i32, msg: &str) {
        if v.is_some_and(|n| n < min) {
            self.add(field, msg);
        }
    }

    /// 英数字とハイフンのみ（空は別のチェックで見る）
    pub fn code_chars(&mut self, field: &str, v: &Option<String>, msg: &str) {
        if let Some(s) = v.as_deref()
            && !s.is_empty()
            && !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        {
            self.add(field, msg);
        }
    }

    /// JAN コード：8 桁または 13 桁の数字（空は可）
    pub fn jan(&mut self, field: &str, v: &Option<String>) {
        if let Some(s) = v.as_deref() {
            let digits = s.chars().all(|c| c.is_ascii_digit());
            if !s.is_empty() && !(digits && (s.len() == 8 || s.len() == 13)) {
                self.add(field, "JAN コードは 8 桁または 13 桁の数字です");
            }
        }
    }

    /// 電話番号：数字とハイフンのみ
    pub fn phone(&mut self, field: &str, v: &Option<String>) {
        if let Some(s) = v.as_deref()
            && !s.chars().all(|c| c.is_ascii_digit() || c == '-')
        {
            self.add(field, "電話番号は数字とハイフンのみです");
        }
    }

    pub fn finish(self) -> Result<(), AppError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(AppError::Validation(self.0))
        }
    }
}

pub trait Validate {
    fn validate(&self) -> Result<(), AppError>;
}

/// JSON ボディを読み、入力チェックまで行う。形式が不正なときは 400（Problem Details）で返す。
pub struct Valid<T>(pub T);

impl<S, T> FromRequest<S> for Valid<T>
where
    S: Send + Sync,
    T: DeserializeOwned + Validate,
{
    type Rejection = AppError;

    async fn from_request(req: Request, state: &S) -> Result<Self, Self::Rejection> {
        let axum::Json(value) = axum::Json::<T>::from_request(req, state)
            .await
            .map_err(|_| AppError::bad_request("リクエストの形式が正しくありません"))?;
        value.validate()?;
        Ok(Valid(value))
    }
}

/// 空白だけの文字列は None にする（検索キーワードなど）
pub fn blank_to_none(s: Option<String>) -> Option<String> {
    s.map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}
