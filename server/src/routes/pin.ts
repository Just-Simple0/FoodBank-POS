import { Router } from "express";
import { z } from "zod";
import { audit, MAY_USE, notify, SOMEONE_MAY_USE } from "../access.js";
import type { Pool } from "../db.js";
import { withTx } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { rowId } from "../input.js";
import { dummyPinHash, newSessionToken, PIN_MAX_FAILS, tokenHash, verifyPin } from "../pin.js";
import { readPinCookie, setPinCookie } from "../pin-session.js";

const loginBody = z.object({ userId: rowId, pin: z.string().max(32) });

/**
 * 직원 고르기·PIN 넣기·잠그기. 메인 PC이거나 등록된 PC에서 온 요청만 여기까지 온다(gate.ts).
 * 직원 목록은 그 PC 앞에 앉은 사람에게만 보이고, 이름과 역할·잠김 여부만 준다. 책임자만 쓰는 PC에는 고른 책임자만.
 */
export function pinRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();

  r.get("/staff", async (req, res) => {
    const { rows } = await pool.query<{ id: number; display_name: string; role: string; locked: boolean }>(
      `SELECT u.id, u.display_name, u.role, u.pin_locked_at IS NOT NULL AS locked
         FROM users u JOIN devices d ON d.id = $1
        WHERE u.status = 'active' AND u.pin_hash IS NOT NULL AND ${MAY_USE}
        ORDER BY u.display_name COLLATE "C", u.id`,
      [req.device!.id],
    );
    res.json({ staff: rows.map((u) => ({ id: u.id, name: u.display_name || `직원 ${u.id}`, role: u.role, locked: u.locked })) });
  });

  r.post("/login", async (req, res) => {
    const device = req.device!;
    const body = loginBody.parse(req.body);
    const at = now();
    const oldToken = readPinCookie(req, deps.origin);
    /** seen은 미리 견줘 본 해시, right는 그 결과. 그사이 PIN이 바뀌었으면 null(다시 견줘야 한다). */
    const enter = (seen: string | null, right: boolean) => withTx(pool, async (c) => {
      // 같은 직원에 대한 동시 시도는 한 줄로 세운다(잠금 횟수를 넘겨 맞혀 보지 못하게).
      const { rows } = await c.query<{ id: number; tailscale_login: string | null; role: string; pin_hash: string | null; pin_failed: number; pin_locked_at: Date | null }>(
        `SELECT id, tailscale_login, role, pin_hash, pin_failed, pin_locked_at FROM users
          WHERE id = $1 AND status = 'active' FOR UPDATE`,
        [body.userId],
      );
      // 이 PC가 그사이 중지·삭제됐거나 들어올 사람이 없어졌으면 세션을 만들지 않는다.
      // 중지·삭제와 쓰는 사람 바꾸기는 기기 줄을 FOR UPDATE로 잡으므로 여기서 같은 줄을 FOR SHARE로 잡아 차례를 맞춘다
      // (그쪽이 먼저면 바뀐 상태를 보고 막고, 이쪽이 먼저면 그쪽이 이 세션까지 끝낸다). 직원의 변경은 위에서 잡은 직원 줄이 막는다.
      const { rows: live } = await c.query(
        `SELECT 1 FROM devices d WHERE d.id = $1 AND d.status = 'active' AND d.session_epoch = $2 AND ${SOMEONE_MAY_USE} FOR SHARE OF d`,
        [device.id, device.session_epoch],
      );
      if (!live.length) return { ok: false as const, error: new HttpError(401, "DEVICE_SESSION", "등록된 PC에서만 쓸 수 있어요.") };
      // 이 PC를 쓸 수 있는 사람인지는 기기 줄을 잡은 뒤에 본다. 못 쓰는 사람은 없는 사람과 같은 답이고, 틀린 횟수도 세지 않는다.
      const { rows: may } = await c.query(`SELECT 1 FROM users u JOIN devices d ON d.id = $2 WHERE u.id = $1 AND ${MAY_USE}`, [body.userId, device.id]);
      const u = may.length ? rows[0] : undefined;
      if (!u || !u.pin_hash) {
        return { ok: false as const, error: new HttpError(404, "STAFF_NOT_FOUND", "고를 수 없는 직원이에요. 목록을 새로 고치세요.") };
      }
      if (u.pin_locked_at) {
        return { ok: false as const, error: new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.") };
      }
      if (u.pin_hash !== seen) return null;
      if (!right) {
        const failed = u.pin_failed + 1;
        const locked = failed >= PIN_MAX_FAILS;
        await c.query("UPDATE users SET pin_failed = $2, pin_locked_at = CASE WHEN $3 THEN $4::timestamptz ELSE pin_locked_at END WHERE id = $1", [u.id, failed, locked, at]);
        // 누가 넣었는지는 모른다. 행위자는 비우고 고른 직원은 user_id로 남긴다.
        await audit(c, "pin_failed", null, { user_id: u.id, device_id: device.id, failed });
        if (locked) {
          await audit(c, "pin_locked", null, { user_id: u.id, device_id: device.id });
          await notify(c, "pin_locked", { user_id: u.id, device_id: device.id });
          return { ok: false as const, error: new HttpError(423, "PIN_LOCKED", "PIN을 여러 번 틀려 잠겼어요. 책임자에게 풀어 달라고 하세요.") };
        }
        return {
          ok: false as const,
          error: new HttpError(401, "WRONG_PIN", `PIN이 맞지 않아요. ${PIN_MAX_FAILS - failed}번 더 틀리면 잠겨요.`, { remaining: PIN_MAX_FAILS - failed }),
        };
      }
      await c.query("UPDATE users SET pin_failed = 0, last_seen_at = $2 WHERE id = $1", [u.id, at]);
      // 이 브라우저가 쓰던 세션은 끝낸다(다른 직원으로 바꿔 고를 때).
      if (oldToken) {
        await c.query("UPDATE pin_sessions SET ended_at = $2, end_reason = 'replaced' WHERE token_hash = $1 AND ended_at IS NULL", [tokenHash(oldToken), at]);
      }
      const token = newSessionToken();
      const { rows: s } = await c.query<{ id: number }>(
        "INSERT INTO pin_sessions(token_hash, user_id, device_id, created_at, last_active_at) VALUES ($1, $2, $3, $4, $4) RETURNING id",
        [tokenHash(token), u.id, device.id, at],
      );
      await audit(c, "pin_login", u.tailscale_login, { user_id: u.id, device_id: device.id, pin_session_id: s[0]!.id });
      return { ok: true as const, token, sessionId: s[0]!.id };
    });
    // 해시 계산은 느리므로 DB 연결을 잡기 전에 한다. 고를 수 없는 직원이어도 같은 시간이 걸리게 가짜 해시와 견준다.
    const result = await deps.hub.pinCheck(device.id, async () => {
      for (;;) {
        const { rows } = await pool.query<{ pin_hash: string | null }>(
          `SELECT u.pin_hash FROM users u JOIN devices d ON d.id = $2 WHERE u.id = $1 AND u.status = 'active' AND ${MAY_USE}`,
          [body.userId, device.id],
        );
        const seen = rows[0]?.pin_hash ?? null;
        const done = await enter(seen, await verifyPin(body.pin, seen ?? (await dummyPinHash())));
        if (done) return done;
      }
    });
    if (!result.ok) throw result.error;
    setPinCookie(res, deps.origin, result.token);
    res.json({ ok: true, sessionId: result.sessionId });
  });

  // 잠금 버튼, 또는 화면이 손대지 않은 시간을 알아채고 부른다. 쿠키가 없어도 성공으로 본다.
  // 쿠키는 지우지 않는다. 끝난 세션의 쿠키는 더 통하지 않고(pin-session.ts), 응답이 늦게 도착하면
  // 그사이 같은 브라우저(다른 탭 포함)에서 들어간 다음 직원의 새 쿠키를 지워 버리기 때문이다.
  r.post("/lock", async (req, res) => {
    const token = readPinCookie(req, deps.origin);
    if (token) {
      const at = now();
      await withTx(pool, async (c) => {
        const { rows } = await c.query<{ id: number; user_id: number; device_id: number; login: string | null }>(
          `UPDATE pin_sessions s SET ended_at = $2, end_reason = 'lock'
             FROM users u
            WHERE s.token_hash = $1 AND s.ended_at IS NULL AND u.id = s.user_id
            RETURNING s.id, s.user_id, s.device_id, u.tailscale_login AS login`,
          [tokenHash(token), at],
        );
        const s = rows[0];
        if (s) await audit(c, "pin_lock", s.login, { user_id: s.user_id, device_id: s.device_id, pin_session_id: s.id });
      });
    }
    res.json({ ok: true });
  });

  // 화면을 만지고 있다는 표시. 읽기 외의 요청이라 세션의 마지막 활동 시각이 늘어난다(pin-session.ts).
  r.post("/activity", requireAccess(deps, { allowPinChange: true }), (_req, res) => {
    res.json({ ok: true });
  });

  return r;
}

