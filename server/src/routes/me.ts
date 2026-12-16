import { Router } from "express";
import { z } from "zod";
import { audit, DEVICE_COLS, notify, type DeviceRow } from "../access.js";
import type { Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { deviceView } from "../views.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });

export function meRouter(pool: Pool, deps: AccessDeps): Router {
  const r = Router();

  // 승인 대기·차단 상태여도 볼 수 있다. 화면은 state로 갈라 그린다.
  r.get("/", async (req, res) => {
    const access = await deps.resolve(req);
    const { user } = access;
    res.json({
      state: access.state,
      user: {
        id: user.id,
        login: user.tailscale_login,
        displayName: user.display_name,
        role: user.role,
        status: user.status,
      },
      device: access.state === "ok" ? deviceView(access.device) : null,
      maxDevices: deps.maxDevices,
      activeDevices: access.state === "device_limit" ? access.activeDevices : undefined,
    });
  });

  r.get("/devices", requireAccess(deps), async (req, res) => {
    const { rows } = await pool.query<DeviceRow>(
      `SELECT ${DEVICE_COLS} FROM devices WHERE user_id = $1 ORDER BY status = 'revoked', first_seen`,
      [req.access!.user.id],
    );
    res.json({ devices: rows.map((d) => deviceView(d, req.access!.device.id)) });
  });

  // 본인 기기 해제. 지금 쓰는 기기는 해제할 수 없다(다음 요청에 바로 다시 등록되므로).
  r.post("/devices/:id/revoke", requireAccess(deps), async (req, res) => {
    const { id } = idParam.parse(req.params);
    const me = req.access!;
    if (id === me.device.id) throw new HttpError(409, "CURRENT_DEVICE", "지금 쓰는 기기는 해제할 수 없어요.");

    const device = await withTx(pool, async (c) => {
      const { rows } = await c.query<DeviceRow>(
        `UPDATE devices SET status = 'revoked', revoked_by = $2, revoked_at = now()
          WHERE id = $1 AND user_id = $2 AND status <> 'revoked'
          RETURNING ${DEVICE_COLS}`,
        [id, me.user.id],
      );
      const d = rows[0];
      if (!d) throw new HttpError(404, "DEVICE_NOT_FOUND", "해제할 수 있는 내 기기가 아니에요.");
      await notify(c, "device_self_revoked", { user_id: me.user.id, device_id: d.id, node_name: d.node_name });
      await audit(c, "device_revoked", me.user.tailscale_login, { user_id: me.user.id, device_id: d.id, by: "self" });
      return d;
    });
    res.json({ device: deviceView(device, me.device.id) });
  });

  return r;
}
