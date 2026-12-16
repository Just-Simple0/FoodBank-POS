-- 001: 첫 스키마
-- 시각은 모두 timestamptz(UTC로 저장), 날짜 판단은 Asia/Seoul 기준.
-- legacy_* 컬럼은 예전 앱에서 옮긴 행을 원래 문서와 이어 주는 용도.
-- 마이그레이션 실행기가 파일 하나를 한 트랜잭션으로 감싼다.

CREATE TABLE users (
  id               bigserial PRIMARY KEY,
  tailscale_login  text UNIQUE,                       -- Tailscale-User-Login 헤더 값
  email            text,                              -- 예전 앱 계정 이메일(옮겨 온 데이터)
  display_name     text NOT NULL DEFAULT '',
  role             text NOT NULL DEFAULT 'staff' CHECK (role IN ('staff','manager')),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','disabled')),
  approved_by      bigint REFERENCES users(id),
  approved_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz,
  legacy_uid       text UNIQUE
);

CREATE TABLE devices (
  id           bigserial PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id),
  node_id      text NOT NULL,                         -- Tailscale 노드 StableID
  node_name    text NOT NULL DEFAULT '',
  os           text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','revoked')),  -- pending: 승인 대기 계정의 기기 또는 아직 자리가 없던 기기
  first_seen   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now(),
  revoked_by   bigint REFERENCES users(id),
  revoked_at   timestamptz,
  blocked      boolean NOT NULL DEFAULT false        -- 관리직이 해제한 기기: 다시 허용하기 전까지 자동 등록하지 않음
);
-- 해제되지 않은 기기 행은 노드마다 하나.
CREATE UNIQUE INDEX devices_live_node ON devices(node_id) WHERE status <> 'revoked';
CREATE INDEX devices_user ON devices(user_id, status);
CREATE INDEX devices_blocked_node ON devices(node_id) WHERE blocked;
-- 사용자당 active 3대 제한은 등록 트랜잭션에서 users 행을 SELECT ... FOR UPDATE로 잠근 뒤 개수 검사로 강제.

CREATE TABLE login_events (               -- 예전 앱의 로그인 이력
  id         bigserial PRIMARY KEY,
  user_id    bigint REFERENCES users(id),
  at         timestamptz NOT NULL,
  ip         text,
  providers  text[],
  legacy_id  text
);

CREATE TABLE customers (
  id               bigserial PRIMARY KEY,
  name             text NOT NULL,
  birth            date,
  gender           text CHECK (gender IN ('남','여')),
  status           text NOT NULL CHECK (status IN ('지원','중단','제외','사망')),
  region1          text NOT NULL DEFAULT '',          -- 행정동
  address          text NOT NULL DEFAULT '',
  phone_primary    text,                              -- 숫자만
  phone_secondary  text,
  user_type        text NOT NULL DEFAULT '',          -- 이용자구분(옛 type)
  category         text NOT NULL DEFAULT '',          -- 이용자분류
  note             text NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       text,
  legacy_id        text UNIQUE
);
CREATE INDEX customers_status_name ON customers(status, name);
CREATE INDEX customers_phone_primary ON customers(phone_primary);
CREATE INDEX customers_birth ON customers(birth);

CREATE TABLE products (
  id          bigserial PRIMARY KEY,
  name        text NOT NULL,
  category    text NOT NULL DEFAULT '',
  price       numeric(6,1) NOT NULL CHECK (price >= 0),  -- 점수
  barcode     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  legacy_id   text UNIQUE
);
-- 옛 데이터에 바코드 중복이 있을 수 있어 일단 일반 인덱스. 정리 후 UNIQUE로 바꾸기.
CREATE INDEX products_barcode ON products(barcode);

