//! 業務 API。URL・JSON の形・業務ルールは Java 版と同じ。

pub mod dashboard;
pub mod inbound;
pub mod inventory;
pub mod items;
pub mod locations;
pub mod outbound;
pub mod partners;
pub mod stocktake;
pub mod warehouse;

use crate::AppState;
use axum::Router;

pub fn api() -> Router<AppState> {
    Router::new()
        .merge(items::routes())
        .merge(locations::routes())
        .merge(partners::routes())
        .merge(inbound::routes())
        .merge(outbound::routes())
        .merge(inventory::routes())
        .merge(stocktake::routes())
        .merge(warehouse::routes())
        .merge(dashboard::routes())
}
