import { Router } from "express";
import { z } from "zod";
import { audit, notify } from "../access.js";
import type { Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { hashPin, PIN_MAX_FAILS, verifyPin, weakPinReason } from "../pin.js";
import { endPinSessions } from "../pin-session.js";

const pinChangeBody = z.object({ current: z.string().max(32), next: z.string().max(32) });

export function meRouter(pool: Pool, deps: AccessDeps, now: () => Date = () => new Date()): Router {
  const r = Router();

  // 직원을 고르기 전(pin_required)에도 볼 수 있다. 화면은 state로 갈라 그린다.
  // 등록 안 된 PC, 중지·삭제된 PC에서는 여기까지 오지 못하고 401 DEVICE_SESSION이다(gate.ts).
  r.get("/", async (req, res) => {
    const a = await deps.resolve(req);
    const { id, kind, name } = a.device;
    const user = a.state === "ok" ? a.user : null;
    res.json({
      state: a.state,
      user: user && { id: user.id, displayName: user.display_name, role: user.role, status: user.status },
      device: { id, kind, name },
      // id: 이 세션의 번호. 화면이 잠금을 탭끼리 나누고, 서버 확인이 실패해도 그 세션을 가린 채로 두는 데 쓴다.
      pin: a.state === "ok" ? { id: a.pin.id, mustChange: a.pin.mustChange, idleMs: a.pin.idleMs } : null,
    });
  });

  // 내 PIN 바꾸기. 임시 PIN으로 들어온 직원도 쓴다. 지금 PIN을 알아야 한다.
  r.post("/pin", requireAccess(deps, { allowPinChange: true }), async (req, res) => {
    const body = pinChangeBody.parse(req.body);
    const me = req.access!;
    const weak = weakPinReason(body.next);
    if (weak) throw new HttpError(400, "WEAK_PIN", weak);
    if (body.next === body.current) throw new HttpError(400, "SAME_PIN", "지금 PIN과 다른 숫자로 정하세요.");
    const at = now();
    // PIN이 없거나 잠긴 계정이면 해시(느림)를 만들기 전에 돌려보낸다. 확정은 아래 트랜잭션에서 다시 본다.
    const prepare = async () => {
      const { rows } = await pool.query<{ pin_hash: string | null; locked: boolean }>("SELECT pin_hash, pin_locked_at IS NOT NULL AS locked FROM users WHERE id = $1", [me.user.id]);
      const seen = rows[0]?.pin_hash;
      if (!seen) throw new HttpError(409, "NO_PIN", "아직 PIN이 없어요. 책임자에게 임시 PIN을 받으세요.");
      if (rows[0]!.locked) throw new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.");
      const right = await verifyPin(body.current, seen);
      return { seen, nextHash: right ? await hashPin(body.next) : null };
    };
    /** nextHash는 지금 PIN이 맞을 때만 있다. */
    const change = ({ seen, nextHash }: { seen: string; nextHash: string | null }) => withTx(pool, async (c) => {
      const { rows } = await c.query<{ pin_hash: string | null; pin_failed: number; pin_locked_at: Date | null }>(
        "SELECT pin_hash, pin_failed, pin_locked_at FROM users WHERE id = $1 FOR UPDATE",
        [me.user.id],
      );
      const u = rows[0]!;
      if (!u.pin_hash) return new HttpError(409, "NO_PIN", "아직 PIN이 없어요. 책임자에게 임시 PIN을 받으세요.");
      if (u.pin_locked_at) return new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.");
      // 확인하는 사이 이 PC를 중지·삭제했거나 이 세션이 끝났으면 바꾸지도, 틀린 것으로 세지도 않는다. 잡는 순서는 직원 고르기와 같다(직원 → 기기).
      const { rows: live } = await c.query(
        `SELECT 1 FROM devices d JOIN pin_sessions s ON s.device_id = d.id
          WHERE d.id = $1 AND d.status = 'active' AND d.session_epoch = $2 AND s.id = $3 AND s.ended_at IS NULL FOR SHARE OF d`,
        [me.device.id, me.device.session_epoch, me.pin.id],
      );
      if (!live.length) return new HttpError(403, "PIN_REQUIRED", "직원을 고르고 PIN을 넣으세요.");
      if (u.pin_hash !== seen) return "again" as const;
      if (!nextHash) {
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
      await endPinSessions(c, { userId: me.user.id, exceptId: me.pin.id }, "pin_changed", at);
      await audit(c, "pin_changed", me.user.tailscale_login, { user_id: me.user.id });
      return null;
    });
    const outcome = await deps.hub.pinCheck(me.device.id, async () => {
      for (;;) {
        const done = await change(await prepare());
        if (done !== "again") return done;
      }
    });
    if (outcome) throw outcome;
    res.json({ ok: true });
  });

  return r;
}
