-- PIN을 틀린 횟수와 잠금을 직원마다가 아니라 직원과 PC마다 둔다. 한 PC에서 5번 틀리면 그 PC에서만 잠기고, 다른 PC에서 쓰던 것은 이어진다.
CREATE TABLE pin_tries (
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id  bigint NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  failed     integer NOT NULL CHECK (failed > 0),
  locked_at  timestamptz,
  PRIMARY KEY (user_id, device_id)
);
-- 이미 잠긴 직원은 어느 PC에서 틀렸는지 모르므로 모든 PC에서 잠긴 채로 옮긴다. 책임자가 한 번 풀면 모두 풀린다.
INSERT INTO pin_tries(user_id, device_id, failed, locked_at)
  SELECT u.id, d.id, greatest(u.pin_failed, 1), u.pin_locked_at FROM users u CROSS JOIN devices d
   WHERE u.pin_locked_at IS NOT NULL AND u.status <> 'deleted' AND d.status <> 'deleted';
ALTER TABLE users DROP COLUMN pin_failed, DROP COLUMN pin_locked_at;
