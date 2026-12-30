import crypto from "node:crypto";
import { audit } from "./access.js";
import type { Pool } from "./db.js";
import { withTx } from "./db.js";
import { hashPin, weakPinReason } from "./pin.js";
import { clearPinTries } from "./pin-lock.js";
import { endPinSessions } from "./pin-session.js";
import { appVersion } from "./version.js";

/** 메인 PC의 관리자 명령(`pos create-manager`, `pos reset-pin`, `pos setup`)이 하는 책임자 계정 일. */

export class ManagerError extends Error {}

/**
 * 책임자를 만든다. pin은 그 사람이 직접 정한 것이라 바꾸라고 하지 않는다.
 * null이면 PIN 없이 만든다(직원 고르기에 나오지 않음). 나중에 `pos reset-pin`으로 정한다.
 */
export async function createManager(pool: Pool, name: string, pin: string | null, now: Date = new Date()): Promise<number> {
  const display = name.replace(/\s+/g, " ").trim();
  if (!display || display.length > 40) throw new ManagerError("이름은 1자에서 40자까지예요.");
  const weak = pin === null ? null : weakPinReason(pin);
  if (weak) throw new ManagerError(weak);
  const hash = pin === null ? null : await hashPin(pin);
  return withTx(pool, async (c) => {
    // 책임자 화면의 직원 추가와 같은 잠금: 같은 이름이 동시에 둘 생기지 않게.
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`main-pc-user:${display.toLowerCase()}`]);
    const { rowCount: same } = await c.query("SELECT 1 FROM users WHERE tailscale_login IS NOT NULL AND status <> 'deleted' AND lower(display_name) = lower($1)", [display]);
    if (same) throw new ManagerError("같은 이름의 직원이 이미 있어요. PIN을 잊었으면 pos reset-pin을 쓰세요.");
    const { rows } = await c.query<{ id: number }>(
      `WITH n AS (SELECT nextval(pg_get_serial_sequence('users', 'id')) AS id)
       INSERT INTO users(id, tailscale_login, display_name, role, status, approved_at, pin_hash, pin_set_at, seen_version)
       SELECT n.id, 'main-pc:' || n.id, $1, 'manager', 'active', $2, $3, CASE WHEN $3::text IS NULL THEN NULL ELSE $2::timestamptz END, $4 FROM n
       RETURNING id`,
      [display, now, hash, appVersion()],
    );
    const id = rows[0]!.id;
    await audit(c, "manager_created_cli", null, { user_id: id });
    return id;
  });
}

export interface ManagerInfo {
  id: number;
  name: string;
  hasPin: boolean;
  /** 메인 PC에서 잠겼는지. 다른 PC에서만 잠긴 것은 메인 PC에 들어와 풀 수 있다. */
  locked: boolean;
}

/** 지금 메인 PC에 들어올 수 있는지. PIN이 있고 잠기지 않아야 한다. */
export const canEnter = (m: Pick<ManagerInfo, "hasPin" | "locked">) => m.hasPin && !m.locked;

/** 들어올 수 있는 책임자가 없으면 메인 PC에서 할 일, 있으면 null. */
export async function managerHint(pool: Pool): Promise<string | null> {
  const managers = await listManagers(pool);
  if (managers.some(canEnter)) return null;
  if (!managers.length) return "사용 중인 책임자가 없어요. pos create-manager --name <이름>으로 만드세요.";
  return managers.some((m) => m.hasPin) ? "책임자의 PIN이 모두 잠겨 있어요. pos reset-pin으로 임시 PIN을 만드세요." : "PIN이 있는 책임자가 없어요. pos reset-pin으로 임시 PIN을 만드세요.";
}

/** 사용 중인 책임자. */
export async function listManagers(pool: Pool): Promise<ManagerInfo[]> {
  const { rows } = await pool.query<ManagerInfo>(
    `SELECT id, COALESCE(NULLIF(display_name, ''), '이름 없음') AS name, pin_hash IS NOT NULL AS "hasPin", EXISTS (SELECT 1 FROM pin_tries t JOIN devices d ON d.id = t.device_id WHERE t.user_id = users.id AND d.kind = 'main' AND t.locked_at IS NOT NULL) AS locked
       FROM users WHERE role = 'manager' AND status = 'active' AND tailscale_login IS NOT NULL ORDER BY id`,
  );
  return rows;
}

function randomPin(): string {
  let pin: string;
  do pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  while (weakPinReason(pin));
  return pin;
}

/**
 * 책임자에게 임시 PIN을 만들어 준다(PIN을 잊었거나, 유일한 책임자가 잠겼거나, 아직 PIN이 없을 때). 잠김을 풀고 열린 세션을 끝낸다.
 * 돌려준 PIN은 화면에 한 번만 보이고 어디에도 적지 않는다. 처음 쓸 때 자기 PIN으로 바꿔야 한다.
 */
export async function resetManagerPin(pool: Pool, id: number, now: Date = new Date()): Promise<string> {
  const pin = randomPin();
  const hash = await hashPin(pin);
  await withTx(pool, async (c) => {
    const { rowCount } = await c.query(
      `UPDATE users SET pin_hash = $2, pin_set_at = $3, pin_must_change = true
        WHERE id = $1 AND role = 'manager' AND status = 'active' AND tailscale_login IS NOT NULL`,
      [id, hash, now],
    );
    if (!rowCount) throw new ManagerError("사용 중인 책임자가 아니에요.");
    await clearPinTries(c, id);
    await endPinSessions(c, { userId: id }, "pin_reset", now);
    await c.query("UPDATE notifications SET resolved_at = $2 WHERE kind = 'pin_locked' AND resolved_at IS NULL AND detail->>'user_id' = $1::text", [id, now]);
    await audit(c, "pin_reset", null, { user_id: id, by: "cli" });
  });
  return pin;
}
