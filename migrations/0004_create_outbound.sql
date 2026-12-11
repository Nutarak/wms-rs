-- 在庫に「引当済数」を追加。引当可能数 = quantity - allocated_qty
ALTER TABLE inventory
    ADD COLUMN allocated_qty INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT ck_inventory_allocated CHECK (allocated_qty >= 0 AND allocated_qty <= quantity);
COMMENT ON COLUMN inventory.allocated_qty IS '出荷のために引当済みの数量（まだ出庫していない）';

-- 出荷指示（ヘッダー）
CREATE SEQUENCE outbound_order_no_seq;

CREATE TABLE outbound_orders (
    id              BIGSERIAL    PRIMARY KEY,
    order_no        VARCHAR(30)  NOT NULL UNIQUE,
    customer_id     BIGINT       NOT NULL REFERENCES partners (id),
    scheduled_date  DATE         NOT NULL,
    status          VARCHAR(20)  NOT NULL DEFAULT 'ORDERED'
                                 CHECK (status IN ('ORDERED', 'ALLOCATED', 'SHIPPED', 'CANCELLED')),
    note            VARCHAR(500),
    created_by      VARCHAR(50)  NOT NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    allocated_by    VARCHAR(50),
    allocated_at    TIMESTAMPTZ,
    shipped_by      VARCHAR(50),
    shipped_at      TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX ix_outbound_orders_status_date ON outbound_orders (status, scheduled_date);
COMMENT ON TABLE  outbound_orders        IS '出荷指示';
COMMENT ON COLUMN outbound_orders.status IS 'ORDERED: 出荷指示 / ALLOCATED: 引当済 / SHIPPED: 出荷済 / CANCELLED: 取消';

-- 出荷指示明細
CREATE TABLE outbound_order_lines (
    id                 BIGSERIAL PRIMARY KEY,
    outbound_order_id  BIGINT    NOT NULL REFERENCES outbound_orders (id),
    line_no            INTEGER   NOT NULL,
    item_id            BIGINT    NOT NULL REFERENCES items (id),
    ordered_qty        INTEGER   NOT NULL CHECK (ordered_qty > 0),
    UNIQUE (outbound_order_id, line_no),
    UNIQUE (outbound_order_id, item_id)
);
COMMENT ON TABLE outbound_order_lines IS '出荷指示明細';

-- 引当（どの明細の商品を、どのロケーションから何個出すか）＝ピッキングリストの元
CREATE TABLE outbound_allocations (
    id           BIGSERIAL PRIMARY KEY,
    line_id      BIGINT    NOT NULL REFERENCES outbound_order_lines (id),
    item_id      BIGINT    NOT NULL REFERENCES items (id),
    location_id  BIGINT    NOT NULL REFERENCES locations (id),
    qty          INTEGER   NOT NULL CHECK (qty > 0),
    UNIQUE (line_id, location_id)
);
COMMENT ON TABLE outbound_allocations IS '出荷引当（ピッキング指示）';
