import { Router } from "express";
import { z } from "zod";
import { audit, MAY_USE, USER_COLS, type UserRow } from "../access.js";
import type { Client, Pool, Queryable } from "../db.js";
import { withTx } from "../db.js";
import { cancelBrokenInvites, forgetInvites, lockInvites } from "../device-store.js";
import { HttpError } from "../errors.js";
import { requireAccess, requireManager, type AccessDeps } from "../gate.js";
import { idParam } from "../input.js";
import { hashPin, isPinShape } from "../pin.js";
import { clearPinTries, LOCKED_HERE } from "../pin-lock.js";
import { endPinSessions } from "../pin-session.js";
import { stillManager } from "../still-manager.js";
import { text } from "../text.js";

const roleSchema = z.enum(["staff", "manager"]);
const nameSchema = text()
  .transform((n) => n.replace(/\s+/g, " ").trim())
  .pipe(z.string().min(1, "이름을 적으세요.").max(40, "이름은 40자까지예요."));
const patchBody = z
  .object({ name: nameSchema.optional(), role: roleSchema.optional(), status: z.enum(["active", "disabled"]).optional() })
  .refine((b) => b.name !== undefined || b.role !== undefined || b.status !== undefined, "name, role, status 가운데 하나가 필요해요.");
const notificationsQuery = z.object({ open: z.enum(["0", "1"]).optional() });
/** 모든 알림에 보이는 기간(일). */
const NOTIFICATION_DAYS = 30;
const pinBody = z.object({ pin: z.string().max(32) });
const newUserBody = z.object({
  name: nameSchema,
  role: roleSchema,
  pin: z.string().max(32),
});

interface UserListRow extends UserRow {
  created_at: Date;
  approved_by_name: string | null;
  has_pin: boolean;
  pin_must_change: boolean;
  pin_locks: { device: string; at: string }[];
  last_login_at: Date | null;
  last_login_device: string | null;
  manager_devices: { id: number; name: string; sole: boolean }[];
}

/** 화면에 적는 한 가지 상태. 여럿이면 앞의 것: 사용 중지 > 잠김 > PIN 없음 > 임시 PIN > 사용 중. */
function stateOf(u: UserListRow) {
  if (u.status !== "active") return "disabled";
  if (u.pin_locks.length) return "locked";
  if (!u.has_pin) return "no_pin";
  return u.pin_must_change ? "temp" : "active";
}

function userView(u: UserListRow) {
  return {
    id: u.id,
    displayName: u.display_name,
    role: u.role,
    status: u.status,
    state: stateOf(u),
    createdAt: u.created_at,
    /** 이 직원을 만든 책임자. */
    ...(u.approved_by_name ? { approvedByName: u.approved_by_name } : {}),
    /** PIN으로 들어온 마지막 때와 그 PC(지금 이름). */
    lastLoginAt: u.last_login_at,
    lastLoginDevice: u.last_login_device,
    pin: { set: u.has_pin, mustChange: u.pin_must_change, locked: u.pin_locks.length > 0 },
    /** PIN을 다 틀려 잠긴 PC와 그때(잠긴 순서). 다른 PC에서는 그대로 쓴다. */
    pinLocks: u.pin_locks,
    /** 이 책임자를 고른 '책임자만 쓰는 PC'. sole: 이 사람이 빠지면 아무도 못 쓰는 PC. 지금 들어올 수 있는 책임자가 아니면 비어 있다. */
    managerDevices: u.manager_devices,
  };
}

