import { audit, countActive, USER_COLS, type Role, type UserRow } from "./access.js";
import type { Client } from "./db.js";
import { endPinSessions } from "./pin-session.js";

/**
 * 계정 승인과 공용 계정 정하기. 책임자 화면(routes/admin.ts)과 메인 PC의 설치·준비 명령(manager.ts)이 같은 규칙을 쓴다.
 * 계정 행을 잠근 트랜잭션 안에서 부르고, 해도 되는지(상태·역할)는 부르는 쪽이 먼저 본다.
 */

/** 처리한 책임자. 메인 PC의 명령으로 했으면 null. */
export type Actor = Pick<UserRow, "id" | "tailscale_login"> | null;

/** 기다리던 기기를 먼저 들어온 것부터 등록한다. slots가 null이면 모두. 등록한 기기 번호를 돌려준다. */
export async function activatePending(c: Client, userId: number, slots: number | null): Promise<number[]> {
  const { rows } = await c.query<{ id: number }>(
    `UPDATE devices SET status = 'active'
      WHERE id IN (SELECT id FROM devices WHERE user_id = $1 AND status = 'pending' ORDER BY first_seen, id LIMIT $2)
      RETURNING id`,
    [userId, slots],
  );
  return rows.map((r) => r.id);
}

/** 승인 대기 계정을 승인한다. 기다리던 기기는 최대 대수까지(maxDevices가 null이면 모두) 등록하고, 승인 대기 알림을 처리한다. */
export async function approveUser(c: Client, id: number, role: Role, actor: Actor, maxDevices: number | null): Promise<UserRow> {
  const { rows } = await c.query<UserRow>(
    `UPDATE users SET status = 'active', role = $2, approved_by = $3, approved_at = now()
      WHERE id = $1 RETURNING ${USER_COLS}`,
    [id, role, actor?.id ?? null],
  );
  const activated = await activatePending(c, id, maxDevices === null ? null : Math.max(0, maxDevices - (await countActive(c, id))));
  await c.query(
    `UPDATE notifications SET resolved_by = $2, resolved_at = now()
      WHERE kind = 'pending_user' AND resolved_at IS NULL AND detail->>'user_id' = $1::text`,
    [id, actor?.id ?? null],
  );
  await audit(c, "user_approved", actor?.tailscale_login ?? null, { user_id: id, role, devices_activated: activated });
  return rows[0]!;
}

/** 먼저 등록한 keep대만 남기고 나머지 등록 기기를 대기로 돌린다. 돌린 기기 번호를 돌려준다. */
async function waitBeyond(c: Client, userId: number, keep: number): Promise<number[]> {
  const { rows } = await c.query<{ id: number }>(
    `UPDATE devices SET status = 'pending'
      WHERE id IN (SELECT id FROM devices WHERE user_id = $1 AND status = 'active' ORDER BY first_seen, id OFFSET $2)
      RETURNING id`,
    [userId, keep],
  );
  return rows.map((r) => r.id);
}

/**
 * 공용 계정으로 정하거나 되돌린다.
 * 공용 계정이 되면 이 계정은 직원으로 고를 수 없으니 받아 둔 PIN도 지운다(해시만 비움).
 * 공용 계정은 기기 수 제한이 없으므로 한도 때문에 기다리던 기기를 모두 등록한다.
 * 되돌리면 그 기기들에서 열린 직원 세션을 끝내고(다음 요청부터 공용 계정 자신으로 쓰임), 먼저 등록한 maxDevices대만 남긴다
 * (PIN 없이 그 계정으로 쓰이는 기기가 한도를 넘지 않게). 넘는 기기는 대기로 돌아가 막힌다.
 */
export async function setShared(c: Client, id: number, shared: boolean, actor: Actor, at: Date, maxDevices: number): Promise<void> {
  await c.query(
    `UPDATE users SET shared_account = $2, pin_hash = CASE WHEN $2 THEN NULL ELSE pin_hash END,
            pin_must_change = CASE WHEN $2 THEN false ELSE pin_must_change END
      WHERE id = $1`,
    [id, shared],
  );
  if (shared) await endPinSessions(c, { userId: id }, "user_changed", at);
  else await endPinSessions(c, { sharedAccountId: id }, "not_shared", at);
  const changed = shared ? await activatePending(c, id, null) : await waitBeyond(c, id, maxDevices);
  await audit(c, "account_shared", actor?.tailscale_login ?? null, {
    user_id: id,
    shared,
    ...(changed.length ? { [shared ? "devices_activated" : "devices_waiting"]: changed } : {}),
  });
}
