-- 棚卸（ヘッダー）
CREATE SEQUENCE stocktake_no_seq;

CREATE TABLE stocktakes (
    id              BIGSERIAL    PRIMARY KEY,
    stocktake_no    VARCHAR(30)  NOT NULL UNIQUE,
    zone            VARCHAR(30),
    status          VARCHAR(20)  NOT NULL DEFAULT 'IN_PROGRESS'
                                 CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
    note            VARCHAR(500),
    created_by      VARCHAR(50)  NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    completed_by    VARCHAR(50),
    completed_at    TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE  stocktakes        IS '棚卸';
COMMENT ON COLUMN stocktakes.zone   IS '対象エリア。NULL は全エリア';
COMMENT ON COLUMN stocktakes.status IS 'IN_PROGRESS: 棚卸中（対象ロケーションは入出庫停止）/ COMPLETED: 確定 / CANCELLED: 取消';

-- 棚卸明細（開始時点の在庫を帳簿数として記録し、実数を入力する）
CREATE TABLE stocktake_lines (
    id            BIGSERIAL PRIMARY KEY,
    stocktake_id  BIGINT    NOT NULL REFERENCES stocktakes (id),
    item_id       BIGINT    NOT NULL REFERENCES items (id),
    location_id   BIGINT    NOT NULL REFERENCES locations (id),
    book_qty      INTEGER   NOT NULL CHECK (book_qty >= 0),
    counted_qty   INTEGER   CHECK (counted_qty >= 0),
    counted_by    VARCHAR(50),
    counted_at    TIMESTAMPTZ,
    UNIQUE (stocktake_id, item_id, location_id)
);
COMMENT ON TABLE  stocktake_lines             IS '棚卸明細';
COMMENT ON COLUMN stocktake_lines.book_qty    IS '帳簿数（棚卸開始時点の在庫数）';
COMMENT ON COLUMN stocktake_lines.counted_qty IS '実数（実際に数えた数）。NULL は未入力';
