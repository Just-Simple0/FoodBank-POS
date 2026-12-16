-- 002: 물품 제공/교환
-- 제공 요청이 두 번 들어와도(두 번 누름, 다시 보내기) 한 번만 기록되게 요청 id를 둔다.
ALTER TABLE provisions ADD COLUMN request_id uuid UNIQUE;
-- 처리한 직원 계정. handled_by(텍스트)는 예전 기록과 화면 표시용으로 둔다.
ALTER TABLE provisions ADD COLUMN handled_by_user_id bigint REFERENCES users(id);
ALTER TABLE provision_exchanges ADD COLUMN by_user_id bigint REFERENCES users(id);
ALTER TABLE provision_exchanges ADD COLUMN from_total numeric(7,1);
ALTER TABLE provision_exchanges ADD COLUMN to_total numeric(7,1);
CREATE INDEX provision_exchanges_provision ON provision_exchanges(provision_id, at);
-- 교환할 때 그사이 다른 사람이 같은 제공을 바꿨는지 알아보는 번호. 바꿀 때마다 1씩 올린다.
ALTER TABLE provisions ADD COLUMN version integer NOT NULL DEFAULT 0;
