-- 11단계: 관리직 화면 업데이트 안내(설계 6장 2트랙).
-- update_available: 하루 한 번 확인한 새 버전(버전·지금 버전만). update_failed: 업데이트가 실패해 되돌림(버전·시각만).
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('old_records','old_backups','old_customers','backup_failed','backup_exported','idle_device','device_self_revoked','pending_user','pending_approval','update_available','update_failed'));
