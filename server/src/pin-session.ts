import type { Request, Response } from "express";
import { USER_COLS, type AccessState, type DeviceRow, type UserRow } from "./access.js";
import type { Pool, Queryable } from "./db.js";
import { tokenHash } from "./pin.js";

/** 공용 기기 세션 쿠키. __Host-: HTTPS·이 주소에서만, 다른 하위 주소가 덮어쓸 수 없음. */
export const PIN_COOKIE = "__Host-pos_pin";

/** 손대지 않으면 잠기는 시간. 관리직은 관리 기능이 열리므로 더 짧게. */
export const IDLE_MS = { staff: 10 * 60_000, manager: 5 * 60_000 } as const;

/**
 * 서버가 세션을 끝내기 전에 더 기다리는 시간. 화면은 마지막 입력부터 IDLE_MS를 세고,
 * 서버는 마지막 활동 알림(화면이 입력을 보면 많아야 30초에 한 번 보냄)부터 센다.
 * 그 차이만큼 더 기다려, 화면이 아직 잠그지 않았는데 서버가 먼저 끊어 쓰던 내용을 잃는 일이 없게 한다.
 */
export const IDLE_GRACE_MS = 30_000;

export type EndReason = "lock" | "idle" | "replaced" | "pin_reset" | "pin_changed" | "not_shared" | "user_changed";

export function readPinCookie(req: Request): string | null {
  const raw = req.headers.cookie;
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== PIN_COOKIE) continue;
    const v = part.slice(eq + 1).trim();
    // 우리가 만드는 값은 base64url 43자. 그 밖의 값은 없는 것으로 본다.
    return /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
  }
  return null;
}

export function setPinCookie(res: Response, token: string): void {
  // 브라우저를 닫으면 사라지는 쿠키. 자바스크립트로 읽을 수 없고, 다른 사이트에서 온 요청에는 붙지 않는다.
  res.append("Set-Cookie", `${PIN_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict`);
}

export function clearPinCookie(res: Response): void {
  res.append("Set-Cookie", `${PIN_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`);
}

/** 열린 세션을 끝낸다. sharedAccountId: 그 공용 계정의 기기들에서 연 세션 모두. */
export async function endPinSessions(
  db: Queryable,
  where: { sessionId?: number; userId?: number; sharedAccountId?: number; exceptId?: number },
  reason: EndReason,
  at: Date,
): Promise<number> {
  const r = await db.query(
    `UPDATE pin_sessions SET ended_at = $1, end_reason = $2
      WHERE ended_at IS NULL
        AND ($3::bigint IS NULL OR id = $3)
        AND ($4::bigint IS NULL OR user_id = $4)
        AND ($5::bigint IS NULL OR device_id IN (SELECT id FROM devices WHERE user_id = $5))
        AND ($6::bigint IS NULL OR id <> $6)`,
    [at, reason, where.sessionId ?? null, where.userId ?? null, where.sharedAccountId ?? null, where.exceptId ?? null],
  );
  return r.rowCount ?? 0;
}

interface SessionRow extends UserRow {
  session_id: number;
  last_active_at: Date;
  pin_must_change: boolean;
  pin_locked: boolean;
  has_pin: boolean;
}

/** 사람이 한 요청으로 보는 것: 읽기 외의 요청. 화면의 자동 새로 고침(GET)은 세션을 늘리지 않는다. */
const ACTIVITY_MIN_MS = 10_000;

/**
 * 공용 기기로 들어온 요청을 고른 직원의 요청으로 바꾼다.
 * 쿠키가 없거나, 다른 기기의 세션이거나, 끝났거나, 손대지 않은 시간이 넘었거나, 그 직원이 쓸 수 없게 됐으면 pin_required.
 */
export async function resolvePinSession(
  pool: Pool,
  req: Request,
  base: { user: UserRow; device: DeviceRow },
  now: Date,
): Promise<AccessState> {
  const required: AccessState = { state: "pin_required", user: base.user, device: base.device };
  const token = readPinCookie(req);
  if (!token) return required;
  const { rows } = await pool.query<SessionRow>(
    `SELECT s.id AS session_id, s.last_active_at, ${USER_COLS.split(", ").map((c) => `u.${c}`).join(", ")},
            u.pin_must_change, u.pin_locked_at IS NOT NULL AS pin_locked, u.pin_hash IS NOT NULL AS has_pin
       FROM pin_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.device_id = $2 AND s.ended_at IS NULL`,
    [tokenHash(token), base.device.id],
  );
  const row = rows[0];
  if (!row) return required;
  if (row.status !== "active" || row.pin_locked || !row.has_pin || row.shared_account) {
    await endPinSessions(pool, { sessionId: row.session_id }, "user_changed", now);
    return required;
  }
  const idleMs = IDLE_MS[row.role];
  const idle = now.getTime() - new Date(row.last_active_at).getTime();
  if (idle > idleMs + IDLE_GRACE_MS) {
    await endPinSessions(pool, { sessionId: row.session_id }, "idle", now);
    return required;
  }
  if (req.method !== "GET" && req.method !== "HEAD" && idle > ACTIVITY_MIN_MS) {
    await pool.query("UPDATE pin_sessions SET last_active_at = $2 WHERE id = $1 AND ended_at IS NULL", [row.session_id, now]);
  }
  const user: UserRow = {
    id: row.id,
    tailscale_login: row.tailscale_login,
    display_name: row.display_name,
    role: row.role,
    status: row.status,
    main_pc_only: row.main_pc_only,
    shared_account: row.shared_account,
  };
  return { state: "ok", user, device: base.device, pin: { id: row.session_id, mustChange: row.pin_must_change, idleMs } };
}
