-- 入荷予定（ヘッダー）
CREATE SEQUENCE inbound_order_no_seq;

CREATE TABLE inbound_orders (
    id              BIGSERIAL    PRIMARY KEY,
    order_no        VARCHAR(30)  NOT NULL UNIQUE,
    supplier_id     BIGINT       NOT NULL REFERENCES partners (id),
    scheduled_date  DATE         NOT NULL,
    status          VARCHAR(20)  NOT NULL DEFAULT 'PLANNED'
                                 CHECK (status IN ('PLANNED', 'COMPLETED', 'CANCELLED')),
    note            VARCHAR(500),
    created_by      VARCHAR(50)  NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    received_by     VARCHAR(50),
    received_at     TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX ix_inbound_orders_status_date ON inbound_orders (status, scheduled_date);
COMMENT ON TABLE  inbound_orders        IS '入荷予定';
COMMENT ON COLUMN inbound_orders.status IS 'PLANNED: 入荷予定 / COMPLETED: 入荷済 / CANCELLED: 取消';

-- 入荷予定明細
CREATE TABLE inbound_order_lines (
    id                BIGSERIAL PRIMARY KEY,
    inbound_order_id  BIGINT    NOT NULL REFERENCES inbound_orders (id),
    line_no           INTEGER   NOT NULL,
    item_id           BIGINT    NOT NULL REFERENCES items (id),
    planned_qty       INTEGER   NOT NULL CHECK (planned_qty > 0),
    received_qty      INTEGER   CHECK (received_qty >= 0),
    location_id       BIGINT    REFERENCES locations (id),
    UNIQUE (inbound_order_id, line_no),
    UNIQUE (inbound_order_id, item_id)
);
COMMENT ON TABLE  inbound_order_lines              IS '入荷予定明細';
COMMENT ON COLUMN inbound_order_lines.received_qty IS '実際に入荷した数量（入荷実績登録で確定）';
COMMENT ON COLUMN inbound_order_lines.location_id  IS '入庫したロケーション';

-- 在庫（商品 × ロケーションごとの数量）
CREATE TABLE inventory (
    id           BIGSERIAL   PRIMARY KEY,
    item_id      BIGINT      NOT NULL REFERENCES items (id),
    location_id  BIGINT      NOT NULL REFERENCES locations (id),
    quantity     INTEGER     NOT NULL CHECK (quantity >= 0),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (item_id, location_id)
);
COMMENT ON TABLE  inventory          IS '在庫';
COMMENT ON COLUMN inventory.quantity IS 'CHECK 制約でマイナス在庫を DB レベルでも防ぐ';

-- 在庫履歴（在庫の増減をすべて記録する）
CREATE TABLE inventory_transactions (
    id               BIGSERIAL   PRIMARY KEY,
    item_id          BIGINT      NOT NULL REFERENCES items (id),
    location_id      BIGINT      NOT NULL REFERENCES locations (id),
    tx_type          VARCHAR(20) NOT NULL CHECK (tx_type IN ('INBOUND', 'OUTBOUND', 'ADJUST')),
    quantity_change  INTEGER     NOT NULL,
    quantity_after   INTEGER     NOT NULL,
    ref_no           VARCHAR(30),
    created_by       VARCHAR(50) NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ix_inventory_tx_item ON inventory_transactions (item_id, created_at DESC);
COMMENT ON TABLE  inventory_transactions        IS '在庫履歴';
COMMENT ON COLUMN inventory_transactions.tx_type IS 'INBOUND: 入庫 / OUTBOUND: 出庫 / ADJUST: 棚卸調整';
COMMENT ON COLUMN inventory_transactions.ref_no  IS '元になった伝票番号（入荷番号など）';
