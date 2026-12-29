import type { Request, Response } from "express";
import { MAY_USE, USER_COLS, type AccessState, type DeviceRow, type UserRow } from "./access.js";
import { cookieNames, readCookie, setCookie } from "./cookies.js";
import type { Pool, Queryable } from "./db.js";
import type { Origin } from "./gate.js";
import { LOCKED_HERE } from "./pin-lock.js";
import { tokenHash } from "./pin.js";

/** 손대지 않으면 잠기는 시간. 책임자는 관리 기능이 열리므로 더 짧게. */
const IDLE_MS = { staff: 10 * 60_000, manager: 5 * 60_000 } as const;

/**
 * 서버가 세션을 끝내기 전에 더 기다리는 시간. 화면은 마지막 입력부터 IDLE_MS를 세고,
 * 서버는 마지막 활동 알림(화면이 입력을 보면 많아야 30초에 한 번 보냄)부터 센다. 알림을 받아도 앞 활동에서 10초가 안 됐으면
 * 시각을 고치지 않으므로(ACTIVITY_MIN_MS) 서버가 아는 시각은 진짜 마지막 입력보다 40초까지 이를 수 있다.
 * 화면은 잠기기 직전(예고가 떠 있는 마지막 순간)에 손대도 이어지므로, 그 40초에 알림이 오가고 한두 번 다시 보내는 시간을 더해 기다린다.
 * 그래서 화면이 아직 잠그지 않았는데 서버가 먼저 끊어 쓰던 내용을 잃는 일이 없다. 화면이 잠기는 시간은 이 값과 상관없다.
 */
export const IDLE_GRACE_MS = 60_000;

type EndReason = "lock" | "idle" | "replaced" | "pin_reset" | "pin_changed" | "user_changed" | "device_suspended" | "device_deleted" | "device_reregistered" | "access_changed";

export function readPinCookie(req: Request, origin: Origin): string | null {
  const v = readCookie(req, cookieNames.pin[origin]);
  // 우리가 만드는 값은 base64url 43자. 그 밖의 값은 없는 것으로 본다.
  return v && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
}

export function setPinCookie(res: Response, origin: Origin, token: string): void {
  setCookie(res, cookieNames.pin[origin], token);
}

/** 열린 세션을 끝낸다. 조건은 모두 맞아야 한다. */
export async function endPinSessions(
  db: Queryable,
  where: { sessionId?: number; userId?: number; deviceId?: number; exceptId?: number },
  reason: EndReason,
  at: Date,
): Promise<number> {
  // 직원 쪽(사용 중지, 임시 PIN)과 기기 쪽(중지)이 같은 세션들을 동시에 끝내도 서로 기다리다 멈추지 않게 번호 순서로 잡는다.
  const r = await db.query(
    `UPDATE pin_sessions SET ended_at = $1, end_reason = $2
      WHERE ended_at IS NULL AND id IN (
        SELECT id FROM pin_sessions
         WHERE ended_at IS NULL
           AND ($3::bigint IS NULL OR id = $3)
           AND ($4::bigint IS NULL OR user_id = $4)
           AND ($5::bigint IS NULL OR device_id = $5)
           AND ($6::bigint IS NULL OR id <> $6)
         ORDER BY id FOR UPDATE)`,
    [at, reason, where.sessionId ?? null, where.userId ?? null, where.deviceId ?? null, where.exceptId ?? null],
  );
  return r.rowCount ?? 0;
}

/** 이 역할의 세션이 서버에서 끝나기까지 손대지 않아도 되는 시간. */
export const serverIdleMs = (role: UserRow["role"]) => IDLE_MS[role] + IDLE_GRACE_MS;

export interface SessionRow extends UserRow {
  session_id: number;
  last_active_at: Date;
  pin_must_change: boolean;
  pin_locked: boolean;
  has_pin: boolean;
  may_use: boolean;
}

/** 사람이 한 요청으로 보는 것: 읽기 외의 요청. 화면의 자동 새로 고침(GET)은 세션을 늘리지 않는다. */
const ACTIVITY_MIN_MS = 10_000;

/** 이 기기에서 열려 있는 세션과 그 직원의 지금 모습. lock이면 그 세션을 끝내려는 쪽이 이 트랜잭션을 기다리게 한다. */
export async function readPinSession(db: Queryable, by: { tokenHash: string } | { sessionId: number }, deviceId: number, opts: { lock?: boolean } = {}): Promise<SessionRow | undefined> {
  const [where, value] = "tokenHash" in by ? ["s.token_hash", by.tokenHash] : ["s.id", by.sessionId];
  const { rows } = await db.query<SessionRow>(
    `SELECT s.id AS session_id, s.last_active_at, ${USER_COLS.split(", ").map((c) => `u.${c}`).join(", ")},
            u.pin_must_change, ${LOCKED_HERE} AS pin_locked, u.pin_hash IS NOT NULL AS has_pin, ${MAY_USE} AS may_use
       FROM pin_sessions s JOIN users u ON u.id = s.user_id JOIN devices d ON d.id = s.device_id
      WHERE ${where} = $1 AND s.device_id = $2 AND s.ended_at IS NULL ${opts.lock ? "FOR NO KEY UPDATE OF s" : ""}`,
    [value, deviceId],
  );
  return rows[0];
}
const idleFor = (row: SessionRow, now: Date) => now.getTime() - new Date(row.last_active_at).getTime();

/** 열려 있어도 더는 쓸 수 없는 세션이면 그 까닭. */
export function sessionProblem(row: SessionRow, now: Date): Extract<EndReason, "user_changed" | "idle"> | null {
  if (row.status !== "active" || row.pin_locked || !row.has_pin || !row.may_use) return "user_changed";
  return idleFor(row, now) > serverIdleMs(row.role) ? "idle" : null;
}

/**
 * 이 기기에서 고른 직원의 요청인지 본다.
 * 쿠키가 없거나, 다른 기기의 세션이거나, 끝났거나, 손대지 않은 시간이 넘었거나, 그 직원이 쓸 수 없게 됐으면 pin_required.
 */
export async function resolvePinSession(pool: Pool, req: Request, origin: Origin, device: DeviceRow, now: Date): Promise<AccessState> {
  const required: AccessState = { state: "pin_required", device };
  const token = readPinCookie(req, origin);
  if (!token) return required;
  const row = await readPinSession(pool, { tokenHash: tokenHash(token) }, device.id);
  if (!row) return required;
  const problem = sessionProblem(row, now);
  if (problem) {
    await endPinSessions(pool, { sessionId: row.session_id }, problem, now);
    return required;
  }
  const idleMs = IDLE_MS[row.role];
  if (req.method !== "GET" && req.method !== "HEAD" && idleFor(row, now) > ACTIVITY_MIN_MS) {
    await pool.query("UPDATE pin_sessions SET last_active_at = $2 WHERE id = $1 AND ended_at IS NULL", [row.session_id, now]);
  }
  const user: UserRow = {
    id: row.id,
    tailscale_login: row.tailscale_login,
    display_name: row.display_name,
    role: row.role,
    status: row.status,
  };
  return { state: "ok", user, device, pin: { id: row.session_id, mustChange: row.pin_must_change, idleMs } };
}
