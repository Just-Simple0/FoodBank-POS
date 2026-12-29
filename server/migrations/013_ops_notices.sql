-- 책임자 알림 두 가지를 더한다.
-- db_restored: 백업을 되살렸음(pos after-restore). PC를 다시 연결하고 직원 목록을 확인해야 한다(중지한 PC 수만, 개인정보 없음).
-- local_port_taken: 메인 PC 전용 포트의 [::1] 자리를 다른 프로그램이 쓰고 있음(포트 번호만).
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('old_records','old_backups','old_customers','backup_failed','backup_exported','idle_device','device_self_revoked','pending_user','pending_approval',
                  'update_available','update_failed','pin_locked','request_approved','request_rejected','db_restored','local_port_taken'));
