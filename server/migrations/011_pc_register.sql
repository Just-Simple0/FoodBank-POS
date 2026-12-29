-- 접속 방식을 바꾼다: Tailscale 신원 대신, 책임자가 만든 등록 링크로 PC를 등록하고 직원 고르기 + PIN으로 쓴다(설계 2장).
-- 메인 PC는 등록 없이 그 PC 안의 주소(127.0.0.1)로 연다.

-- 열려 있던 PIN 세션은 모두 끝낸다. 예전 기기로 연 것이라 새 방식에서는 이어 쓸 수 없다.
ALTER TABLE pin_sessions DROP CONSTRAINT pin_sessions_end_reason_check;
ALTER TABLE pin_sessions ADD CONSTRAINT pin_sessions_end_reason_check
  CHECK (end_reason IN ('lock','idle','replaced','pin_reset','pin_changed','not_shared','user_changed',
                        'device_suspended','device_deleted','device_reregistered','access_changed'));
UPDATE pin_sessions SET ended_at = now(), end_reason = 'access_changed' WHERE ended_at IS NULL;
CREATE INDEX pin_sessions_live_device ON pin_sessions(device_id) WHERE ended_at IS NULL;
CREATE INDEX pin_sessions_last ON pin_sessions(user_id, created_at DESC);      -- 직원 목록의 마지막 접속

-- 직원은 모두 책임자가 이름과 임시 PIN으로 만든다. 승인 대기와 공용 계정, 메인 PC 전용 구별이 없어진다.
-- 기다리던 계정과 공용 계정은 사용 중지로 남긴다(지우지 않음). 책임자가 다시 사용하게 하고 PIN을 줄 수 있다.
-- tailscale_login은 감사 기록·승인 요청이 사람을 가리키는 이름으로 계속 쓴다(새 직원은 'main-pc:<id>', 화면에는 보이지 않음).
UPDATE users SET status = 'disabled' WHERE status = 'pending' OR shared_account;
ALTER TABLE users DROP CONSTRAINT users_main_pc_only_login;
ALTER TABLE users DROP CONSTRAINT users_shared_account_staff;
ALTER TABLE users DROP COLUMN main_pc_only;
ALTER TABLE users DROP COLUMN shared_account;
ALTER TABLE users DROP CONSTRAINT users_status_check;
-- deleted: 책임자가 삭제한 직원. 지난 기록이 이 줄의 이름을 가리키므로 남긴다. 목록과 직원 고르기에는 나오지 않고 PIN도 없다.
ALTER TABLE users ADD CONSTRAINT users_status_check CHECK (status IN ('active','disabled','deleted'));
ALTER TABLE users ADD CONSTRAINT users_deleted_check CHECK (status <> 'deleted' OR pin_hash IS NULL);
ALTER TABLE users ALTER COLUMN status SET DEFAULT 'disabled';

-- 감사 기록에 그때의 직원 이름을 함께 남긴다. 이름을 바꾸거나 직원을 삭제해도 기록은 그대로다. 있던 기록은 지금 이름으로 채운다.
ALTER TABLE audit_logs ADD COLUMN actor_name text, ADD COLUMN target_name text;
UPDATE audit_logs l SET actor_name = NULLIF(u.display_name, '') FROM users u WHERE u.tailscale_login = l.actor;
UPDATE audit_logs l SET target_name = NULLIF(u.display_name, '') FROM users u WHERE u.id::text = l.data->>'user_id';

