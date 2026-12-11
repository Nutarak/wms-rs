//! デモ用の業務データ（入荷・出荷・棚卸）を作る。
//!
//! データは画面から操作したときと同じ業務ロジックを通して作るので、在庫数・在庫履歴・状態の整合性が取れている。
//! そのうえで日時と伝票番号の日付を過去の日付に書き換え、「起動した日から見て直近 10 日間に業務があった倉庫」に見せる。
//! 全体を 1 つのトランザクションで実行し、途中で失敗したら何も残さない。
//!
//! 公開デモ環境では DEMO_DATA_RESET_ON_STARTUP=true にして、起動のたびにマスタと業務データを作り直す
//! （誰でも管理者でログインして操作できるため。ユーザーは消さない）。

use crate::error::{AppError, AppResult};
use crate::routes::{inbound, outbound, stocktake};
use chrono::{DateTime, Duration, FixedOffset, NaiveDate, NaiveTime, TimeZone, Utc};
use sqlx::{PgConnection, PgPool};

const MASTER_DATA: &str = include_str!("../seed/demo_master_data.sql");

/// 入荷予定／出荷指示の最終状態
#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    /// 入荷予定 / 出荷指示のまま
    Open,
    /// 引当済（出荷のみ）
    Allocated,
    /// 入荷済 / 出荷済
    Done,
    Cancelled,
}

struct InLine {
    item: &'static str,
    planned: i32,
    received: i32,
    location: Option<&'static str>,
}

struct OutLine {
    item: &'static str,
    qty: i32,
}

fn line(item: &'static str, qty: i32, location: Option<&'static str>) -> InLine {
    InLine {
        item,
        planned: qty,
        received: qty,
        location,
    }
}

fn short(item: &'static str, planned: i32, received: i32, location: &'static str) -> InLine {
    InLine {
        item,
        planned,
        received,
        location: Some(location),
    }
}

fn out(item: &'static str, qty: i32) -> OutLine {
    OutLine { item, qty }
}

/// 入荷データが 1 件もないときだけ作る（初回起動）
pub async fn seed_if_empty(pool: &PgPool) -> AppResult<()> {
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM inbound_orders)")
        .fetch_one(pool)
        .await?;
    if exists {
        return Ok(());
    }
    let mut tx = pool.begin().await?;
    let today: NaiveDate = sqlx::query_scalar("SELECT current_date")
        .fetch_one(&mut *tx)
        .await?;
    Seeder { today }.seed(&mut tx).await?;
    tx.commit().await?;
    tracing::info!("デモ用の業務データを作成しました（基準日 {today}）");
    Ok(())
}

/// マスタ・業務データをすべて消して、デモ用のマスタと業務データを作り直す
pub async fn reset_and_seed(pool: &PgPool, with_master: bool) -> AppResult<()> {
    let mut tx = pool.begin().await?;
    let today: NaiveDate = sqlx::query_scalar("SELECT current_date")
        .fetch_one(&mut *tx)
        .await?;
    sqlx::query(
        "TRUNCATE inbound_orders, inbound_order_lines, outbound_orders, outbound_order_lines,
           outbound_allocations, stocktakes, stocktake_lines, inventory, inventory_transactions,
           items, locations, partners
         RESTART IDENTITY CASCADE",
    )
    .execute(&mut *tx)
    .await?;
    sqlx::query("ALTER SEQUENCE inbound_order_no_seq RESTART")
        .execute(&mut *tx)
        .await?;
    sqlx::query("ALTER SEQUENCE outbound_order_no_seq RESTART")
        .execute(&mut *tx)
        .await?;
    sqlx::query("ALTER SEQUENCE stocktake_no_seq RESTART")
        .execute(&mut *tx)
        .await?;
    if with_master {
        apply_master_data(&mut tx).await?;
    }
    Seeder { today }.seed(&mut tx).await?;
    tx.commit().await?;
    tracing::info!("デモデータをリセットしました（基準日 {today}）");
    Ok(())
}

/// デモ用のマスタ（商品・ロケーション・取引先）を、なければ作る
pub async fn apply_master_data(conn: &mut PgConnection) -> AppResult<()> {
    sqlx::raw_sql(MASTER_DATA).execute(conn).await?;
    Ok(())
}

struct Seeder {
    today: NaiveDate,
}

const JST_SECS: i32 = 9 * 3600;

