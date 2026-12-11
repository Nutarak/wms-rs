-- 商品マスタ
CREATE TABLE items (
    id            BIGSERIAL    PRIMARY KEY,
    code          VARCHAR(30)  NOT NULL UNIQUE,
    name          VARCHAR(200) NOT NULL,
    jan_code      VARCHAR(13),
    unit          VARCHAR(20)  NOT NULL,
    safety_stock  INTEGER      NOT NULL DEFAULT 0 CHECK (safety_stock >= 0),
    active        BOOLEAN      NOT NULL DEFAULT TRUE,
    version       INTEGER      NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE  items              IS '商品マスタ';
COMMENT ON COLUMN items.jan_code     IS 'JAN コード（バーコード）';
COMMENT ON COLUMN items.safety_stock IS '安全在庫数。下回ると在庫アラート';
COMMENT ON COLUMN items.version      IS '楽観的ロック用';

-- ロケーションマスタ（棚番）
CREATE TABLE locations (
    id            BIGSERIAL    PRIMARY KEY,
    code          VARCHAR(30)  NOT NULL UNIQUE,
    zone          VARCHAR(30)  NOT NULL,
    description   VARCHAR(200),
    active        BOOLEAN      NOT NULL DEFAULT TRUE,
    version       INTEGER      NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE  locations      IS 'ロケーションマスタ';
COMMENT ON COLUMN locations.code IS '棚番（例：A-01-01）';
COMMENT ON COLUMN locations.zone IS 'エリア（例：A、冷蔵）';

-- 取引先マスタ
CREATE TABLE partners (
    id            BIGSERIAL    PRIMARY KEY,
    code          VARCHAR(30)  NOT NULL UNIQUE,
    name          VARCHAR(200) NOT NULL,
    partner_type  VARCHAR(20)  NOT NULL CHECK (partner_type IN ('SUPPLIER', 'CUSTOMER')),
    phone         VARCHAR(30),
    address       VARCHAR(300),
    active        BOOLEAN      NOT NULL DEFAULT TRUE,
    version       INTEGER      NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE  partners              IS '取引先マスタ';
COMMENT ON COLUMN partners.partner_type IS 'SUPPLIER: 仕入先 / CUSTOMER: 出荷先';
