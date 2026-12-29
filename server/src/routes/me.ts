import { Router } from "express";
import { z } from "zod";
import { audit, DEVICE_COLS, notify, type DeviceRow } from "../access.js";
import type { Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { hashPin, PIN_MAX_FAILS, verifyPin, weakPinReason } from "../pin.js";
import { endPinSessions } from "../pin-session.js";
import { deviceView } from "../views.js";

const idParam = z.object({ id: z.coerce.number().int().positive() });
const pinChangeBody = z.object({ current: z.string().max(32), next: z.string().max(32) });

export function meRouter(pool: Pool, deps: AccessDeps, now: () => Date = () => new Date()): Router {
  const r = Router();

  // 승인 대기·차단 상태여도 볼 수 있다. 화면은 state로 갈라 그린다.
  r.get("/", async (req, res) => {
    const access = await deps.resolve(req);
    const { user } = access;
    // 내 정보의 PIN 바꾸기를 보일지(책임자에게 PIN을 받은 계정만).
    const pinSet =
      access.state === "ok" ? (await pool.query<{ set: boolean }>("SELECT pin_hash IS NOT NULL AS set FROM users WHERE id = $1", [user.id])).rows[0]?.set === true : false;
    res.json({
      state: access.state,
      user: {
        id: user.id,
        login: user.main_pc_only ? null : user.tailscale_login,
        mainPcOnly: user.main_pc_only,
        displayName: user.display_name,
        role: user.role,
        status: user.status,
        pinSet,
      },
      device: access.state === "ok" || access.state === "pin_required" ? deviceView(access.device) : null,
      // 이 기기의 이름. 막힘 화면에서 어느 기기로 들어왔는지 본인에게 보인다(그 상태에서는 device가 없다).
      deviceName: req.identity?.node.name ?? null,
      // 공용 계정의 기기(사무실 PC)면 true. pin_required면 직원 고르기 화면을, ok면 고른 직원의 세션 정보(pin)를 쓴다.
      shared: access.state === "pin_required" || (access.state === "ok" && !!access.pin),
      // id: 이 세션의 번호. 화면이 잠금을 탭끼리 나누고, 서버 확인이 실패해도 그 세션을 가린 채로 두는 데 쓴다.
      pin: access.state === "ok" && access.pin ? { id: access.pin.id, mustChange: access.pin.mustChange, idleMs: access.pin.idleMs } : null,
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

  // 내 PIN 바꾸기. 공용 기기에서 임시 PIN으로 들어온 직원도, 개인 기기에서도 쓴다. 지금 PIN을 알아야 한다.
  r.post("/pin", requireAccess(deps, { allowPinChange: true }), async (req, res) => {
    const body = pinChangeBody.parse(req.body);
    const me = req.access!;
    const weak = weakPinReason(body.next);
    if (weak) throw new HttpError(400, "WEAK_PIN", weak);
    if (body.next === body.current) throw new HttpError(400, "SAME_PIN", "지금 PIN과 다른 숫자로 정하세요.");
    const at = now();
    // PIN이 없거나 잠긴 계정이면 해시(느림)를 만들기 전에 돌려보낸다. 확정은 아래 트랜잭션에서 다시 본다.
    const { rows: pre } = await pool.query<{ has: boolean; locked: boolean }>(
      "SELECT pin_hash IS NOT NULL AS has, pin_locked_at IS NOT NULL AS locked FROM users WHERE id = $1",
      [me.user.id],
    );
    if (!pre[0]?.has) throw new HttpError(409, "NO_PIN", "아직 PIN이 없어요. 책임자에게 임시 PIN을 받으세요.");
    if (pre[0].locked) throw new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.");
    const nextHash = await hashPin(body.next);
    const outcome = await withTx(pool, async (c) => {
      const { rows } = await c.query<{ pin_hash: string | null; pin_failed: number; pin_locked_at: Date | null }>(
        "SELECT pin_hash, pin_failed, pin_locked_at FROM users WHERE id = $1 FOR UPDATE",
        [me.user.id],
      );
      const u = rows[0]!;
      if (!u.pin_hash) return new HttpError(409, "NO_PIN", "아직 PIN이 없어요. 책임자에게 임시 PIN을 받으세요.");
      if (u.pin_locked_at) return new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.");
      if (!(await verifyPin(body.current, u.pin_hash))) {
        // 지금 PIN을 틀린 것도 직원 고르기와 같은 횟수로 센다(여기서 맞혀 보지 못하게).
        const failed = u.pin_failed + 1;
        const locked = failed >= PIN_MAX_FAILS;
        await c.query("UPDATE users SET pin_failed = $2, pin_locked_at = CASE WHEN $3 THEN $4::timestamptz ELSE pin_locked_at END WHERE id = $1", [me.user.id, failed, locked, at]);
        await audit(c, "pin_failed", me.user.tailscale_login, { user_id: me.user.id, device_id: me.device.id, failed, during: "change" });
        if (locked) {
          await audit(c, "pin_locked", me.user.tailscale_login, { user_id: me.user.id, device_id: me.device.id });
          await notify(c, "pin_locked", { user_id: me.user.id, device_id: me.device.id });
          await endPinSessions(c, { userId: me.user.id }, "user_changed", at);
          return new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.");
        }
        return new HttpError(401, "WRONG_PIN", `지금 PIN이 맞지 않아요. ${PIN_MAX_FAILS - failed}번 더 틀리면 잠겨요.`, { remaining: PIN_MAX_FAILS - failed });
      }
      await c.query(
        "UPDATE users SET pin_hash = $2, pin_set_at = $3, pin_must_change = false, pin_failed = 0 WHERE id = $1",
        [me.user.id, nextHash, at],
      );
      // 다른 곳(다른 브라우저)에 열려 있던 내 세션은 끝낸다. 지금 쓰는 세션은 그대로.
      await endPinSessions(c, { userId: me.user.id, exceptId: me.pin?.id }, "pin_changed", at);
      await audit(c, "pin_changed", me.user.tailscale_login, { user_id: me.user.id });
      return null;
    });
    if (outcome) throw outcome;
    res.json({ ok: true });
  });

  return r;
}
