import type { DeviceRow, PinSession, UserRow } from "./access.js";
import type { Client } from "./db.js";
import { HttpError } from "./errors.js";

/** 요청을 보낸 책임자와 그 PC, 그 세션(requireAccess가 확인해 둔 것). */
export interface By {
  user: Pick<UserRow, "id" | "tailscale_login">;
  device: Pick<DeviceRow, "id" | "session_epoch">;
  pin: Pick<PinSession, "id">;
}

/**
 * 책임자의 일을 저장하는 트랜잭션 안에서, 요청을 받은 뒤로 달라진 것이 없는지 다시 본다: 지금도 책임자이고, 이 PC를 쓸 수 있고, 이 세션이 열려 있는지.
 * 역할을 바꾸거나 직원·PC를 멈추는 쪽은 같은 줄을 FOR UPDATE로 잡는다. 그쪽이 먼저면 여기서 막고, 이쪽이 먼저면 그쪽이 기다린다.
 * 잡는 순서는 어디서나 직원 → 기기다. 다른 기기도 잡아야 하면 lock에 넣는다: 기기는 번호 순서로 잡아, 두 책임자가 서로의 PC를 다뤄도 엇갈리지 않는다.
 */
export async function stillManager(c: Client, by: By, lock: { deviceId: number } | null = null): Promise<void> {
  const { rows: users } = await c.query<{ role: string; status: string }>("SELECT role, status FROM users WHERE id = $1 FOR SHARE", [by.user.id]);
  const ids = [...new Set([by.device.id, lock?.deviceId ?? by.device.id])].sort((a, b) => a - b);
  for (const id of ids) await c.query(`SELECT 1 FROM devices WHERE id = $1 ${id === lock?.deviceId ? "FOR UPDATE" : "FOR SHARE"}`, [id]);
  const { rows: live } = await c.query(
    `SELECT 1 FROM pin_sessions s JOIN devices d ON d.id = s.device_id
      WHERE s.id = $1 AND s.user_id = $2 AND s.ended_at IS NULL AND d.id = $3 AND d.status = 'active' AND d.session_epoch = $4`,
    [by.pin.id, by.user.id, by.device.id, by.device.session_epoch],
  );
  if (users[0]?.status !== "active" || !live.length) throw new HttpError(403, "PIN_REQUIRED", "직원을 고르고 PIN을 넣으세요.");
  if (users[0].role !== "manager") throw new HttpError(403, "MANAGER_ONLY", "책임자만 할 수 있어요.");
}
