-- 책임자 알림 하나를 더한다.
-- backup_prune_failed: 매일 밤 백업을 정리하다 지우지 못한 오래된 파일이 있음(개수만).
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('old_records','old_backups','old_customers','backup_failed','backup_prune_failed','backup_exported','idle_device','device_self_revoked','pending_user','pending_approval',
                  'update_available','update_failed','pin_locked','request_approved','request_rejected','db_restored','local_port_taken'));
