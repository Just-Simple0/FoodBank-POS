import { Router } from "express";
import { z } from "zod";
import { audit, countActive, DEVICE_COLS, USER_COLS, type DeviceRow, type UserRow } from "../access.js";
import type { Client, Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { deviceView } from "../views.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const roleSchema = z.enum(["staff", "manager"]);
const approveBody = z.object({ role: roleSchema });
const patchBody = z
  .object({ role: roleSchema.optional(), status: z.enum(["active", "disabled"]).optional() })
  .refine((b) => b.role !== undefined || b.status !== undefined, "role 또는 status가 필요해요.");
const usersQuery = z.object({ status: z.enum(["pending", "active", "disabled"]).optional() });
const notificationsQuery = z.object({ open: z.enum(["0", "1"]).optional() });

function userView(u: UserRow & { approved_at?: Date | null; created_at?: Date; last_seen_at?: Date | null; active_devices?: number }) {
  return {
    id: u.id,
    login: u.tailscale_login,
    displayName: u.display_name,
    role: u.role,
    status: u.status,
    approvedAt: u.approved_at ?? null,
    createdAt: u.created_at,
    lastSeenAt: u.last_seen_at ?? null,
    activeDevices: u.active_devices,
  };
}

async function lockUser(c: Client, id: number): Promise<UserRow> {
  // 옮겨 온 예전 계정(Tailscale 계정 없음)은 접속할 수 없어 바꿀 것도 없다. 없는 계정처럼 다룬다.
  const { rows } = await c.query<UserRow>(`SELECT ${USER_COLS} FROM users WHERE id = $1 AND tailscale_login IS NOT NULL FOR UPDATE`, [id]);
  if (!rows[0]) throw new HttpError(404, "USER_NOT_FOUND", "없는 계정이에요.");
  return rows[0];
}

/**
 * 사용 중인 관리직 행을 id 순서로 모두 잠근다.
 * 계정 변경은 항상 이것부터 해서, 두 관리직이 동시에 서로를 내려도 잠금 순서가 엇갈리지 않게 한다.
 */
async function lockActiveManagers(c: Client): Promise<number[]> {
  const { rows } = await c.query<{ id: number }>(
    "SELECT id FROM users WHERE role = 'manager' AND status = 'active' ORDER BY id FOR UPDATE",
  );
  return rows.map((r) => r.id);
}

export function adminRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());

  // 옮겨 온 예전 계정은 Tailscale 계정이 없어 접속할 수 없으므로 목록에 넣지 않는다(기록을 잇는 데만 쓴다).
  r.get("/users", async (req, res) => {
    const { status } = usersQuery.parse(req.query);
    const { rows } = await pool.query(
      `SELECT u.id, u.tailscale_login, u.display_name, u.role, u.status, u.approved_at, u.created_at, u.last_seen_at,
              (SELECT count(*) FROM devices d WHERE d.user_id = u.id AND d.status = 'active') AS active_devices
         FROM users u
        WHERE u.tailscale_login IS NOT NULL AND ($1::text IS NULL OR u.status = $1)
        ORDER BY u.status = 'pending' DESC, u.created_at`,
      [status ?? null],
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
      const nextStatus = body.status ?? u.status;
      const losesManager = u.role === "manager" && u.status === "active" && (nextRole !== "manager" || nextStatus !== "active");
      if (losesManager && managers.every((m) => m === id)) {
        throw new HttpError(409, "LAST_MANAGER", "관리직이 최소 한 명은 있어야 해요.");
      }
      const { rows } = await c.query<UserRow>(
        `UPDATE users SET role = $2, status = $3 WHERE id = $1 RETURNING ${USER_COLS}`,
        [id, nextRole, nextStatus],
      );
      await audit(c, "user_updated", actor.tailscale_login, {
        user_id: id,
        role: [u.role, nextRole],
        status: [u.status, nextStatus],
      });
      return rows[0]!;
    });
    res.json({ user: userView(result) });
  });

  r.get("/users/:id/devices", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<DeviceRow>(
      `SELECT ${DEVICE_COLS} FROM devices WHERE user_id = $1 ORDER BY status = 'revoked', first_seen`,
      [id],
    );
    res.json({ devices: rows.map((d) => deviceView(d, req.access!.device.id)) });
  });

  // 관리직의 기기 해제. 행은 지우지 않고 revoked로 남기며, 그 기기는 다시 허용하기 전까지 자동 등록되지 않는다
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

  // 관리직이 막아 둔 기기를 다시 허용한다. 해제 기록은 그대로 두고, 다음 접속 때 자리가 있으면 새로 등록된다.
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

  r.get("/notifications", async (req, res) => {
    const { open } = notificationsQuery.parse(req.query);
    const { rows } = await pool.query(
      `SELECT id, kind, detail, created_at, resolved_by, resolved_at FROM notifications
        WHERE ($1::boolean IS NULL OR (resolved_at IS NULL) = $1)
        ORDER BY created_at DESC LIMIT 200`,
      [open === undefined ? null : open === "1"],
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
      "UPDATE notifications SET resolved_by = $2, resolved_at = now() WHERE id = $1 AND resolved_at IS NULL",
      [id, req.access!.user.id],
    );
    if (!rowCount) throw new HttpError(404, "NOTIFICATION_NOT_FOUND", "열린 알림이 아니에요.");
    res.json({ ok: true });
  });

  return r;
}
