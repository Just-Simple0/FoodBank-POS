import { Router } from "express";
import { z } from "zod";
import { audit, countActive, DEVICE_COLS, USER_COLS, type DeviceRow, type UserRow } from "../access.js";
import type { Client, Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { hashPin, isPinShape } from "../pin.js";
import { endPinSessions } from "../pin-session.js";
import { deviceView } from "../views.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const roleSchema = z.enum(["staff", "manager"]);
const approveBody = z.object({ role: roleSchema });
const patchBody = z
  .object({ role: roleSchema.optional(), status: z.enum(["active", "disabled"]).optional() })
  .refine((b) => b.role !== undefined || b.status !== undefined, "role 또는 status가 필요해요.");
const notificationsQuery = z.object({ open: z.enum(["0", "1"]).optional() });
/** 모든 알림에 보이는 기간(일). */
const NOTIFICATION_DAYS = 30;
const pinBody = z.object({ pin: z.string().max(32) });
const sharedBody = z.object({ shared: z.boolean() });
const mainPcUserBody = z.object({
  name: z.string().trim().min(1, "이름을 적으세요.").max(40, "이름은 40자까지예요."),
  role: roleSchema,
  pin: z.string().max(32),
});

type UserListRow = UserRow & {
  approved_at?: Date | null;
  created_at?: Date;
  last_seen_at?: Date | null;
  approved_by_name?: string | null;
  pin_locked_at?: Date | null;
  active_devices?: number;
  has_pin?: boolean;
  pin_must_change?: boolean;
  pin_locked?: boolean;
};

function userView(u: UserListRow) {
  return {
    id: u.id,
    // 사무실 PC 전용 직원은 Tailscale 계정이 없다. 'main-pc:<id>'는 안에서만 쓰는 이름이라 내보내지 않는다.
    login: u.main_pc_only ? null : u.tailscale_login,
    mainPcOnly: u.main_pc_only,
    displayName: u.display_name,
    role: u.role,
    status: u.status,
    approvedAt: u.approved_at ?? null,
    /** 승인한(사무실 PC 전용 직원이면 만든) 책임자. */
    ...(u.approved_by_name ? { approvedByName: u.approved_by_name } : {}),
    createdAt: u.created_at,
    lastSeenAt: u.last_seen_at ?? null,
    activeDevices: u.active_devices,
    // 공용 계정(사무실 PC들이 로그인한 사무실 계정): 이 계정의 기기에서는 직원을 고르고 PIN을 넣는다.
    sharedAccount: u.shared_account,
    // 사무실 PC(공용 계정의 기기)에서 고를 수 있는지: PIN이 있고, 임시 PIN인지, 틀려서 잠겼는지.
    pin: u.has_pin === undefined ? undefined : { set: u.has_pin, mustChange: !!u.pin_must_change, locked: !!u.pin_locked },
    ...(u.pin_locked_at ? { pinLockedAt: u.pin_locked_at } : {}),
  };
}

async function lockUser(c: Client, id: number): Promise<UserRow> {
  // 옮겨 온 예전 계정(Tailscale 계정 없음)은 접속할 수 없어 바꿀 것도 없다. 없는 계정처럼 다룬다.
  const { rows } = await c.query<UserRow>(`SELECT ${USER_COLS} FROM users WHERE id = $1 AND tailscale_login IS NOT NULL FOR UPDATE`, [id]);
  if (!rows[0]) throw new HttpError(404, "USER_NOT_FOUND", "없는 계정이에요.");
  return rows[0];
}

/**
 * 사용 중인 책임자 행을 id 순서로 모두 잠근다.
 * 계정 변경은 항상 이것부터 해서, 두 책임자가 동시에 서로를 내려도 잠금 순서가 엇갈리지 않게 한다.
 */
async function lockActiveManagers(c: Client): Promise<number[]> {
  const { rows } = await c.query<{ id: number }>(
    "SELECT id FROM users WHERE role = 'manager' AND status = 'active' ORDER BY id FOR UPDATE",
  );
  return rows.map((r) => r.id);
}

async function resolvePinLocked(c: Client, userId: number, by: number): Promise<void> {
  await c.query(
    `UPDATE notifications SET resolved_by = $2, resolved_at = now()
      WHERE kind = 'pin_locked' AND resolved_at IS NULL AND detail->>'user_id' = $1::text`,
    [userId, by],
  );
}

export function adminRouter(pool: Pool, deps: AccessDeps, now: () => Date = () => new Date()): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());

  // 옮겨 온 예전 계정은 Tailscale 계정이 없어 접속할 수 없으므로 목록에 넣지 않는다(기록을 잇는 데만 쓴다).
  r.get("/users", async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.tailscale_login, u.display_name, u.role, u.status, u.main_pc_only, u.shared_account, u.approved_at, u.created_at, u.last_seen_at,
              (SELECT count(*) FROM devices d WHERE d.user_id = u.id AND d.status = 'active') AS active_devices,
              u.pin_hash IS NOT NULL AS has_pin, u.pin_must_change, u.pin_locked_at IS NOT NULL AS pin_locked, u.pin_locked_at,
              ab.display_name AS approved_by_name
         FROM users u LEFT JOIN users ab ON ab.id = u.approved_by
        WHERE u.tailscale_login IS NOT NULL
        ORDER BY u.status = 'pending' DESC, u.created_at`,
    );
    res.json({ users: rows.map(userView) });
  });

  // 첫 접속 계정 승인: 역할을 정하고, 대기 중인 기기를 최대 대수까지 등록한다.
  r.post("/users/:id/approve", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { role } = approveBody.parse(req.body);
    const actor = req.access!.user;
    const result = await withTx(pool, async (c) => {
      const u = await lockUser(c, id);
      if (u.status !== "pending") throw new HttpError(409, "NOT_PENDING", "승인 대기 중인 계정이 아니에요.");
      const { rows } = await c.query<UserRow>(
        `UPDATE users SET status = 'active', role = $2, approved_by = $3, approved_at = now()
          WHERE id = $1 RETURNING ${USER_COLS}`,
        [id, role, actor.id],
      );
      const slots = Math.max(0, deps.maxDevices - (await countActive(c, id)));
      const { rows: activated } = await c.query<{ id: number }>(
        `UPDATE devices SET status = 'active'
          WHERE id IN (SELECT id FROM devices WHERE user_id = $1 AND status = 'pending' ORDER BY first_seen LIMIT $2)
          RETURNING id`,
        [id, slots],
      );
      await c.query(
        `UPDATE notifications SET resolved_by = $2, resolved_at = now()
          WHERE kind = 'pending_user' AND resolved_at IS NULL AND detail->>'user_id' = $1::text`,
        [id, actor.id],
      );
      await audit(c, "user_approved", actor.tailscale_login, {
        user_id: id,
        role,
        devices_activated: activated.map((d) => d.id),
      });
      return rows[0]!;
    });
    res.json({ user: userView(result) });
  });

  // 역할 변경, 사용 중지/재개. 계정은 지우지 않는다.
  r.patch("/users/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = patchBody.parse(req.body);
    const actor = req.access!.user;
    const result = await withTx(pool, async (c) => {
      const managers = await lockActiveManagers(c);
      const u = await lockUser(c, id);
      if (u.status === "pending") throw new HttpError(409, "PENDING_USER", "승인 대기 계정은 먼저 승인하세요.");
      const nextRole = body.role ?? u.role;
      if (u.shared_account && nextRole !== "staff") {
        throw new HttpError(409, "SHARED_ACCOUNT", "공용 계정은 담당자여야 해요. 관리 기능은 사무실 PC에서 고른 책임자에게 열려요.");
      }
      const nextStatus = body.status ?? u.status;
      const losesManager = u.role === "manager" && u.status === "active" && (nextRole !== "manager" || nextStatus !== "active");
      if (losesManager && managers.every((m) => m === id)) {
        throw new HttpError(409, "LAST_MANAGER", "책임자가 최소 한 명은 있어야 해요.");
      }
      const { rows } = await c.query<UserRow>(
        `UPDATE users SET role = $2, status = $3 WHERE id = $1 RETURNING ${USER_COLS}`,
        [id, nextRole, nextStatus],
      );
      // 사용 중지하면 그 직원이 사무실 PC에서 연 세션도 같은 트랜잭션에서 끝낸다(다시 사용하게 해도 예전 세션이 살아나지 않게).
      // 공용 계정을 사용 중지하면 그 계정의 기기(사무실 PC)에서 직원들이 연 세션도 모두 끝낸다.
      if (nextStatus === "disabled" && u.status !== "disabled") {
        const at = now();
        await endPinSessions(c, { userId: id }, "user_changed", at);
        if (u.shared_account) await endPinSessions(c, { sharedAccountId: id }, "user_changed", at);
      }
      await audit(c, "user_updated", actor.tailscale_login, {
        user_id: id,
        role: [u.role, nextRole],
        status: [u.status, nextStatus],
      });
      return rows[0]!;
    });
    res.json({ user: userView(result) });
  });

  // 사무실 PC 전용 직원 추가: Tailscale 계정이 없는 직원을 이름과 임시 PIN만으로 만든다.
  // 사무실 PC(공용 계정의 기기)에서 고를 때만 쓸 수 있고, 처음 쓸 때 PIN을 바꿔야 한다.
  r.post("/users", async (req, res) => {
    const body = mainPcUserBody.parse(req.body);
    if (!isPinShape(body.pin)) throw new HttpError(400, "BAD_PIN", "PIN은 숫자 6자리예요.");
    const name = body.name.replace(/\s+/g, " ");
    const actor = req.access!.user;
    const at = now();
    const hash = await hashPin(body.pin);
    const user = await withTx(pool, async (c) => {
      // 같은 이름이 둘이면 직원 고르기 화면에서 헷갈린다. 사용 중이거나 승인 대기인 계정과 겹치면 막는다.
      // 두 책임자가 같은 이름을 동시에 넣는 것은 이름별 잠금으로 막는다.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`main-pc-user:${name.toLowerCase()}`]);
      const { rows: same } = await c.query(
        `SELECT 1 FROM users WHERE tailscale_login IS NOT NULL AND status <> 'disabled' AND lower(display_name) = lower($1)`,
        [name],
      );
      if (same.length) throw new HttpError(409, "NAME_TAKEN", "같은 이름의 계정이 이미 있어요. 구별되게 적어 주세요.");
      const { rows } = await c.query<UserListRow>(
        `WITH n AS (SELECT nextval(pg_get_serial_sequence('users', 'id')) AS id)
         INSERT INTO users(id, tailscale_login, display_name, role, status, approved_by, approved_at, main_pc_only,
                           pin_hash, pin_set_at, pin_must_change)
         SELECT n.id, 'main-pc:' || n.id, $1, $2, 'active', $3, $4, true, $5, $4, true FROM n
         RETURNING ${USER_COLS}, approved_at, created_at, last_seen_at`,
        [name, body.role, actor.id, at, hash],
      );
      const u = rows[0]!;
      await audit(c, "user_created_main_pc", actor.tailscale_login, { user_id: u.id, role: body.role });
      return { ...u, active_devices: 0, has_pin: true, pin_must_change: true, pin_locked: false };
    });
    res.status(201).json({ user: userView(user) });
  });

  // 임시 PIN 주기(처음 주기·잊었을 때·잠겼을 때). 받은 직원은 처음 쓸 때 자기 PIN으로 바꿔야 한다.
  // 그 직원이 공용 기기에 열어 둔 세션은 끝낸다.
  r.post("/users/:id/pin", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { pin } = pinBody.parse(req.body);
    if (!isPinShape(pin)) throw new HttpError(400, "BAD_PIN", "PIN은 숫자 6자리예요.");
    const actor = req.access!.user;
    const at = now();
    const hash = await hashPin(pin);
    await withTx(pool, async (c) => {
      const u = await lockUser(c, id);
      if (u.status !== "active") throw new HttpError(409, "NOT_ACTIVE", "사용 중인 계정에만 PIN을 줄 수 있어요.");
      if (u.shared_account) throw new HttpError(409, "SHARED_ACCOUNT", "공용 계정에는 PIN을 주지 않아요. 사무실 PC에서 고를 직원에게 주세요.");
      await c.query(
        `UPDATE users SET pin_hash = $2, pin_set_at = $3, pin_must_change = true, pin_failed = 0, pin_locked_at = NULL WHERE id = $1`,
        [id, hash, at],
      );
      await endPinSessions(c, { userId: id }, "pin_reset", at);
      await resolvePinLocked(c, id, actor.id);
      await audit(c, "pin_reset", actor.tailscale_login, { user_id: id });
    });
    res.json({ ok: true });
  });

  // 잠긴 PIN 풀기. PIN은 그대로 두고 틀린 횟수만 0으로.
  r.post("/users/:id/pin/unlock", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const actor = req.access!.user;
    await withTx(pool, async (c) => {
      await lockUser(c, id);
      const { rowCount } = await c.query("UPDATE users SET pin_failed = 0, pin_locked_at = NULL WHERE id = $1 AND pin_locked_at IS NOT NULL", [id]);
      if (!rowCount) throw new HttpError(409, "NOT_LOCKED", "잠긴 PIN이 아니에요.");
      await resolvePinLocked(c, id, actor.id);
      await audit(c, "pin_unlocked", actor.tailscale_login, { user_id: id });
    });
    res.json({ ok: true });
  });

  // 공용 계정(사무실 PC들이 로그인한 사무실 Tailscale 계정)으로 정하거나 되돌린다.
  // 공용 계정의 기기는 모두 계정 자신이 아니라 고른 직원으로 쓴다. 사용 중인 담당자 계정만 되고, 내 계정은 안 된다.
  // 공용 계정은 기기 수 제한이 없다. 정할 때는 한도 때문에 기다리던 기기를 모두 등록하고,
  // 되돌릴 때는 먼저 등록한 최대 대수만 남긴다(PIN 없이 그 계정으로 쓰이는 기기가 한도를 넘지 않게). 넘는 기기는 대기로 돌아가 막힌다.
  r.post("/users/:id/shared", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { shared } = sharedBody.parse(req.body);
    const actor = req.access!.user;
    if (id === actor.id) throw new HttpError(409, "SELF", "내 계정은 공용 계정으로 정할 수 없어요.");
    const at = now();
    const user = await withTx(pool, async (c) => {
      const u = await lockUser(c, id);
      if (u.shared_account === shared) throw new HttpError(409, "UNCHANGED", shared ? "이미 공용 계정이에요." : "공용 계정이 아니에요.");
      if (shared) {
        if (u.main_pc_only) throw new HttpError(409, "MAIN_PC_ONLY", "사무실 PC 전용 직원은 공용 계정이 될 수 없어요.");
        if (u.status !== "active") throw new HttpError(409, "NOT_ACTIVE", "사용 중인 계정만 공용 계정으로 정할 수 있어요.");
        if (u.role !== "staff") throw new HttpError(409, "NOT_STAFF", "책임자 계정은 공용 계정으로 정할 수 없어요. 먼저 담당자로 바꾸세요.");
      }
      const { rows } = await c.query<UserListRow>(
        `UPDATE users SET shared_account = $2, pin_hash = CASE WHEN $2 THEN NULL ELSE pin_hash END,
                pin_must_change = CASE WHEN $2 THEN false ELSE pin_must_change END
          WHERE id = $1
          RETURNING ${USER_COLS}, approved_at, created_at, last_seen_at,
                    pin_hash IS NOT NULL AS has_pin, pin_must_change, pin_locked_at IS NOT NULL AS pin_locked`,
        [id, shared],
      );
      // 공용 계정이 되면 이 계정은 직원으로 고를 수 없으니 받아 둔 PIN도 지운다(해시만 비움).
      // 되돌리면 그 기기들에서 열린 직원 세션을 끝낸다(다음 요청부터 공용 계정 자신으로 쓰임).
      if (shared) await endPinSessions(c, { userId: id }, "user_changed", at);
      else await endPinSessions(c, { sharedAccountId: id }, "not_shared", at);
      const { rows: changed } = await c.query<{ id: number }>(
        shared
          ? `UPDATE devices SET status = 'active' WHERE user_id = $1 AND status = 'pending' RETURNING id`
          : `UPDATE devices SET status = 'pending'
              WHERE id IN (SELECT id FROM devices WHERE user_id = $1 AND status = 'active' ORDER BY first_seen, id OFFSET $2)
              RETURNING id`,
        shared ? [id] : [id, deps.maxDevices],
      );
      await audit(c, "account_shared", actor.tailscale_login, {
        user_id: id,
        shared,
        ...(changed.length ? { [shared ? "devices_activated" : "devices_waiting"]: changed.map((d) => d.id) } : {}),
      });
      return { ...rows[0]!, active_devices: await countActive(c, id) };
    });
    res.json({ user: userView(user) });
  });

  r.get("/users/:id/devices", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<DeviceRow>(
      `SELECT ${DEVICE_COLS} FROM devices WHERE user_id = $1 ORDER BY status = 'revoked', first_seen`,
      [id],
    );
    res.json({ devices: rows.map((d) => deviceView(d, req.access!.device.id)) });
  });

  // 책임자의 기기 해제. 행은 지우지 않고 revoked로 남기며, 그 기기는 다시 허용하기 전까지 자동 등록되지 않는다
  // (잃어버린 기기를 막는 용도). 본인이 해제한 기기와 다른 점.
  r.post("/devices/:id/revoke", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const actor = req.access!;
    if (id === actor.device.id) throw new HttpError(409, "CURRENT_DEVICE", "지금 쓰는 기기는 해제할 수 없어요.");
    const device = await withTx(pool, async (c) => {
      const { rows } = await c.query<DeviceRow>(
        `UPDATE devices SET status = 'revoked', revoked_by = $2, revoked_at = now(), blocked = true
          WHERE id = $1 AND status <> 'revoked' RETURNING ${DEVICE_COLS}`,
        [id, actor.user.id],
      );
      const d = rows[0];
      if (!d) throw new HttpError(404, "DEVICE_NOT_FOUND", "해제할 기기가 없어요.");
      await audit(c, "device_revoked", actor.user.tailscale_login, { user_id: d.user_id, device_id: d.id, by: "manager" });
      return d;
    });
    res.json({ device: deviceView(device) });
  });

  // 책임자가 막아 둔 기기를 다시 허용한다. 해제 기록은 그대로 두고, 다음 접속 때 자리가 있으면 새로 등록된다.
  r.post("/devices/:id/unblock", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const actor = req.access!;
    const device = await withTx(pool, async (c) => {
      const { rows } = await c.query<DeviceRow>(
        `UPDATE devices SET blocked = false WHERE id = $1 AND blocked RETURNING ${DEVICE_COLS}`,
        [id],
      );
      const d = rows[0];
      if (!d) throw new HttpError(404, "DEVICE_NOT_FOUND", "막아 둔 기기가 아니에요.");
      await audit(c, "device_unblocked", actor.user.tailscale_login, { user_id: d.user_id, device_id: d.id });
      return d;
    });
    res.json({ device: deviceView(device) });
  });

  // 확인 안 한 알림은 기간·개수와 상관없이 확인할 때까지 보인다. 모든 알림은 최근 30일까지만 보이고, 지난 것도 지우지는 않는다(#44).
  r.get("/notifications", async (req, res) => {
    const { open } = notificationsQuery.parse(req.query);
    const { rows } = await pool.query(
      `SELECT id, kind, detail, created_at, resolved_by, resolved_at FROM notifications
        WHERE user_id IS NULL AND ($1::boolean IS NULL OR (resolved_at IS NULL) = $1)
          AND (resolved_at IS NULL OR created_at >= $2)
        ORDER BY created_at DESC, id DESC`,
      [open === undefined ? null : open === "1", new Date(now().getTime() - NOTIFICATION_DAYS * 86_400_000)],
    );
    res.json({
      notifications: rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        detail: n.detail,
        createdAt: n.created_at,
        resolvedBy: n.resolved_by,
        resolvedAt: n.resolved_at,
      })),
    });
  });

  // 알림을 확인 처리한다(지우지 않음).
  r.post("/notifications/:id/resolve", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rowCount } = await pool.query(
      "UPDATE notifications SET resolved_by = $2, resolved_at = now() WHERE id = $1 AND user_id IS NULL AND resolved_at IS NULL",
      [id, req.access!.user.id],
    );
    if (!rowCount) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "열린 알림이 아니에요.");
    res.json({ ok: true });
  });

  return r;
}
