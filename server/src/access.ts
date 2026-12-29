import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, Queryable } from "./db.js";

export type Role = "staff" | "manager";
/** deleted: 책임자가 삭제한 직원. 지난 기록에 이름을 대려고 줄만 남는다. */
export type UserStatus = "active" | "disabled" | "deleted";
/**
 * PC의 종류(누가 쓰는지).
 * - main: 메인 PC. 등록 없이 그 PC 안의 주소(로컬 포트)로 연다. 중지·삭제할 수 없다.
 * - shared: 여러 직원이 쓰는 PC. PIN이 있는 직원 누구나 고른다.
 * - managers: 책임자만 쓰는 PC. 고른 책임자(device_managers)만 쓴다. 책임자가 아니게 되거나 사용 중지되면 그 사람은 못 들어온다.
 */
export type DeviceKind = "main" | "shared" | "managers";
export type DeviceStatus = "active" | "suspended" | "deleted";

export interface UserRow {
  id: number;
  /** 감사 기록·승인 요청이 사람을 가리키는 이름. 새 직원은 'main-pc:<id>'. 화면의 사람 이름으로 쓰지 않는다. */
  tailscale_login: string;
  display_name: string;
  role: Role;
  status: UserStatus;
}

export interface DeviceRow {
  id: number;
  kind: DeviceKind;
  name: string;
  status: DeviceStatus;
  session_epoch: number;
}

/** 고른 직원으로 쓰는 중인 세션. */
export interface PinSession {
  id: number;
  /** 책임자가 준 임시 PIN이라 바꾸기 전에는 PIN 바꾸기만 할 수 있다. */
  mustChange: boolean;
  /** 손대지 않으면 잠기는 시간(역할마다 다름). */
  idleMs: number;
}

/**
 * 쓸 수 있는 PC에서 온 요청의 상태. 등록 안 된 요청은 여기까지 오지 못한다(gate.ts).
 * - ok: 직원을 고르고 PIN을 넣은 뒤. user는 고른 직원
 * - pin_required: 아직 고르지 않았거나 세션이 끝남
 */
export type AccessState = { state: "ok"; user: UserRow; device: DeviceRow; pin: PinSession } | { state: "pin_required"; device: DeviceRow };

export const USER_COLS = "id, tailscale_login, display_name, role, status";
const DEVICE_COLS = ["id", "kind", "name", "status", "session_epoch"];
/** last_used_at은 이 간격보다 자주 고치지 않는다(매 요청마다 쓰기 방지). */
const TOUCH_INTERVAL = "1 minute";

/** 고른 직원으로 처리하는 요청의 기기와 세션. 감사 기록에 함께 남긴다. */
export const sharedDeviceContext = new AsyncLocalStorage<{ deviceId: number; pinSessionId: number }>();

/** 감사 기록을 남긴다. 한 사람과 대상 직원(data.user_id)의 이름은 지금 이름을 함께 적어, 나중에 이름을 바꾸거나 삭제해도 그대로 보인다. */
export async function audit(db: Queryable, type: string, actor: string | null, data: Record<string, unknown>): Promise<void> {
  const shared = sharedDeviceContext.getStore();
  const full = shared ? { ...data, shared_device_id: shared.deviceId, pin_session_id: shared.pinSessionId } : data;
  await db.query(
    `INSERT INTO audit_logs(type, actor, data, actor_name, target_name)
     VALUES ($1, $2, $3, (SELECT NULLIF(display_name, '') FROM users WHERE tailscale_login = $2), (SELECT NULLIF(display_name, '') FROM users WHERE id = $4))`,
    [type, actor, JSON.stringify(full), typeof data.user_id === "number" ? data.user_id : null],
  );
}

export async function notify(db: Queryable, kind: string, detail: Record<string, unknown>): Promise<void> {
  await db.query("INSERT INTO notifications(kind, detail) VALUES ($1, $2)", [kind, JSON.stringify(detail)]);
}

/**
 * 승인·거부한 결과를 요청한 직원에게 알린다(#47). 요청을 처리한 바로 그 트랜잭션에서, 상태와 사유를 적은 뒤 부른다.
 * 알림에는 번호·종류와 사유가 있는지만. 자기 요청을 스스로 처리했거나 요청한 계정이 없으면 남기지 않는다.
 */
export async function notifyRequester(db: Queryable, approvalId: number, result: "approved" | "rejected"): Promise<void> {
  await db.query(
    `INSERT INTO notifications(kind, detail, user_id)
     SELECT $2, jsonb_build_object('approvalId', a.id, 'type', a.type, 'hasNote', a.decision_note IS NOT NULL), u.id
       FROM approvals a JOIN users u ON u.tailscale_login = a.requested_by
      WHERE a.id = $1 AND a.decided_by IS DISTINCT FROM a.requested_by AND u.status <> 'deleted'`,
    [approvalId, `request_${result}`],
  );
}

/** 메인 PC의 기기 줄. 마이그레이션이 만들어 두고, 없으면(비운 DB) 다시 만든다. */
export async function mainDevice(db: Queryable): Promise<DeviceRow> {
  const read = async () => (await db.query<DeviceRow>(`SELECT ${DEVICE_COLS.join(", ")} FROM devices WHERE kind = 'main'`)).rows[0];
  const found = await read();
  if (found) return found;
  await db.query("INSERT INTO devices(kind, name, status) VALUES ('main', '메인 PC', 'active') ON CONFLICT DO NOTHING");
  return (await read())!;
}

/** 이 PC에 들어올 수 있는 사람이 있는지. 책임자만 쓰는 PC면 고른 사람 가운데 지금 사용 중인 책임자가 있어야 한다. d = devices. */
export const SOMEONE_MAY_USE = `(d.kind <> 'managers' OR EXISTS (
  SELECT 1 FROM device_managers m JOIN users mu ON mu.id = m.user_id WHERE m.device_id = d.id AND mu.role = 'manager' AND mu.status = 'active'))`;
/** 이 직원이 이 PC를 쓸 수 있는지. d = devices, u = users. 사용 중지와 PIN은 따로 본다. */
export const MAY_USE = `(d.kind <> 'managers' OR (u.role = 'manager' AND EXISTS (SELECT 1 FROM device_managers m WHERE m.device_id = d.id AND m.user_id = u.id)))`;

/** 기기 세션 쿠키가 가리키는 기기. 중지·삭제했거나 그 뒤로 판이 올랐거나 들어올 사람이 없으면 null. */
export async function usableDevice(db: Queryable, id: number, epoch: number): Promise<DeviceRow | null> {
  const { rows } = await db.query<DeviceRow>(
    `SELECT ${DEVICE_COLS.map((c) => `d.${c}`).join(", ")} FROM devices d
      WHERE d.id = $1 AND d.session_epoch = $2 AND d.status = 'active' AND d.kind <> 'main' AND ${SOMEONE_MAY_USE}`,
    [id, epoch],
  );
  return rows[0] ?? null;
}

/** 직원이 PIN을 넣고 쓰는 중임을 적는다(목록의 마지막 사용, 오래 안 쓴 PC 알림). 등록한 때와 같으면 아직 안 쓴 PC라 처음 쓸 때는 바로 적는다. */
export async function touchDevice(db: Queryable, id: number, at: Date): Promise<void> {
  await db.query("UPDATE devices SET last_used_at = $2 WHERE id = $1 AND (last_used_at < $2::timestamptz - $3::interval OR last_used_at = registered_at)", [id, at, TOUCH_INTERVAL]);
}
