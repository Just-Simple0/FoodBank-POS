import { audit, notify, type DeviceRow } from "./access.js";
import type { Client, Queryable } from "./db.js";
import { HttpError } from "./errors.js";
import { PIN_MAX_FAILS } from "./pin.js";

/** 이 직원의 PIN이 이 PC에서 잠겼는지. u = users, d = devices. 다른 PC에서 틀린 것은 상관없다. */
export const LOCKED_HERE = `EXISTS (SELECT 1 FROM pin_tries t WHERE t.user_id = u.id AND t.device_id = d.id AND t.locked_at IS NOT NULL)`;

export const pinLocked = () => new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 이 PC에서 잠겼어요. 책임자에게 풀어 달라고 하세요.");

export async function lockedHere(db: Queryable, userId: number, deviceId: number): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM pin_tries WHERE user_id = $1 AND device_id = $2 AND locked_at IS NOT NULL", [userId, deviceId]);
  return !!rowCount;
}

/**
 * 틀린 PIN을 이 PC의 횟수에 더하고, 다 틀렸으면 이 PC에서만 잠그고 책임자에게 알린다. 부르는 쪽이 직원 줄을 FOR UPDATE로 잡고 있어야 한다.
 * actor는 지금 PIN을 바꾸던 직원. 직원을 고를 때는 누가 넣었는지 모르므로 null.
 */
export async function countWrongPin(c: Client, o: { userId: number; device: Pick<DeviceRow, "id" | "name">; actor: string | null; at: Date }): Promise<{ left: number }> {
  const ids = { user_id: o.userId, device_id: o.device.id };
  const { rows } = await c.query<{ failed: number }>(
    `INSERT INTO pin_tries(user_id, device_id, failed) VALUES ($1, $2, 1)
     ON CONFLICT (user_id, device_id) DO UPDATE SET failed = pin_tries.failed + 1 RETURNING failed`,
    [o.userId, o.device.id],
  );
  const failed = rows[0]!.failed;
  await audit(c, "pin_failed", o.actor, { ...ids, failed, ...(o.actor ? { during: "change" } : {}) });
  if (failed < PIN_MAX_FAILS) return { left: PIN_MAX_FAILS - failed };
  await c.query("UPDATE pin_tries SET locked_at = $3 WHERE user_id = $1 AND device_id = $2", [o.userId, o.device.id, o.at]);
  const { rows: all } = await c.query<{ pcs: number }>("SELECT count(*)::int AS pcs FROM pin_tries WHERE user_id = $1 AND locked_at IS NOT NULL", [o.userId]);
  await audit(c, "pin_locked", o.actor, ids);
  // pcs: 지금 이 직원이 잠긴 PC 수. 여러 곳이면 누가 PIN을 알아내려는 것일 수 있어 알림에 적는다.
  await notify(c, "pin_locked", { ...ids, pc: o.device.name, pcs: all[0]!.pcs });
  return { left: 0 };
}

/** 틀린 횟수와 잠금을 지운다. deviceId가 없으면 모든 PC에서. 잠겨 있던 PC 수를 준다. */
export async function clearPinTries(c: Queryable, userId: number, deviceId: number | null = null): Promise<number> {
  const { rows } = await c.query<{ locked: boolean }>(
    "DELETE FROM pin_tries WHERE user_id = $1 AND ($2::bigint IS NULL OR device_id = $2) RETURNING locked_at IS NOT NULL AS locked",
    [userId, deviceId],
  );
  return rows.filter((r) => r.locked).length;
}
