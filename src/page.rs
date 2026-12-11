//! 一覧 API のページ指定と結果。page は 0 始まり。size は 1〜100 に丸める。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PageParams {
    #[serde(default)]
    pub page: i64,
    #[serde(default = "default_size")]
    pub size: i64,
}

fn default_size() -> i64 {
    20
}

impl PageParams {
    pub fn limit(&self) -> i64 {
        self.size.clamp(1, 100)
    }
    pub fn offset(&self) -> i64 {
        self.page.max(0).saturating_mul(self.limit())
    }
}

#[derive(Debug, Serialize)]
pub struct PageResult<T> {
    pub content: Vec<T>,
    pub total: i64,
}
