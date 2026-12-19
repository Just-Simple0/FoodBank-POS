-- 메인 PC(공용 기기): 직원을 고르고 PIN을 넣어 그 직원으로 쓴다(설계 2장 "메인 PC를 여러 사람이 쓸 때").
-- PIN은 scrypt 해시만 둔다. 5번 틀리면 pin_locked_at이 생기고 관리직이 풀 때까지 그 직원은 고를 수 없다.
ALTER TABLE users
  ADD COLUMN pin_hash        text,
  ADD COLUMN pin_set_at      timestamptz,
  ADD COLUMN pin_must_change boolean NOT NULL DEFAULT false,   -- 관리직이 준 임시 PIN: 처음 쓸 때 바꿔야 한다
  ADD COLUMN pin_failed      integer NOT NULL DEFAULT 0 CHECK (pin_failed >= 0),
  ADD COLUMN pin_locked_at   timestamptz,
  -- 메인 PC 전용 직원: Tailscale 계정 없이 관리직이 이름과 임시 PIN으로 만든다. 공용 기기에서 고를 때만 쓸 수 있다.
  -- 감사 기록·승인 요청이 tailscale_login으로 사람을 잇기 때문에 'main-pc:<id>'를 넣어 둔다.
  -- 실제 Tailscale 로그인에는 ':'가 없고 앱도 ':'가 든 로그인을 받지 않는다.
  ADD COLUMN main_pc_only    boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_main_pc_only_login
  CHECK (main_pc_only = (tailscale_login IS NOT NULL AND tailscale_login LIKE 'main-pc:%'));

-- 관리직이 정한 공용 계정(메인 PC의 사무실 Tailscale 계정). 이 계정의 기기는 모두 계정 자신으로 쓰지 않고
-- 고른 직원으로만 쓴다. 기기가 아니라 계정에 두는 것은, 같은 계정으로 새 기기가 들어오거나(Tailscale 재설치 등)
-- 기기를 해제했다 다시 허용해 새로 등록돼도 PIN 없이 공용 계정으로 쓰이지 않게 하려는 것.
-- 공용 계정은 사무직만(관리 기능은 고른 관리직에게만 열린다). 메인 PC 전용 직원은 공용 계정이 될 수 없다.
ALTER TABLE users ADD COLUMN shared_account boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD CONSTRAINT users_shared_account_staff
  CHECK (NOT shared_account OR (role = 'staff' AND NOT main_pc_only));

-- 공용 기기에서 직원을 고른 한 번. 쿠키에는 무작위 값을, 여기에는 그 sha256만 둔다.
-- 끝난 세션도 지우지 않는다(언제 누가 그 기기를 썼는지 남김).
CREATE TABLE pin_sessions (
  id              bigserial PRIMARY KEY,
  token_hash      text NOT NULL UNIQUE,
  user_id         bigint NOT NULL REFERENCES users(id),
  device_id       bigint NOT NULL REFERENCES devices(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_active_at  timestamptz NOT NULL DEFAULT now(),    -- 사람이 화면을 만진 마지막 시각(자동 새로 고침은 넣지 않음)
  ended_at        timestamptz,
  end_reason      text CHECK (end_reason IN ('lock','idle','replaced','pin_reset','pin_changed','not_shared','user_changed'))
);
CREATE INDEX pin_sessions_live ON pin_sessions(user_id) WHERE ended_at IS NULL;

ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('old_records','old_backups','old_customers','backup_failed','backup_exported','idle_device','device_self_revoked','pending_user','pending_approval','update_available','update_failed','pin_locked'));
