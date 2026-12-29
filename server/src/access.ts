import { AsyncLocalStorage } from "node:async_hooks";
import type { Client, Pool, Queryable } from "./db.js";
import { withTx } from "./db.js";
import type { Identity } from "./identity.js";

export type Role = "staff" | "manager";
export type UserStatus = "pending" | "active" | "disabled";
export type DeviceStatus = "pending" | "active" | "revoked";

export interface UserRow {
  id: number;
  tailscale_login: string;
  display_name: string;
  role: Role;
  status: UserStatus;
  /** 사무실 PC 전용 직원: Tailscale 계정 없이 책임자가 이름과 임시 PIN으로 만든 계정. tailscale_login은 'main-pc:<id>'. */
  main_pc_only: boolean;
  /** 공용 계정(사무실 PC들이 함께 로그인하는 사무실 계정): 이 계정의 기기는 모두 직원을 고르고 PIN을 넣어야 쓰고, 기기 수 제한이 없다. */
  shared_account: boolean;
}

export interface DeviceRow {
  id: number;
  user_id: number;
  node_id: string;
  node_name: string;
  os: string;
  status: DeviceStatus;
  first_seen: Date;
  last_seen: Date;
  revoked_by: number | null;
  revoked_at: Date | null;
  blocked: boolean;
}

/** 공용 기기에서 고른 직원으로 쓰는 중이면 그 세션. */
export interface PinSession {
  id: number;
  /** 책임자가 준 임시 PIN이라 바꾸기 전에는 PIN 바꾸기만 할 수 있다. */
  mustChange: boolean;
  /** 손대지 않으면 잠기는 시간(역할마다 다름). */
  idleMs: number;
}

/**
 * 요청 하나의 접근 상태.
 * - ok: 승인된 계정 + 등록된 기기
 * - pending_user: 책임자 승인 대기
 * - disabled: 사용 중지된 계정
 * - device_limit: 등록 기기가 이미 최대(기존 기기를 해제해야 함). 공용 계정에는 없다
 * - device_conflict: 이 기기가 다른 계정에 등록돼 있음(책임자가 해제해야 함)
 * - device_blocked: 책임자가 해제한 기기(책임자가 다시 허용해야 함)
 * - pin_required: 공용 계정의 기기(사무실 PC)인데 아직 직원을 고르지 않았거나 세션이 끝남. user는 공용 계정
 * 사무실 PC에서 직원을 고른 뒤의 ok는 user가 고른 직원이고 pin이 있다.
 */
export type AccessState =
  | { state: "ok"; user: UserRow; device: DeviceRow; pin?: PinSession }
  | { state: "pin_required"; user: UserRow; device: DeviceRow }
  | { state: "pending_user"; user: UserRow }
  | { state: "disabled"; user: UserRow }
  | { state: "device_limit"; user: UserRow; activeDevices: number }
  | { state: "device_conflict"; user: UserRow }
  | { state: "device_blocked"; user: UserRow };

const USER_COLS = "id, tailscale_login, display_name, role, status, main_pc_only, shared_account";
const DEVICE_COLS = "id, user_id, node_id, node_name, os, status, first_seen, last_seen, revoked_by, revoked_at, blocked";
/** last_seen은 이 간격보다 자주 고치지 않는다(매 요청마다 쓰기 방지). */
const TOUCH_INTERVAL = "1 minute";

/** 공용 기기에서 고른 직원으로 처리하는 요청이면 그 기기와 세션. 감사 기록에 함께 남긴다. */
export const sharedDeviceContext = new AsyncLocalStorage<{ deviceId: number; pinSessionId: number }>();