impl Seeder {
    /// シナリオ本体。日付は「今日から何日前か」で書く
    async fn seed(&self, c: &mut PgConnection) -> AppResult<()> {
        // ---- 10〜9 日前：在庫の積み上げ（グラフの 7 日間より前） ----
        self.inbound(
            c,
            -10,
            "SUP-001",
            Some("09:30"),
            "admin",
            "operator",
            Status::Done,
            vec![
                line("ITM-0001", 120, Some("A-01-01")),
                line("ITM-0002", 60, Some("A-01-02")),
                line("ITM-0007", 60, Some("A-01-02")),
            ],
        )
        .await?;
        self.inbound(
            c,
            -10,
            "SUP-002",
            Some("14:00"),
            "admin",
            "operator",
            Status::Done,
            vec![
                line("ITM-0003", 80, Some("A-02-01")),
                line("ITM-0004", 100, Some("B-01-01")),
                line("ITM-0006", 50, Some("A-02-01")),
            ],
        )
        .await?;
        self.inbound(
            c,
            -9,
            "SUP-003",
            Some("10:15"),
            "admin",
            "operator",
            Status::Done,
            vec![
                line("ITM-0005", 200, Some("B-01-02")),
                line("ITM-0008", 30, Some("A-02-01")),
            ],
        )
        .await?;

        // ---- 直近 7 日間 ----
        self.inbound(
            c,
            -6,
            "SUP-001",
            Some("09:40"),
            "admin",
            "operator",
            Status::Done,
            vec![line("ITM-0002", 30, Some("A-01-02"))],
        )
        .await?;
        self.outbound(
            c,
            -6,
            "CUS-001",
            Some("15:20"),
            Status::Done,
            vec![out("ITM-0007", 10)],
        )
        .await?;
        self.inbound(
            c,
            -5,
            "SUP-003",
            Some("10:05"),
            "admin",
            "operator",
            Status::Done,
            vec![line("ITM-0007", 20, Some("A-01-02"))],
        )
        .await?;
        self.outbound(
            c,
            -5,
            "CUS-001",
            Some("14:30"),
            Status::Done,
            vec![out("ITM-0001", 30), out("ITM-0002", 20)],
        )
        .await?;
        self.outbound(
            c,
            -4,
            "CUS-002",
            Some("11:10"),
            Status::Done,
            vec![
                out("ITM-0003", 25),
                out("ITM-0004", 40),
                out("ITM-0006", 15),
            ],
        )
        .await?;
        self.outbound(
            c,
            -4,
            "CUS-001",
            Some("16:00"),
            Status::Done,
            vec![out("ITM-0007", 20), out("ITM-0008", 10)],
        )
        .await?;
        // 予定 60 に対して 54 しか届かなかった（欠品 6）
        self.inbound(
            c,
            -3,
            "SUP-001",
            Some("09:20"),
            "admin",
            "admin",
            Status::Done,
            vec![short("ITM-0001", 60, 54, "A-01-01")],
        )
        .await?;
        // エリア B の棚卸：コピー用紙が 2 箱少なかった
        self.stocktake(
            c,
            -3,
            "B",
            "11:00",
            "17:30",
            "月末前の定期棚卸（エリア B）",
            &[("ITM-0004", -2)],
        )
        .await?;
        self.outbound(
            c,
            -3,
            "CUS-002",
            Some("18:00"),
            Status::Done,
            vec![out("ITM-0005", 80)],
        )
        .await?;
        self.inbound(
            c,
            -2,
            "SUP-002",
            Some("10:30"),
            "admin",
            "operator",
            Status::Done,
            vec![line("ITM-0003", 40, Some("A-02-01"))],
        )
        .await?;
        self.outbound(
            c,
            -2,
            "CUS-001",
            Some("15:45"),
            Status::Done,
            vec![out("ITM-0001", 50), out("ITM-0002", 25)],
        )
        .await?;
        self.inbound(
            c,
            -1,
            "SUP-003",
            Some("09:50"),
            "admin",
            "operator",
            Status::Done,
            vec![line("ITM-0005", 60, Some("B-01-02"))],
        )
        .await?;
        self.inbound(
            c,
            -1,
            "SUP-003",
            Some("11:00"),
            "admin",
            "",
            Status::Cancelled,
            vec![line("ITM-0008", 20, None)],
        )
        .await?;
        self.outbound(
            c,
            -1,
            "CUS-002",
            Some("14:10"),
            Status::Done,
            vec![
                out("ITM-0006", 20),
                out("ITM-0004", 30),
                out("ITM-0003", 30),
            ],
        )
        .await?;
        self.outbound(
            c,
            -1,
            "CUS-001",
            Some("16:40"),
            Status::Done,
            vec![out("ITM-0008", 15)],
        )
        .await?;

        // ---- 今日（時刻は書き換えない＝起動した時刻） ----
        self.inbound(
            c,
            0,
            "SUP-001",
            None,
            "admin",
            "operator",
            Status::Done,
            vec![line("ITM-0002", 40, Some("C-01-01"))],
        )
        .await?;
        self.outbound(
            c,
            0,
            "CUS-001",
            None,
            Status::Done,
            vec![out("ITM-0001", 40)],
        )
        .await?;
        self.outbound(
            c,
            0,
            "CUS-002",
            None,
            Status::Allocated,
            vec![out("ITM-0004", 10), out("ITM-0003", 20)],
        )
        .await?;
        self.outbound(
            c,
            0,
            "CUS-001",
            None,
            Status::Open,
            vec![out("ITM-0007", 15), out("ITM-0001", 30)],
        )
        .await?;
        self.outbound(
            c,
            0,
            "CUS-002",
            None,
            Status::Open,
            vec![out("ITM-0005", 50)],
        )
        .await?;
        // 予定日を過ぎている（ダッシュボードの「遅延」）
        self.inbound_planned(c, -1, -2, "SUP-001", vec![line("ITM-0007", 30, None)])
            .await?;
        self.outbound_open(c, -1, -2, "CUS-001", vec![out("ITM-0002", 10)])
            .await?;
        // 今日・明日の入荷予定
        self.inbound_planned(
            c,
            0,
            -1,
            "SUP-002",
            vec![line("ITM-0006", 60, None), line("ITM-0003", 50, None)],
        )
        .await?;
        self.inbound_planned(c, 0, -1, "SUP-003", vec![line("ITM-0008", 40, None)])
            .await?;
        self.inbound_planned(c, 1, -1, "SUP-002", vec![line("ITM-0004", 100, None)])
            .await?;
        self.outbound_open(c, 1, -1, "CUS-002", vec![out("ITM-0006", 10)])
            .await?;
        Ok(())
    }