CREATE TABLE category_policies (
  category   text PRIMARY KEY,
  mode       text NOT NULL CHECK (mode IN ('category','price')),
  limit_qty  integer NOT NULL CHECK (limit_qty >= 0),
  active     boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE provisions (
  id                   bigserial PRIMARY KEY,
  customer_id          bigint REFERENCES customers(id) ON DELETE SET NULL,   -- 고객이 지워진 옛 기록은 NULL
  legacy_customer_id   text,
  customer_name        text NOT NULL DEFAULT '',          -- 제공 당시 스냅샷
  customer_birth       date,
  total                numeric(7,1) NOT NULL,
  provided_at          timestamptz NOT NULL,
  handled_by           text,
  lifelove             boolean NOT NULL DEFAULT false,
  quarter_key          text,                              -- YYYY-Qn (KST)
  updated_at           timestamptz,
  updated_by           text,
  legacy_id            text UNIQUE
);
CREATE INDEX provisions_customer_time ON provisions(customer_id, provided_at);
CREATE INDEX provisions_time ON provisions(provided_at);
CREATE INDEX provisions_lifelove ON provisions(quarter_key) WHERE lifelove;

CREATE TABLE provision_items (
  id                 bigserial PRIMARY KEY,
  provision_id       bigint NOT NULL REFERENCES provisions(id) ON DELETE CASCADE,
  product_id         bigint REFERENCES products(id) ON DELETE SET NULL,  -- 상품이 지워졌으면 NULL(기록은 이름·가격으로 남음)
  legacy_product_id  text,
  name               text NOT NULL,
  category           text NOT NULL DEFAULT '',
  price              numeric(6,1) NOT NULL,
  quantity           integer NOT NULL CHECK (quantity > 0)
);
CREATE INDEX provision_items_provision ON provision_items(provision_id);

CREATE TABLE provision_exchanges (
  id            bigserial PRIMARY KEY,
  provision_id  bigint NOT NULL REFERENCES provisions(id) ON DELETE CASCADE,
  at            timestamptz NOT NULL,
  by            text,
  from_items    jsonb NOT NULL,
  to_items      jsonb NOT NULL
);

CREATE TABLE visits (
  id                  bigserial PRIMARY KEY,
  customer_id         bigint REFERENCES customers(id) ON DELETE SET NULL,
  legacy_customer_id  text,
  visit_date          date NOT NULL,                        -- KST 기준 날짜
  period_key          text NOT NULL,                        -- 회계연도(3월 시작) 'YY-YY'
  created_at          timestamptz,
  created_by          text,
  source              text NOT NULL DEFAULT 'app'           -- app / legacy_visits / legacy_customer_map
);
CREATE UNIQUE INDEX visits_customer_day ON visits(customer_id, visit_date) WHERE customer_id IS NOT NULL;
CREATE INDEX visits_period_day ON visits(period_key, visit_date);

CREATE TABLE approvals (
  id              bigserial PRIMARY KEY,
  type            text NOT NULL,
  target_id       text,
  payload         jsonb,
  changes         jsonb,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by    text NOT NULL,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      text,
  decided_at      timestamptz,
  decision_note   text,
  applied_result  jsonb,
  legacy_id       text UNIQUE
);
CREATE INDEX approvals_status_time ON approvals(status, requested_at DESC);

CREATE TABLE audit_logs (
  id          bigserial PRIMARY KEY,
  type        text NOT NULL,
  actor       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  source      text NOT NULL DEFAULT 'app',     -- app / legacy_customerLogs / legacy_adminActions
  legacy_id   text
);
CREATE INDEX audit_logs_time ON audit_logs(created_at DESC);
CREATE INDEX audit_logs_type_time ON audit_logs(type, created_at DESC);

-- 옛 stats_daily를 대신하는 뷰(필요하면 materialized view로)
CREATE VIEW daily_stats AS
SELECT d.day,
       (SELECT count(*) FROM visits v WHERE v.visit_date = d.day)                         AS unique_visitors,
       COALESCE((SELECT sum(pi.quantity) FROM provisions p
                   JOIN provision_items pi ON pi.provision_id = p.id
                  WHERE (p.provided_at AT TIME ZONE 'Asia/Seoul')::date = d.day), 0)      AS items_total_qty
FROM (SELECT DISTINCT visit_date AS day FROM visits
      UNION SELECT DISTINCT (provided_at AT TIME ZONE 'Asia/Seoul')::date FROM provisions) d;

-- 관리직 알림(앱 안에서만 보임). 개인정보는 넣지 않고 건수·기기 이름·대상 id만.
CREATE TABLE notifications (
  id          bigserial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('old_records','old_backups','old_customers','backup_failed','backup_exported','idle_device','device_self_revoked','pending_user','pending_approval')),
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  resolved_by bigint REFERENCES users(id),
  resolved_at timestamptz
);
CREATE INDEX notifications_open ON notifications(created_at) WHERE resolved_at IS NULL;
