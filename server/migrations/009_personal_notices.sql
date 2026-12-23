-- 기능 추가 #47: 알림을 받는 사람. 비어 있으면 지금처럼 책임자 모두의 알림이고, 있으면 그 직원만 본다.
-- request_approved·request_rejected: 내가 보낸 승인 요청이 승인·거부됨(요청 번호·종류·사유가 있는지만, 개인정보 없음).
ALTER TABLE notifications ADD COLUMN user_id bigint REFERENCES users(id);

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('old_records','old_backups','old_customers','backup_failed','backup_exported','idle_device','device_self_revoked','pending_user','pending_approval','update_available','update_failed','pin_locked','request_approved','request_rejected'));
-- 책임자 알림과 직원 알림이 섞이지 않게: 직원 알림 종류에만 받는 사람이 있다. 옛 알림은 모두 받는 사람이 없다.
ALTER TABLE notifications ADD CONSTRAINT notifications_user_kind_check
  CHECK ((user_id IS NOT NULL) = (kind IN ('request_approved','request_rejected')));

-- 요청 하나의 결과 알림은 하나뿐.
CREATE UNIQUE INDEX notifications_one_per_request ON notifications ((detail->>'approvalId')) WHERE user_id IS NOT NULL;
CREATE INDEX notifications_user_open ON notifications(user_id, created_at DESC) WHERE user_id IS NOT NULL AND resolved_at IS NULL;
