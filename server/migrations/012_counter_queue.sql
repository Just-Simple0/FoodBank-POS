-- 창구 함께 보기: 창구의 대기 고객과 담은 물품을 접속한 모든 PC가 똑같이 본다(전에는 브라우저마다 따로 임시 저장).
-- 제공 기록이 아니라 그날 하루 쓰는 메모다. 지난 날의 줄은 다음에 창구를 바꿀 때 지운다(src/counter-store.ts).
-- 날은 모두 한국 시간. 잠금 순서와 지우는 규칙은 counter-store.ts 맨 위에 적었다.

-- 하루에 한 줄. 그날 대기를 바꾸는 트랜잭션은 모두 이 줄을 잡아 차례로 하고, 바꿀 때마다 rev를 1 올린다.
CREATE TABLE counter_days (
  day  date PRIMARY KEY,
  rev  bigint NOT NULL DEFAULT 0
);

CREATE TABLE counter_visitors (
  id            bigserial PRIMARY KEY,                -- 넣은 차례이기도 하다
  day           date NOT NULL,
  customer_id   bigint NOT NULL REFERENCES customers(id) ON DELETE CASCADE,   -- 고객을 지우면 함께 지워진다
  lifelove      boolean NOT NULL DEFAULT false,
  note          text NOT NULL DEFAULT '' CHECK (char_length(note) <= 200),    -- 이번 제공 비고. 끝나면 비운다
  version       integer NOT NULL DEFAULT 0,           -- 물품·비고·생명사랑이 바뀔 때마다 1씩. 기록할 때 본 것과 같은지 견준다
  state         text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'recorded', 'removed')),
  added_by      bigint NOT NULL REFERENCES users(id),
  added_at      timestamptz NOT NULL,
  ended_by      bigint REFERENCES users(id),
  ended_at      timestamptz,
  provision_id  bigint REFERENCES provisions(id) ON DELETE SET NULL,          -- 기록했으면 그 제공
  CHECK ((state = 'waiting') = (ended_at IS NULL))
);
-- 한 고객은 하루에 한 번만 기다린다. 뺀 뒤 다시 넣으면 새 줄이다.
CREATE UNIQUE INDEX counter_visitors_waiting ON counter_visitors(day, customer_id) WHERE state = 'waiting';

CREATE TABLE counter_lines (
  visitor_id  bigint NOT NULL REFERENCES counter_visitors(id) ON DELETE CASCADE,
  key         text NOT NULL,                          -- 'p<상품 번호>'. 상품이 지워져도 그대로다
  product_id  bigint REFERENCES products(id) ON DELETE SET NULL,
  name        text NOT NULL,                          -- 담을 때 값. 상품이 있으면 화면에는 지금 상품 값을 보인다
  category    text NOT NULL DEFAULT '',
  price       numeric(6,1) NOT NULL,
  quantity    integer NOT NULL CHECK (quantity BETWEEN 0 AND 999),             -- 0은 뺀 줄(되돌리면 제자리로)
  seq         integer NOT NULL,
  PRIMARY KEY (visitor_id, key)
);

-- 이미 반영한 변경의 번호. 답을 못 받은 화면이 같은 것을 다시 보내도 한 번만 반영한다. 개인정보는 없다.
CREATE TABLE counter_ops (
  op_id   uuid PRIMARY KEY,
  day     date NOT NULL,
  result  jsonb NOT NULL                              -- 그때 돌려준 결과(번호와 수량만)
);