/** 직원 목록. 삭제한 직원과, 옮겨 온 예전 계정(기록을 잇는 데만 쓴다)은 넣지 않는다. */
async function listUsers(db: Queryable, onlyId?: number) {
  const { rows } = await db.query<UserListRow>(
    `SELECT u.id, u.tailscale_login, u.display_name, u.role, u.status, u.created_at,
            u.pin_hash IS NOT NULL AS has_pin, u.pin_must_change,
            COALESCE((SELECT json_agg(json_build_object('device', d.name, 'at', t.locked_at) ORDER BY t.locked_at, d.id)
                        FROM pin_tries t JOIN devices d ON d.id = t.device_id WHERE t.user_id = u.id AND t.locked_at IS NOT NULL), '[]') AS pin_locks,
            ab.display_name AS approved_by_name, l.created_at AS last_login_at, l.name AS last_login_device,
            COALESCE((SELECT json_agg(json_build_object('id', d.id, 'name', d.name, 'sole', NOT EXISTS (
                        SELECT 1 FROM device_managers o JOIN users ou ON ou.id = o.user_id
                         WHERE o.device_id = d.id AND o.user_id <> u.id AND ou.role = 'manager' AND ou.status = 'active')) ORDER BY d.name COLLATE "C", d.id)
                        FROM device_managers m JOIN devices d ON d.id = m.device_id
                       WHERE m.user_id = u.id AND d.kind = 'managers' AND d.status <> 'deleted' AND u.role = 'manager' AND u.status = 'active'), '[]') AS manager_devices
       FROM users u LEFT JOIN users ab ON ab.id = u.approved_by
       LEFT JOIN LATERAL (
         SELECT p.created_at, d.name FROM pin_sessions p JOIN devices d ON d.id = p.device_id WHERE p.user_id = u.id ORDER BY p.created_at DESC LIMIT 1
       ) l ON true
      WHERE u.tailscale_login IS NOT NULL AND u.status <> 'deleted' AND ($1::bigint IS NULL OR u.id = $1)
      ORDER BY u.created_at, u.id`,
    [onlyId ?? null],
  );
  return rows.map(userView);
}

/**
 * 같은 이름이 둘이면 직원 고르기와 기록에서 헷갈린다. 다른 직원과 겹치면 막는다. 삭제한 직원의 이름은 다시 쓸 수 있다.
 * 두 책임자가 같은 이름을 동시에 넣는 것은 이름별 잠금으로 막는다(다른 줄을 잡기 전에 먼저 잡는다).
 */
async function checkStaffName(c: Client, name: string, exceptId: number | null = null): Promise<void> {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`main-pc-user:${name.toLowerCase()}`]);
  const { rows } = await c.query<{ active: boolean }>(
    `SELECT bool_or(status = 'active') AS active FROM users
      WHERE tailscale_login IS NOT NULL AND status <> 'deleted' AND lower(display_name) = lower($1) AND id IS DISTINCT FROM $2::bigint HAVING count(*) > 0`,
    [name, exceptId],
  );
  if (!rows[0]) return;
  throw new HttpError(
    409,
    "NAME_TAKEN",
    rows[0].active ? "같은 이름의 직원이 이미 있어요. 구별되게 적어 주세요." : "사용 중지한 직원 중에 같은 이름이 있어요. 돌아온 직원이면 사용 재개를 누르고, 다른 사람이면 구별되게 적어 주세요.",
  );
}

