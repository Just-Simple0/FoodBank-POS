-- 6단계: 통계·제공 고치기·지우기.

-- 지워진 고객의 방문을 고객별로 묶는 번호(이름 없이 지우기 전 고객 번호만). customer_id는 외래 키가 비우므로,
-- 고객을 지우는 코드(customer-store.ts deleteCustomer)가 지우기 바로 전에 같은 번호를 옮겨 둔다.
ALTER TABLE visits ADD COLUMN former_customer_id bigint;

-- 지운 제공의 요청 번호. 첫 창이 응답을 못 받고 다시 보낸 요청이 지운 제공·방문을 되살리지 않게 남긴다.
-- 요청 번호와 지운 시각만 둔다(개인정보 없음).
CREATE TABLE deleted_provision_requests (
  request_id  uuid PRIMARY KEY,
  deleted_at  timestamptz NOT NULL
);