-- 기기. 예전 Tailscale 기기는 'deleted'로 남긴다(PIN 세션과 감사 기록이 가리킨다).
DROP INDEX devices_live_node;
DROP INDEX devices_user;
DROP INDEX devices_blocked_node;
ALTER TABLE devices DROP CONSTRAINT devices_status_check;
ALTER TABLE devices DROP COLUMN user_id;
ALTER TABLE devices DROP COLUMN node_id;
ALTER TABLE devices DROP COLUMN blocked;
ALTER TABLE devices RENAME COLUMN node_name TO name;
ALTER TABLE devices RENAME COLUMN first_seen TO registered_at;
ALTER TABLE devices RENAME COLUMN last_seen TO last_used_at;    -- 직원이 PIN을 넣고 쓴 마지막 때
ALTER TABLE devices RENAME COLUMN revoked_by TO stopped_by;     -- 중지하거나 삭제한 책임자
ALTER TABLE devices RENAME COLUMN revoked_at TO stopped_at;
ALTER TABLE devices
  ADD COLUMN kind          text,
  ADD COLUMN browser       text NOT NULL DEFAULT '',            -- 사람이 읽을 이름(크롬, 엣지 …)
  ADD COLUMN registered_by bigint REFERENCES users(id),         -- 등록 링크를 만든 책임자
  ADD COLUMN public_key    text,                                -- 브라우저가 만든 ECDSA P-256 공개 키(SPKI, base64url)
  ADD COLUMN key_id        text,                                -- 공개 키의 sha256(base64url). 브라우저가 자기를 가리키는 이름
  ADD COLUMN session_epoch integer NOT NULL DEFAULT 0;          -- 중지·삭제할 때 올린다. 그 전에 나간 기기 세션 쿠키는 통하지 않는다
UPDATE devices SET kind = 'shared', status = 'deleted', stopped_at = COALESCE(stopped_at, now());
ALTER TABLE devices ALTER COLUMN kind SET NOT NULL;
ALTER TABLE devices ADD CONSTRAINT devices_kind_check CHECK (kind IN ('main','shared','managers'));
ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('active','suspended','deleted'));
-- 메인 PC는 중지하거나 삭제할 수 없다(모든 PC가 막혀도 여기서 푼다).
ALTER TABLE devices ADD CONSTRAINT devices_main_check CHECK (kind <> 'main' OR status = 'active');
-- 등록된 PC에는 키가 있고, 메인 PC와 삭제한 PC에는 없다.
ALTER TABLE devices ADD CONSTRAINT devices_key_check
  CHECK ((public_key IS NOT NULL) = (kind <> 'main' AND status <> 'deleted') AND (key_id IS NOT NULL) = (public_key IS NOT NULL));
CREATE UNIQUE INDEX devices_one_main ON devices(kind) WHERE kind = 'main';
CREATE UNIQUE INDEX devices_key ON devices(key_id) WHERE key_id IS NOT NULL;
INSERT INTO devices(kind, name, status) VALUES ('main', '메인 PC', 'active');

-- 누가 쓰는 PC인지. main: 메인 PC, shared: 여러 직원, managers: 여기 적힌 책임자만.
-- 책임자가 아니게 됐거나 사용 중지한 사람의 줄은 남겨 둔다(되돌리면 다시 쓴다). 삭제한 사람의 줄은 지운다.
CREATE TABLE device_managers (
  device_id  bigint NOT NULL REFERENCES devices(id),
  user_id    bigint NOT NULL REFERENCES users(id),
  PRIMARY KEY (device_id, user_id)
);
CREATE INDEX device_managers_user ON device_managers(user_id);

-- PC 등록 링크. PC 한 대에 한 번, 만든 뒤 10분. 링크의 토큰은 sha256만 둔다. 짧은 등록 번호는 여기에 적지 않는다(서버 메모리에만).
CREATE TABLE device_invites (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('shared','managers')),
  name          text NOT NULL,
  manager_ids   bigint[] NOT NULL DEFAULT '{}',                 -- managers: 쓸 책임자
  reregister_id bigint REFERENCES devices(id),                  -- 이미 있는 PC를 다시 등록하는 링크. 이름과 쓰는 사람은 그 PC의 것을 따른다
  token_hash    text NOT NULL UNIQUE,
  created_by    bigint NOT NULL REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  device_id     bigint REFERENCES devices(id),
  cancelled_at  timestamptz,
  cancelled_by  bigint REFERENCES users(id),
  CONSTRAINT device_invites_managers_check CHECK ((cardinality(manager_ids) > 0) = (kind = 'managers' AND reregister_id IS NULL)),
  CONSTRAINT device_invites_once_check CHECK (used_at IS NULL OR cancelled_at IS NULL)
);
CREATE INDEX device_invites_open ON device_invites(expires_at) WHERE used_at IS NULL AND cancelled_at IS NULL;

-- 승인 대기 계정과 예전 기기에 대한 열린 알림은 더 볼 것이 없다.
UPDATE notifications SET resolved_at = now() WHERE resolved_at IS NULL AND kind IN ('pending_user','device_self_revoked','idle_device');