    /// 入荷：day 日に登録して（状態によっては）その日のうちに入荷確定・取消する
    #[allow(clippy::too_many_arguments)]
    async fn inbound(
        &self,
        c: &mut PgConnection,
        day: i64,
        supplier: &str,
        time: Option<&str>,
        created_by: &str,
        received_by: &str,
        status: Status,
        lines: Vec<InLine>,
    ) -> AppResult<()> {
        let req = inbound::CreateRequest {
            supplier_id: Some(partner_id(c, supplier).await?),
            scheduled_date: Some(self.date(day)),
            note: None,
            lines: Some(self.in_line_requests(c, &lines).await?),
        };
        let order = inbound::create_order(c, &req, created_by).await?;
        let id = order.header.id;
        if status == Status::Done {
            let mut receive = Vec::new();
            for (i, l) in lines.iter().enumerate() {
                receive.push(inbound::ReceiveLine {
                    line_id: Some(order.lines[i].id),
                    received_qty: Some(l.received),
                    location_id: match l.location {
                        Some(code) => Some(location_id(c, code).await?),
                        None => None,
                    },
                });
            }
            inbound::receive_order(
                c,
                id,
                &inbound::ReceiveRequest {
                    lines: Some(receive),
                },
                received_by,
            )
            .await?;
        } else if status == Status::Cancelled {
            inbound::cancel_order(c, id).await?;
        }
        if let Some(time) = time {
            let created = at(self.today, day, time) - Duration::hours(1);
            let done = at(self.today, day, time);
            let new_no = redate(&order.header.order_no, created);
            sqlx::query(
                "UPDATE inbound_orders SET order_no = $2, created_at = $3, updated_at = $4,
                   received_at = CASE WHEN received_at IS NULL THEN NULL ELSE $4 END
                 WHERE id = $1",
            )
            .bind(id)
            .bind(&new_no)
            .bind(created)
            .bind(done)
            .execute(&mut *c)
            .await?;
            retag_transactions(c, &order.header.order_no, &new_no, done).await?;
        }
        Ok(())
    }