/** 직원의 기록이 남아 있는지. 숫자로 가리키는 곳은 지울 때 DB가 막아 주므로, 계정 글자나 JSON으로 가리키는 곳만 본다. */
async function hasRecords(c: Client, u: UserRow): Promise<boolean> {
  const { rows } = await c.query<{ used: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM audit_logs WHERE actor = $1)
         OR EXISTS (SELECT 1 FROM provisions WHERE handled_by = $1 OR updated_by = $1)
         OR EXISTS (SELECT 1 FROM provision_exchanges WHERE by = $1)
         OR EXISTS (SELECT 1 FROM visits WHERE created_by = $1)
         OR EXISTS (SELECT 1 FROM customers WHERE updated_by = $1)
         OR EXISTS (SELECT 1 FROM approvals WHERE requested_by = $1 OR decided_by = $1 OR $1 IN (changes->'handledBy'->>'from', changes->'handledBy'->>'to'))
         OR EXISTS (SELECT 1 FROM notifications WHERE detail->>'user_id' = $2::text) AS used`,
    [u.tailscale_login, u.id],
  );
  return rows[0]!.used;
}

async function lockUser(c: Client, id: number): Promise<UserRow> {
  // 삭제한 직원과 옮겨 온 예전 계정(tailscale_login 없음)은 기록을 잇는 데만 쓴다. 없는 직원처럼 다룬다.
  const { rows } = await c.query<UserRow>(`SELECT ${USER_COLS} FROM users WHERE id = $1 AND tailscale_login IS NOT NULL AND status <> 'deleted' FOR UPDATE`, [id]);
  if (!rows[0]) throw new HttpError(404, "USER_NOT_FOUND", "없는 직원이에요. 목록을 새로 고치세요.");
  return rows[0];
}

/**
 * 사용 중인 책임자 행을 id 순서로 모두 잠근다.
 * 계정 변경은 항상 이것부터 해서, 두 책임자가 동시에 서로를 내려도 잠금 순서가 엇갈리지 않게 한다.
 */
async function lockActiveManagers(c: Client): Promise<ActiveManager[]> {
  const { rows } = await c.query<ActiveManager>(
    `SELECT u.id, u.pin_hash IS NOT NULL AND EXISTS (SELECT 1 FROM devices d WHERE d.status = 'active' AND ${MAY_USE} AND NOT ${LOCKED_HERE}) AS "canEnter"
       FROM users u WHERE u.role = 'manager' AND u.status = 'active' ORDER BY u.id FOR UPDATE OF u`,
  );
  return rows;
}
interface ActiveManager {
  id: number;
  /** PIN이 있고, 잠기지 않은 채 쓸 수 있는 PC가 한 대라도 있는지. */
  canEnter: boolean;
}

/** 이 책임자가 빠져도 들어올 수 있는 책임자가 한 명은 남는지. 아무도 못 들어오면 직원과 PC를 풀어 줄 사람이 없다. */
function assertManagerLeft(managers: readonly ActiveManager[], leaving: number): void {
  const rest = managers.filter((m) => m.id !== leaving);
  if (rest.some((m) => m.canEnter)) return;
  throw new HttpError(409, "LAST_MANAGER", rest.length ? "다른 책임자는 PIN이 없거나 잠겨서 들어올 수 없어요. PIN을 먼저 주거나 풀어 주세요." : "책임자가 최소 한 명은 있어야 해요.");
}

/** 아무 데서도 가리키지 않는 직원의 줄을 정말 지운다. 가리키는 곳이 있으면 DB가 막으므로 그대로 두고 false. */
async function removeUnused(c: Client, id: number): Promise<boolean> {
  await c.query("SAVEPOINT remove_user");
  try {
    await c.query("DELETE FROM today_settings WHERE user_id = $1", [id]);
    await c.query("DELETE FROM users WHERE id = $1", [id]);
    return true;
  } catch (err) {
    if ((err as { code?: string }).code !== "23503") throw err;
    await c.query("ROLLBACK TO SAVEPOINT remove_user");
    return false;
  }
}

/** 지난 기록에 이름을 대려고 줄은 남기고, 들어올 길(PIN)은 모두 지운다. */
async function markDeleted(c: Client, id: number): Promise<void> {
  await c.query(
    `UPDATE users SET status = 'deleted', pin_hash = NULL, pin_set_at = NULL, pin_must_change = false WHERE id = $1`,
    [id],
  );
  await clearPinTries(c, id);
}

async function resolvePinLocked(c: Client, userId: number, by: number): Promise<void> {
  await c.query(
    `UPDATE notifications SET resolved_by = $2, resolved_at = now()
      WHERE kind = 'pin_locked' AND resolved_at IS NULL AND detail->>'user_id' = $1::text`,
    [userId, by],
  );
}

/** version: 새 직원이 이미 본 것으로 칠 버전(지금 버전). 처음 들어올 때 「바뀐 점」이 뜨지 않게 한다. */
export function adminRouter(pool: Pool, deps: AccessDeps, now: () => Date, version: string): Router {
  const r = Router();
  r.use(requireAccess(deps), requireManager());

  r.get("/users", async (_req, res) => {
    res.json({ users: await listUsers(pool) });
  });

  // 이름·역할 바꾸기, 사용 중지·재개. 이름을 바꿔도 사람은 그대로라 PIN, 세션, 지난 기록이 이어진다.
  r.patch("/users/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const body = patchBody.parse(req.body);
    const actor = req.access!.user;
    const at = now();
    const { ended, closed } = await withTx(pool, async (c) => {
      if (body.name !== undefined) await checkStaffName(c, body.name, id);
      await lockInvites(c, at);
      const managers = await lockActiveManagers(c);
      const u = await lockUser(c, id);
      await stillManager(c, req.access!, now());
      const nextRole = body.role ?? u.role;
      const nextStatus = body.status ?? u.status;
      const losesManager = u.role === "manager" && u.status === "active" && (nextRole !== "manager" || nextStatus !== "active");
      if (losesManager) assertManagerLeft(managers, id);
      const name = body.name ?? u.display_name;
      if (nextStatus === "active" && u.status !== "active") {
        const { rows: same } = await c.query("SELECT 1 FROM users WHERE tailscale_login IS NOT NULL AND status = 'active' AND id <> $1 AND lower(display_name) = lower($2)", [id, name]);
        if (same.length) throw new HttpError(409, "NAME_TAKEN", "사용 중인 직원 가운데 같은 이름이 있어요. 이름을 먼저 구별되게 바꾸세요.");
      }
      // 감사 기록에는 바꾸기 전 이름이 대상으로 남는다.
      if (name !== u.display_name) await audit(c, "user_renamed", actor.tailscale_login, { user_id: id, from: u.display_name, to: name });
      if (body.role !== undefined || body.status !== undefined) {
        await audit(c, "user_updated", actor.tailscale_login, { user_id: id, role: [u.role, nextRole], status: [u.status, nextStatus] });
      }
      await c.query("UPDATE users SET display_name = $2, role = $3, status = $4 WHERE id = $1", [id, name, nextRole, nextStatus]);

      const stops = nextStatus !== "active" && u.status === "active";
      if (!stops && !losesManager) return { ended: false, closed: [] };
      // 사용 중지하면 그 직원이 연 세션도 같은 트랜잭션에서 끝낸다(다시 사용하게 해도 예전 세션이 살아나지 않게).
      if (stops) await endPinSessions(c, { userId: id }, "user_changed", at);
      else {
        // 책임자가 아니게 되면 '책임자만 쓰는 PC'에서만 끝낸다. 여러 직원이 쓰는 PC에서는 담당자로 이어 쓴다.
        const { rows: own } = await c.query<{ device_id: number }>("SELECT m.device_id FROM device_managers m JOIN devices d ON d.id = m.device_id WHERE m.user_id = $1 AND d.kind = 'managers'", [id]);
        for (const { device_id } of own) await endPinSessions(c, { userId: id, deviceId: device_id }, "user_changed", at);
      }
      return { ended: true, closed: losesManager ? await cancelBrokenInvites(c, actor, at) : [] };
    });
    // 저장하자마자 처리 중이던 요청(백업 내려받기 등)까지 끊는다. 답을 만들다 실패해도 끊기도록 먼저 한다.
    if (ended) deps.hub.cutUser(id, req.socket);
    forgetInvites(deps.hub, closed);
    res.json({ user: (await listUsers(pool, id))[0] });
  });

  /**
   * 직원 삭제. 목록·직원 고르기·처리자 고르기에서 사라지고, 세션은 바로 끝나고 PIN은 지운다. 되돌릴 수 없다.
   * 지난 기록은 이 직원의 줄에서 이름을 얻으므로 줄은 남긴다. 아무 기록도 없는 직원(잘못 추가한 사람)만 정말 지운다.
   */
  r.post("/users/:id/delete", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const actor = req.access!.user;
    if (id === actor.id) throw new HttpError(409, "SELF", "본인은 삭제할 수 없어요. 다른 책임자에게 부탁하세요.");
    const at = now();
    const { removed, closed } = await withTx(pool, async (c) => {
      await lockInvites(c, at);
      const managers = await lockActiveManagers(c);
      const u = await lockUser(c, id);
      await stillManager(c, req.access!, now());
      if (managers.some((m) => m.id === id)) assertManagerLeft(managers, id);
      await endPinSessions(c, { userId: id }, "user_changed", at);
      await resolvePinLocked(c, id, actor.id);
      await c.query("DELETE FROM device_managers WHERE user_id = $1", [id]);
      await audit(c, "user_deleted", actor.tailscale_login, { user_id: id, role: u.role });
      // 줄까지 지우는 직원은 만든 링크도 없으므로(있으면 지울 수 없다), 고른 책임자가 사라진 링크까지 여기서 함께 걸린다.
      const removed = !(await hasRecords(c, u)) && (await removeUnused(c, id));
      if (!removed) await markDeleted(c, id);
      return { removed, closed: await cancelBrokenInvites(c, actor, at) };
    });
    deps.hub.cutUser(id, req.socket);
    forgetInvites(deps.hub, closed);
    res.json({ ok: true, removed });
  });

  // 직원 추가: 이름과 임시 PIN만으로 만든다. 처음 쓸 때 PIN을 바꿔야 한다.
  r.post("/users", async (req, res) => {
    const body = newUserBody.parse(req.body);
    if (!isPinShape(body.pin)) throw new HttpError(400, "BAD_PIN", "PIN은 숫자 6자리예요.");
    const actor = req.access!.user;
    const at = now();
    const hash = await hashPin(body.pin);
    const id = await withTx(pool, async (c) => {
      await checkStaffName(c, body.name);
      await stillManager(c, req.access!, now());
      const { rows } = await c.query<{ id: number }>(
        `WITH n AS (SELECT nextval(pg_get_serial_sequence('users', 'id')) AS id)
         INSERT INTO users(id, tailscale_login, display_name, role, status, approved_by, approved_at,
                           pin_hash, pin_set_at, pin_must_change, seen_version)
         SELECT n.id, 'main-pc:' || n.id, $1, $2, 'active', $3, $4, $5, $4, true, $6 FROM n RETURNING id`,
        [body.name, body.role, actor.id, at, hash, version],
      );
      await audit(c, "user_created_main_pc", actor.tailscale_login, { user_id: rows[0]!.id, role: body.role });
      return rows[0]!.id;
    });
    res.status(201).json({ user: (await listUsers(pool, id))[0] });
  });

  // 임시 PIN 주기(처음 주기·잊었을 때·잠겼을 때). 받은 직원은 처음 쓸 때 자기 PIN으로 바꿔야 한다.
  // 그 직원이 열어 둔 세션은 끝낸다.
  r.post("/users/:id/pin", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { pin } = pinBody.parse(req.body);
    if (!isPinShape(pin)) throw new HttpError(400, "BAD_PIN", "PIN은 숫자 6자리예요.");
    const actor = req.access!.user;
    const at = now();
    const hash = await hashPin(pin);
    await withTx(pool, async (c) => {
      await lockActiveManagers(c);
      const u = await lockUser(c, id);
      await stillManager(c, req.access!, now());
      if (u.status !== "active") throw new HttpError(409, "NOT_ACTIVE", "사용 중인 직원에게만 PIN을 줄 수 있어요.");
      await c.query(
        `UPDATE users SET pin_hash = $2, pin_set_at = $3, pin_must_change = true WHERE id = $1`,
        [id, hash, at],
      );
      await clearPinTries(c, id);
      await endPinSessions(c, { userId: id }, "pin_reset", at);
      await resolvePinLocked(c, id, actor.id);
      await audit(c, "pin_reset", actor.tailscale_login, { user_id: id });
    });
    deps.hub.cutUser(id, req.socket);
    res.json({ ok: true });
  });

  // 잠긴 PIN 풀기. PIN은 그대로 두고 틀린 횟수만 0으로. 여러 PC에서 잠겼으면 한 번에 모두.
  r.post("/users/:id/pin/unlock", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const actor = req.access!.user;
    await withTx(pool, async (c) => {
      await lockActiveManagers(c);
      await lockUser(c, id);
      await stillManager(c, req.access!, now());
      if (!(await clearPinTries(c, id))) throw new HttpError(409, "NOT_LOCKED", "잠긴 PIN이 아니에요.");
      await resolvePinLocked(c, id, actor.id);
      await audit(c, "pin_unlocked", actor.tailscale_login, { user_id: id });
    });
    res.json({ ok: true });
  });

  // 확인 안 한 알림은 기간·개수와 상관없이 확인할 때까지 보인다. 모든 알림은 최근 30일까지만 보이고, 지난 것도 지우지는 않는다(#44).
  r.get("/notifications", async (req, res) => {
    const { open } = notificationsQuery.parse(req.query);
    const { rows } = await pool.query(
      `SELECT n.id, n.kind, n.detail, n.created_at, n.resolved_by, n.resolved_at, NULLIF(u.display_name, '') AS who
         FROM notifications n LEFT JOIN users u ON u.id::text = COALESCE(n.detail->>'user_id', n.detail->>'userId')
        WHERE n.user_id IS NULL AND ($1::boolean IS NULL OR (n.resolved_at IS NULL) = $1)
          AND (n.resolved_at IS NULL OR n.created_at >= $2)
        ORDER BY n.created_at DESC, n.id DESC`,
      [open === undefined ? null : open === "1", new Date(now().getTime() - NOTIFICATION_DAYS * 86_400_000)],
    );
    res.json({
      notifications: rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        detail: n.detail,
        /** 알림에 적힌 직원의 지금 이름(삭제한 직원도). */
        who: n.who,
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