export async function audit(db: Queryable, type: string, actor: string | null, data: Record<string, unknown>): Promise<void> {
  const shared = sharedDeviceContext.getStore();
  const full = shared ? { ...data, shared_device_id: shared.deviceId, pin_session_id: shared.pinSessionId } : data;
  await db.query("INSERT INTO audit_logs(type, actor, data) VALUES ($1, $2, $3)", [type, actor, JSON.stringify(full)]);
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
      WHERE a.id = $1 AND a.decided_by IS DISTINCT FROM a.requested_by`,
    [approvalId, `request_${result}`],
  );
}

async function touchDevice(db: Queryable, device: DeviceRow, id: Identity): Promise<void> {
  await db.query(
    `UPDATE devices SET last_seen = now(), node_name = $2, os = $3
      WHERE id = $1 AND (last_seen < now() - $4::interval OR node_name <> $2 OR os <> $3)`,
    [device.id, id.node.name, id.node.os, TOUCH_INTERVAL],
  );
  await db.query(
    `UPDATE users SET last_seen_at = now()
      WHERE id = $1 AND (last_seen_at IS NULL OR last_seen_at < now() - $2::interval)`,
    [device.user_id, TOUCH_INTERVAL],
  );
}

/** 이미 승인된 계정이 등록된 기기로 들어오는 보통의 경우. 잠금 없이 한 번에 확인. */
async function fastPath(pool: Pool, id: Identity): Promise<AccessState | null> {
  const { rows } = await pool.query<UserRow & { d: DeviceRow | null }>(
    `SELECT ${USER_COLS.split(", ").map((c) => `u.${c}`).join(", ")}, to_jsonb(d) AS d
       FROM users u
       LEFT JOIN devices d ON d.user_id = u.id AND d.node_id = $2 AND d.status = 'active'
      WHERE u.tailscale_login = $1`,
    [id.login, id.node.id],
  );
  const row = rows[0];
  if (!row || row.status !== "active" || !row.d) return null;
  const { d, ...user } = row;
  const device: DeviceRow = {
    ...d,
    first_seen: new Date(d.first_seen),
    last_seen: new Date(d.last_seen),
    revoked_at: d.revoked_at ? new Date(d.revoked_at) : null,
  };
  await touchDevice(pool, device, id);
  return { state: "ok", user, device };
}

async function liveDeviceForNode(c: Client, nodeId: string): Promise<DeviceRow | undefined> {
  const { rows } = await c.query<DeviceRow>(
    `SELECT ${DEVICE_COLS} FROM devices WHERE node_id = $1 AND status <> 'revoked' FOR UPDATE`,
    [nodeId],
  );
  return rows[0];
}

/** 책임자가 해제해 막아 둔 노드인지. 다시 허용하기 전까지 자동 등록하지 않는다. */
async function isBlockedNode(c: Queryable, nodeId: string): Promise<boolean> {
  const { rows } = await c.query("SELECT 1 FROM devices WHERE node_id = $1 AND blocked LIMIT 1", [nodeId]);
  return rows.length > 0;
}

async function countActive(c: Queryable, userId: number): Promise<number> {
  const { rows } = await c.query<{ n: number }>(
    "SELECT count(*) AS n FROM devices WHERE user_id = $1 AND status = 'active'",
    [userId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * 계정·기기 상태를 확인하고 필요하면 등록한다.
 * 처음 보는 계정은 승인 대기로 만들고 책임자 알림을 남긴다.
 * 승인된 계정의 새 기기는 최대 대수까지 자동 등록한다. 공용 계정은 사무실 PC가 몇 대든 모두 등록한다
 * (기기를 등록해도 직원을 고르고 PIN을 넣어야 쓸 수 있다).
 * 이 함수는 어떤 행도 지우지 않는다.
 */
export async function resolveAccess(pool: Pool, id: Identity, maxDevices: number): Promise<AccessState> {
  const fast = await fastPath(pool, id);
  if (fast) return fast;

  return withTx(pool, async (c) => {
    // 같은 계정의 동시 첫 접속은 UNIQUE(tailscale_login)로 하나만 생긴다.
    const inserted = await c.query<{ id: number }>(
      `INSERT INTO users(tailscale_login, display_name, role, status)
       VALUES ($1, $2, 'staff', 'pending')
       ON CONFLICT (tailscale_login) DO NOTHING
       RETURNING id`,
      [id.login, id.displayName],
    );
    if (inserted.rows[0]) {
      const userId = inserted.rows[0].id;
      await notify(c, "pending_user", { user_id: userId });
      await audit(c, "user_first_access", null, { user_id: userId });
    }

    // 계정 행을 잠가 같은 계정의 기기 등록을 한 줄로 세운다(최대 대수 검사).
    const { rows: users } = await c.query<UserRow>(
      `SELECT ${USER_COLS} FROM users WHERE tailscale_login = $1 FOR UPDATE`,
      [id.login],
    );
    const user = users[0];
    if (!user) throw new Error("user row missing after upsert");

    if (user.status === "disabled") return { state: "disabled", user };

    const existing = await liveDeviceForNode(c, id.node.id);
    if (existing && existing.user_id !== user.id) return { state: "device_conflict", user };
    if (!existing && (await isBlockedNode(c, id.node.id))) return { state: "device_blocked", user };

    if (user.status === "pending") {
      // 승인 전에는 접속한 기기를 대기 상태로만 기록한다.
      if (existing) {
        await touchDevice(c, existing, id);
      } else {
        await c.query(
          `INSERT INTO devices(user_id, node_id, node_name, os, status) VALUES ($1, $2, $3, $4, 'pending')`,
          [user.id, id.node.id, id.node.name, id.node.os],
        );
      }
      return { state: "pending_user", user };
    }

    // 승인된 계정
    if (existing?.status === "active") {
      await touchDevice(c, existing, id);
      return { state: "ok", user, device: existing };
    }

    if (!user.shared_account) {
      const active = await countActive(c, user.id);
      if (active >= maxDevices) return { state: "device_limit", user, activeDevices: active };
    }

    let device: DeviceRow;
    if (existing) {
      const { rows } = await c.query<DeviceRow>(
        `UPDATE devices SET status = 'active', last_seen = now(), node_name = $2, os = $3
          WHERE id = $1 RETURNING ${DEVICE_COLS}`,
        [existing.id, id.node.name, id.node.os],
      );
      device = rows[0]!;
    } else {
      const { rows } = await c.query<DeviceRow>(
        `INSERT INTO devices(user_id, node_id, node_name, os, status)
         VALUES ($1, $2, $3, $4, 'active') RETURNING ${DEVICE_COLS}`,
        [user.id, id.node.id, id.node.name, id.node.os],
      );
      device = rows[0]!;
    }
    await audit(c, "device_registered", id.login, { user_id: user.id, device_id: device.id });
    await c.query("UPDATE users SET last_seen_at = now() WHERE id = $1", [user.id]);
    return { state: "ok", user, device };
  });
}

export { countActive, DEVICE_COLS, USER_COLS };
