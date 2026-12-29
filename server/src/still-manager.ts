import type { DeviceRow, PinSession, UserRow } from "./access.js";
import type { Client } from "./db.js";
import { HttpError } from "./errors.js";
import { readPinSession, sessionProblem } from "./pin-session.js";

/** 요청을 보낸 책임자와 그 PC, 그 세션(requireAccess가 확인해 둔 것). */
export interface By {
  user: Pick<UserRow, "id" | "tailscale_login">;
  device: Pick<DeviceRow, "id" | "session_epoch">;
  pin: Pick<PinSession, "id">;
}

/**
 * 책임자의 일을 저장하는 트랜잭션 안에서, 요청을 받은 뒤로 달라진 것이 없는지 다시 본다. 보는 것은 requireAccess·requireManager와 같다.
 * 역할을 바꾸거나 직원·PC를 멈추거나 세션을 끝내는 쪽도 같은 줄을 잡는다. 그쪽이 먼저면 여기서 막고, 이쪽이 먼저면 그쪽이 기다린다.
 * 잡는 순서는 어디서나 직원 → 기기 → 세션이다. 다른 기기도 잡아야 하면 lock에 넣는다: 기기는 번호 순서로 잡아, 두 책임자가 서로의 PC를 다뤄도 엇갈리지 않는다.
 */
export async function stillManager(c: Client, by: By, now: Date, lock: { deviceId: number } | null = null): Promise<void> {
  await c.query("SELECT 1 FROM users WHERE id = $1 FOR SHARE", [by.user.id]);
  const ids = [...new Set([by.device.id, lock?.deviceId ?? by.device.id])].sort((a, b) => a - b);
  let usable = false;
  for (const id of ids) {
    const { rows } = await c.query<{ status: string; session_epoch: number }>(`SELECT status, session_epoch FROM devices WHERE id = $1 ${id === lock?.deviceId ? "FOR UPDATE" : "FOR SHARE"}`, [id]);
    if (id === by.device.id) usable = rows[0]?.status === "active" && rows[0].session_epoch === by.device.session_epoch;
  }
  const s = await readPinSession(c, { sessionId: by.pin.id }, by.device.id, { lock: true });
  if (!usable || !s || s.id !== by.user.id || sessionProblem(s, now)) throw new HttpError(403, "PIN_REQUIRED", "직원을 고르고 PIN을 넣으세요.");
  if (s.pin_must_change) throw new HttpError(403, "PIN_CHANGE_REQUIRED", "책임자가 준 임시 PIN이에요. 먼저 내 PIN으로 바꾸세요.");
  if (s.role !== "manager") throw new HttpError(403, "MANAGER_ONLY", "책임자만 할 수 있어요.");
}