    /// まだ入荷していない入荷予定（scheduled が予定日、created_day に登録）
    async fn inbound_planned(
        &self,
        c: &mut PgConnection,
        scheduled: i64,
        created_day: i64,
        supplier: &str,
        lines: Vec<InLine>,
    ) -> AppResult<()> {
        let req = inbound::CreateRequest {
            supplier_id: Some(partner_id(c, supplier).await?),
            scheduled_date: Some(self.date(scheduled)),
            note: None,
            lines: Some(self.in_line_requests(c, &lines).await?),
        };
        let order = inbound::create_order(c, &req, "admin").await?;
        let created = at(self.today, created_day, "16:30");
        sqlx::query("UPDATE inbound_orders SET order_no = $2, created_at = $3, updated_at = $3 WHERE id = $1")
            .bind(order.header.id)
            .bind(redate(&order.header.order_no, created))
            .bind(created)
            .execute(c)
            .await?;
        Ok(())
    }

    /// 出荷：day 日に登録して、状態に応じて引当・出荷確定・取消まで進める
    async fn outbound(
        &self,
        c: &mut PgConnection,
        day: i64,
        customer: &str,
        time: Option<&str>,
        status: Status,
        lines: Vec<OutLine>,
    ) -> AppResult<()> {
        let order = self.create_outbound(c, day, customer, &lines).await?;
        let id = order.header.id;
        if status == Status::Allocated || status == Status::Done {
            outbound::allocate_order(c, id, "operator").await?;
        }
        if status == Status::Done {
            outbound::ship_order(c, id, "operator").await?;
        }
        if status == Status::Cancelled {
            outbound::cancel_order(c, id, "admin").await?;
        }
        if let Some(time) = time {
            let created = at(self.today, day, time) - Duration::hours(3);
            let allocated = at(self.today, day, time) - Duration::hours(1);
            let shipped = at(self.today, day, time);
            let new_no = redate(&order.header.order_no, created);
            sqlx::query(
                "UPDATE outbound_orders SET order_no = $2, created_at = $3, updated_at = $6,
                   allocated_at = CASE WHEN allocated_at IS NULL THEN NULL ELSE $4 END,
                   shipped_at   = CASE WHEN shipped_at   IS NULL THEN NULL ELSE $5 END
                 WHERE id = $1",
            )
            .bind(id)
            .bind(&new_no)
            .bind(created)
            .bind(allocated)
            .bind(shipped)
            .bind(shipped)
            .execute(&mut *c)
            .await?;
            retag_transactions(c, &order.header.order_no, &new_no, shipped).await?;
        }
        Ok(())
    }

    /// まだ引当していない出荷指示（scheduled が予定日、created_day に登録）
    async fn outbound_open(
        &self,
        c: &mut PgConnection,
        scheduled: i64,
        created_day: i64,
        customer: &str,
        lines: Vec<OutLine>,
    ) -> AppResult<()> {
        let order = self.create_outbound(c, scheduled, customer, &lines).await?;
        let created = at(self.today, created_day, "17:00");
        sqlx::query("UPDATE outbound_orders SET order_no = $2, created_at = $3, updated_at = $3 WHERE id = $1")
            .bind(order.header.id)
            .bind(redate(&order.header.order_no, created))
            .bind(created)
            .execute(c)
            .await?;
        Ok(())
    }

    async fn create_outbound(
        &self,
        c: &mut PgConnection,
        scheduled: i64,
        customer: &str,
        lines: &[OutLine],
    ) -> AppResult<outbound::Detail> {
        let mut reqs = Vec::new();
        for l in lines {
            reqs.push(outbound::LineRequest {
                item_id: Some(item_id(c, l.item).await?),
                ordered_qty: Some(l.qty),
            });
        }
        let req = outbound::CreateRequest {
            customer_id: Some(partner_id(c, customer).await?),
            scheduled_date: Some(self.date(scheduled)),
            note: None,
            lines: Some(reqs),
        };
        outbound::create_order(c, &req, "admin").await
    }

    /// 棚卸：zone の在庫を数え、diffs（商品コード → 差異）以外は帳簿どおりとして確定する
    #[allow(clippy::too_many_arguments)]
    async fn stocktake(
        &self,
        c: &mut PgConnection,
        day: i64,
        zone: &str,
        start: &str,
        end: &str,
        note: &str,
        diffs: &[(&str, i32)],
    ) -> AppResult<()> {
        let st = stocktake::create_stocktake(
            c,
            &stocktake::CreateRequest {
                zone: Some(zone.to_string()),
                note: Some(note.to_string()),
            },
            "admin",
        )
        .await?;
        let counts: Vec<stocktake::Count> = st
            .lines
            .iter()
            .map(|l| {
                let diff = diffs
                    .iter()
                    .find(|(code, _)| *code == l.item_code)
                    .map(|(_, d)| *d)
                    .unwrap_or(0);
                stocktake::Count {
                    line_id: Some(l.id),
                    counted_qty: Some(l.book_qty + diff),
                }
            })
            .collect();
        let id = st.header.id;
        stocktake::save_counts(
            c,
            id,
            &stocktake::CountsRequest {
                lines: Some(counts),
            },
            "operator",
        )
        .await?;
        stocktake::complete_stocktake(c, id, "admin").await?;
        let start_at = at(self.today, day, start);
        let end_at = at(self.today, day, end);
        let new_no = redate(&st.header.stocktake_no, start_at);
        sqlx::query("UPDATE stocktakes SET stocktake_no = $2, created_at = $3, completed_at = $4, updated_at = $4 WHERE id = $1")
            .bind(id)
            .bind(&new_no)
            .bind(start_at)
            .bind(end_at)
            .execute(&mut *c)
            .await?;
        sqlx::query("UPDATE stocktake_lines SET counted_at = $2 WHERE stocktake_id = $1")
            .bind(id)
            .bind(end_at - Duration::hours(1))
            .execute(&mut *c)
            .await?;
        retag_transactions(c, &st.header.stocktake_no, &new_no, end_at).await
    }

    fn date(&self, day: i64) -> NaiveDate {
        self.today + Duration::days(day)
    }

    async fn in_line_requests(
        &self,
        c: &mut PgConnection,
        lines: &[InLine],
    ) -> AppResult<Vec<inbound::LineRequest>> {
        let mut reqs = Vec::new();
        for l in lines {
            reqs.push(inbound::LineRequest {
                item_id: Some(item_id(c, l.item).await?),
                planned_qty: Some(l.planned),
            });
        }
        Ok(reqs)
    }
}

async fn item_id(c: &mut PgConnection, code: &str) -> AppResult<i64> {
    lookup(
        sqlx::query_scalar("SELECT id FROM items WHERE code = $1")
            .bind(code)
            .fetch_optional(c)
            .await?,
        code,
    )
}

async fn partner_id(c: &mut PgConnection, code: &str) -> AppResult<i64> {
    lookup(
        sqlx::query_scalar("SELECT id FROM partners WHERE code = $1")
            .bind(code)
            .fetch_optional(c)
            .await?,
        code,
    )
}

async fn location_id(c: &mut PgConnection, code: &str) -> AppResult<i64> {
    lookup(
        sqlx::query_scalar("SELECT id FROM locations WHERE code = $1")
            .bind(code)
            .fetch_optional(c)
            .await?,
        code,
    )
}

fn lookup(id: Option<i64>, code: &str) -> AppResult<i64> {
    id.ok_or_else(|| AppError::Internal(format!("デモデータのマスタがありません: {code}")))
}

/// 今日から day 日後（負なら前）の time（日本時間）
fn at(today: NaiveDate, day: i64, time: &str) -> DateTime<Utc> {
    let t = NaiveTime::parse_from_str(time, "%H:%M").expect("時刻の形式");
    let jst = FixedOffset::east_opt(JST_SECS).expect("offset");
    jst.from_local_datetime(&(today + Duration::days(day)).and_time(t))
        .unwrap()
        .with_timezone(&Utc)
}

/// 伝票番号の日付部分（IN-20261209-00001 の 20261209）を when の日付に置き換える
fn redate(no: &str, when: DateTime<Utc>) -> String {
    let jst = FixedOffset::east_opt(JST_SECS).expect("offset");
    let parts: Vec<&str> = no.split('-').collect();
    format!(
        "{}-{}-{}",
        parts[0],
        when.with_timezone(&jst).date_naive().format("%Y%m%d"),
        parts[2]
    )
}

/// 在庫履歴の伝票番号と日時を、書き換えた伝票に合わせる
async fn retag_transactions(
    c: &mut PgConnection,
    old_no: &str,
    new_no: &str,
    when: DateTime<Utc>,
) -> AppResult<()> {
    sqlx::query("UPDATE inventory_transactions SET ref_no = $1, created_at = $2 WHERE ref_no = $3")
        .bind(new_no)
        .bind(when)
        .bind(old_no)
        .execute(c)
        .await?;
    Ok(())
}
