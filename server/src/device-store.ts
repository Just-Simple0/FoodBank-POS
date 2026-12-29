import { audit, MAY_USE, SOMEONE_MAY_USE, type DeviceKind, type DeviceStatus } from "./access.js";
import { INVITE_TTL_MS, type AccessHub } from "./access-hub.js";
import type { Client, Pool, Queryable } from "./db.js";
import { withTx } from "./db.js";
import { HttpError } from "./errors.js";
import { endPinSessions, serverIdleMs } from "./pin-session.js";
import { newSessionToken, tokenHash } from "./pin.js";
import { stillManager, type By } from "./still-manager.js";

/** 등록 링크와 등록된 PC(설계 2장). 토큰·번호·키는 감사 기록에도 로그에도 남기지 않는다. */

export type InviteKind = Exclude<DeviceKind, "main">;

// ── 등록 링크 ──

interface Person {
  id: number;
  name: string;
}

interface InviteRow {
  id: number;
  kind: InviteKind;
  name: string;
  managers: Person[];
  reregister_id: number | null;
  created_by_name: string;
  created_at: Date;
  expires_at: Date;
  used_at: Date | null;
  cancelled_at: Date | null;
  device_id: number | null;
}

const PEOPLE = `COALESCE((SELECT json_agg(json_build_object('id', mu.id, 'name', mu.display_name) ORDER BY mu.display_name COLLATE "C", mu.id) FROM users mu WHERE mu.status <> 'deleted' AND`;
/** 다시 등록하는 링크(rd가 있음)의 종류·이름·책임자는 늘 그 PC의 지금 것이다. */
const INVITE_SELECT = `SELECT i.id, COALESCE(rd.kind, i.kind) AS kind, COALESCE(rd.name, i.name) AS name, i.reregister_id,
                              ${PEOPLE} (mu.id = ANY(i.manager_ids) OR EXISTS (SELECT 1 FROM device_managers m WHERE m.device_id = rd.id AND m.user_id = mu.id AND rd.kind = 'managers'))), '[]') AS managers,
                              b.display_name AS created_by_name, i.created_at, i.expires_at, i.used_at, i.cancelled_at, i.device_id
                         FROM device_invites i JOIN users b ON b.id = i.created_by LEFT JOIN devices rd ON rd.id = i.reregister_id`;

function inviteView(i: InviteRow, hub: AccessHub, now: Date) {
  return {
    id: i.id,
    kind: i.kind,
    name: i.name,
    /** 책임자만 쓰는 PC면 쓸 책임자. */
    managers: i.managers,
    /** 이미 있는 PC(deviceId)를 다시 등록하는 링크. */
    reregister: i.reregister_id !== null,
    state: i.used_at ? ("used" as const) : i.cancelled_at ? ("cancelled" as const) : i.expires_at <= now ? ("expired" as const) : ("waiting" as const),
    createdByName: i.created_by_name,
    createdAt: i.created_at,
    expiresAt: i.expires_at,
    /** 등록 번호를 넣을 수 있는지. 틀린 번호가 여러 번 왔거나 앱을 다시 시작했으면 false이고 링크만 된다. */
    numberUsable: hub.codeUsable(i.id),
    /** 이 링크로 등록한 PC. 다시 등록하는 링크면 쓰기 전에도 그 PC. */
    deviceId: i.reregister_id ?? i.device_id,
  };
}

/**
 * PC 이름이 겹치지 않는지. 기다리는 등록 링크의 이름도 센다(다시 등록하는 링크는 그 PC와 한 이름이라 뺀다). 삭제한 PC와 끝난 링크의 이름은 다시 쓸 수 있다.
 * 두 책임자가 같은 이름을 동시에 넣는 것은 자문 잠금으로 막는다(다른 줄을 잡기 전에 먼저 잡는다).
 */
async function checkName(c: Client, name: string, now: Date, exceptId: number | null = null): Promise<void> {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('device-name', 0))");
  const { rows } = await c.query(
    `SELECT 1 FROM devices WHERE status <> 'deleted' AND lower(name) = lower($1) AND id IS DISTINCT FROM $2::bigint
     UNION ALL
     SELECT 1 FROM device_invites WHERE reregister_id IS NULL AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > $3 AND lower(name) = lower($1) LIMIT 1`,
    [name, exceptId, now],
  );
  if (rows.length) throw new HttpError(409, "NAME_TAKEN", "이미 있는 이름이에요. 다르게 적어 주세요.");
}

/**
 * 책임자만 쓰는 PC에 고른 사람들. 지금 사용 중인 책임자여야 한다. 이미 고른 사람(kept)은 사용 중지 중이어도 그대로 둘 수 있지만, 들어올 사람이 한 명은 있어야 한다.
 * 고른 사람과 빠지는 사람(kept에만 있는)의 줄을 잡아, 그사이 역할이 바뀌거나 삭제되지 않게 한다. 처리하는 책임자(byId)도 함께 잡는다: 직원 줄은 늘 기기 줄보다 먼저, 번호 순서로 잡는다.
 */
async function lockManagers(c: Client, byId: number, ids: readonly number[], kept: readonly number[] = []): Promise<Person[]> {
  const { rows } = await c.query<Person & { ok: boolean; status: string }>(
    "SELECT id, display_name AS name, status, role = 'manager' AND status = 'active' AS ok FROM users WHERE id = ANY($1::bigint[]) ORDER BY id FOR SHARE",
    [[...new Set([byId, ...ids, ...kept])]],
  );
  const picked = rows.filter((u) => ids.includes(u.id));
  const known = new Set(picked.filter((u) => u.ok || (u.status !== "deleted" && kept.includes(u.id))).map((u) => u.id));
  if (ids.some((id) => !known.has(id)) || (ids.length > 0 && !picked.some((u) => u.ok))) throw notManager();
  return picked.map(({ id, name }) => ({ id, name }));
}
const notManager = () => new HttpError(409, "NOT_MANAGER", "사용 중인 책임자만 고를 수 있어요. 목록을 새로 고친 뒤 다시 골라 주세요.");

/** 감사 기록에 남길, 누가 쓰는 PC인지. 책임자 이름은 그때의 이름으로 둔다. */
const usedBy = (kind: DeviceKind, managers: readonly Person[]) =>
  kind === "managers" ? { kind, managers: managers.map((m) => m.name), manager_ids: managers.map((m) => m.id) } : { kind };

/**
 * 등록 링크를 만든다. 링크와 번호는 여기서 한 번만 돌려준다.
 * deviceId를 주면 그 PC를 다시 등록하는 링크다(브라우저 기록을 지웠거나 PC를 바꿨을 때). 쓰이기 전까지는 옛 등록이 그대로 통한다.
 */
export async function createInvite(
  pool: Pool,
  hub: AccessHub,
  by: By,
  body: { kind: InviteKind; name: string; managerIds: number[] } | { deviceId: number },
  now: Date,
) {
  if (!hub.publicOrigin) {
    throw new HttpError(409, "NO_PUBLIC_URL", hub.noAddress);
  }
  const token = newSessionToken();
  const hash = tokenHash(token);
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const { invite, closed, origin } = await withTx(pool, async (c) => {
    const old = "deviceId" in body ? await closeReregister(c, by, body.deviceId, now) : [];
    let kind: InviteKind;
    let name: string;
    let managers: Person[];
    if ("deviceId" in body) {
      const d = await lockDevice(c, body.deviceId, { by, now });
      if (d.kind === "main") throw new HttpError(409, "MAIN_PC", "메인 PC는 등록하지 않아도 돼요.");
      managers = await managersOf(c, d);
      if (d.kind === "managers" && !(await someoneMayUse(c, d.id))) throw new HttpError(409, "NOT_MANAGER", "이 PC를 쓸 책임자가 없어요. 쓰는 사람을 먼저 바꾸세요.");
      kind = d.kind;
      name = d.name;
    } else {
      ({ kind, name } = body);
      await checkName(c, name, now);
      managers = await lockManagers(c, by.user.id, body.managerIds);
      await stillManager(c, by, now);
    }
    const target = "deviceId" in body ? body.deviceId : null;
    const { rows } = await c.query<{ id: number }>(
      `INSERT INTO device_invites(kind, name, manager_ids, reregister_id, token_hash, created_by, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [kind, name, target === null ? managers.map((m) => m.id) : [], target, hash, by.user.id, now, expiresAt],
    );
    const id = rows[0]!.id;
    await audit(c, "device_invite_created", by.user.tailscale_login, {
      invite_id: id,
      name,
      ...usedBy(kind, managers),
      ...(target === null ? {} : { device_id: target, reregister: true }),
    });
    const { rows: made } = await c.query<InviteRow>(`${INVITE_SELECT} WHERE i.id = $1`, [id]);
    // 저장하는 사이 앱 주소가 닫혔으면 열 수 없는 링크다. 만들지 않은 것으로 되돌리고, 이름도 묶어 두지 않는다.
    const origin = hub.publicOrigin;
    if (!origin) throw new HttpError(409, "NO_PUBLIC_URL", hub.noAddress);
    return { invite: made[0]!, closed: old, origin };
  });
  forgetInvites(hub, closed);
  hub.links.add(hash, expiresAt);
  const code = hub.newCode(invite.id, expiresAt);
  return { invite: inviteView(invite, hub, now), url: `${origin}/register#${token}`, code };
}

/** 이 PC를 다시 등록하는 기다리던 링크를 닫는다. 등록할 때 링크 → 직원 → 기기 순서로 잡으므로 기기 줄을 잡기 전에 부른다. */
async function closeReregister(c: Client, by: By, deviceId: number, now: Date): Promise<{ id: number; token_hash: string }[]> {
  // 같은 PC의 링크를 동시에 둘 만들지 않게.
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended('device-reregister:' || $1::text, 0))", [deviceId]);
  const { rows } = await c.query<{ id: number; token_hash: string }>(
    `UPDATE device_invites SET cancelled_at = $2, cancelled_by = $3
      WHERE reregister_id = $1 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > $2 RETURNING id, token_hash`,
    [deviceId, now, by.user.id],
  );
  return rows;
}
export function forgetInvites(hub: AccessHub, invites: readonly { id: number; token_hash: string }[]): void {
  for (const i of invites) {
    hub.links.delete(i.token_hash);
    hub.dropCode(i.id);
  }
}

/** 링크를 쓸 수 있는지: 만든 사람이 지금도 책임자이고, 책임자만 쓰는 PC면 들어올 사람이 남아 있어야 한다. i = device_invites, b = 만든 사람. */
const INVITE_OK = `b.role = 'manager' AND b.status = 'active' AND CASE
  WHEN i.reregister_id IS NOT NULL THEN (SELECT d.status <> 'deleted' AND ${SOMEONE_MAY_USE} FROM devices d WHERE d.id = i.reregister_id)
  ELSE i.kind <> 'managers' OR EXISTS (SELECT 1 FROM users mu WHERE mu.id = ANY(i.manager_ids) AND mu.role = 'manager' AND mu.status = 'active') END`;

/** 아직 쓸 수 있는 링크. */
export async function listInvites(db: Queryable, hub: AccessHub, now: Date) {
  const { rows } = await db.query<InviteRow>(
    `${INVITE_SELECT} WHERE i.used_at IS NULL AND i.cancelled_at IS NULL AND i.expires_at > $1 AND ${INVITE_OK}
      ORDER BY i.created_at DESC, i.id DESC`,
    [now],
  );
  return rows.map((i) => inviteView(i, hub, now));
}

/** 링크 하나의 지금 상태(만든 화면이 등록됐는지 지켜보는 데 쓴다). */
export async function getInvite(db: Queryable, hub: AccessHub, id: number, now: Date) {
  const { rows } = await db.query<InviteRow>(`${INVITE_SELECT} WHERE i.id = $1`, [id]);
  if (!rows[0]) throw new HttpError(404, "INVITE_NOT_FOUND", "없는 등록 링크예요.");
  return inviteView(rows[0], hub, now);
}

export async function cancelInvite(pool: Pool, hub: AccessHub, by: By, id: number, now: Date): Promise<void> {
  const closed = await withTx(pool, async (c) => {
    const { rows } = await c.query<{ id: number; token_hash: string }>(
      `UPDATE device_invites SET cancelled_at = $2, cancelled_by = $3
        WHERE id = $1 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > $2 RETURNING id, token_hash`,
      [id, now, by.user.id],
    );
    await stillManager(c, by, now);
    if (!rows[0]) throw new HttpError(409, "INVITE_CLOSED", "이미 쓰였거나 끝난 등록 링크예요.");
    await auditCancelled(c, by.user, id);
    return rows;
  });
  forgetInvites(hub, closed);
}

async function auditCancelled(c: Client, by: By["user"], id: number): Promise<void> {
  const { rows } = await c.query<InviteRow>(`${INVITE_SELECT} WHERE i.id = $1`, [id]);
  const i = rows[0]!;
  await audit(c, "device_invite_cancelled", by.tailscale_login, {
    invite_id: id,
    name: i.name,
    ...usedBy(i.kind, i.managers),
    ...(i.reregister_id === null ? {} : { device_id: i.reregister_id, reregister: true }),
  });
}

/** 기다리는 링크의 줄을 잡는다. 등록이 링크 → 직원 → 기기 순서로 잡으므로, 직원을 바꾸는 쪽도 직원 줄보다 먼저 부른다. */
export async function lockInvites(c: Client, now: Date): Promise<void> {
  await c.query("SELECT 1 FROM device_invites WHERE used_at IS NULL AND cancelled_at IS NULL AND expires_at > $1 ORDER BY id FOR UPDATE", [now]);
}
/**
 * 직원을 바꾸어 더는 쓸 수 없게 된 링크(만든 사람이 책임자가 아니게 됐거나, 들어올 책임자가 없어짐)를 취소한다.
 * 그대로 두면 만든 화면은 계속 기다리고 그 이름도 다시 쓸 수 없다. 저장한 뒤 돌려받은 것을 forgetInvites에 준다.
 */
export async function cancelBrokenInvites(c: Client, by: By["user"], now: Date): Promise<{ id: number; token_hash: string }[]> {
  const { rows } = await c.query<{ id: number; token_hash: string }>(
    `UPDATE device_invites x SET cancelled_at = $1, cancelled_by = $2
      WHERE x.used_at IS NULL AND x.cancelled_at IS NULL AND x.expires_at > $1
        AND NOT EXISTS (SELECT 1 FROM device_invites i JOIN users b ON b.id = i.created_by WHERE i.id = x.id AND ${INVITE_OK})
      RETURNING id, token_hash`,
    [now, by.id],
  );
  for (const i of rows) await auditCancelled(c, by, i.id);
  return rows;
}

/** 쓸 수 없는 링크·번호. 틀림, 만료, 이미 씀, 취소를 구별하지 않는다. */
export const inviteInvalid = () => new HttpError(400, "INVITE_INVALID", "쓸 수 없는 등록 링크나 번호예요. 책임자에게 새로 받으세요.");
export const alreadyRegistered = () => new HttpError(409, "ALREADY_REGISTERED", "이미 등록된 PC예요.");

/**
 * 링크(토큰 해시)나 번호(링크 id)로 PC를 등록한다. 한 링크는 한 번만 쓰인다(동시에 와도 UPDATE 하나만 이긴다).
 * 등록하지 못하면 트랜잭션을 되돌리므로 링크도 쓰지 않은 것으로 남는다.
 */
export async function registerDevice(
  pool: Pool,
  hub: AccessHub,
  invite: { tokenHash: string } | { id: number },
  device: { spki: string; keyId: string; browser: string; os: string },
  now: Date,
): Promise<{ id: number; kind: InviteKind; name: string; session_epoch: number }> {
  const byToken = "tokenHash" in invite;
  const done = await withTx(pool, async (c) => {
    const { rows } = await c.query<{ id: number; token_hash: string; kind: InviteKind; name: string; manager_ids: number[]; reregister_id: number | null; created_by: number }>(
      `UPDATE device_invites SET used_at = $2
        WHERE ${byToken ? "token_hash" : "id"} = $1 AND used_at IS NULL AND cancelled_at IS NULL AND expires_at > $2
        RETURNING id, token_hash, kind, name, manager_ids, reregister_id, created_by`,
      [byToken ? invite.tokenHash : invite.id, now],
    );
    const i = rows[0];
    if (!i) throw inviteInvalid();
    // 만든 책임자가 그사이 책임자가 아니게 됐거나(사용 중지 포함) 들어올 사람이 없어졌으면 그 링크도 쓸 수 없다.
    const { rows: people } = await c.query<Person & { login: string }>(
      "SELECT id, display_name AS name, tailscale_login AS login FROM users WHERE id = ANY($1::bigint[]) AND status <> 'deleted' ORDER BY id FOR SHARE",
      [[...new Set([i.created_by, ...i.manager_ids])]],
    );
    const old = i.reregister_id === null ? null : await lockDevice(c, i.reregister_id);
    const { rows: ok } = await c.query(`SELECT 1 FROM device_invites i JOIN users b ON b.id = i.created_by WHERE i.id = $1 AND ${INVITE_OK}`, [i.id]);
    if (!ok.length) throw inviteInvalid();
    const by = people.find((u) => u.id === i.created_by)!.login;

    if (old) {
      const { rows: taken } = await c.query("SELECT 1 FROM devices WHERE key_id = $1", [device.keyId]);
      if (taken.length) throw alreadyRegistered();
      // 중지한 PC를 다시 등록하면 다시 쓰는 것이다. 옛 키는 이 순간부터 통하지 않는다.
      const { rows: made } = await c.query<{ session_epoch: number }>(
        `UPDATE devices SET status = 'active', stopped_by = NULL, stopped_at = NULL, session_epoch = session_epoch + 1,
                registered_by = $2, registered_at = $3, last_used_at = $3, public_key = $4, key_id = $5, browser = $6, os = $7
          WHERE id = $1 RETURNING session_epoch`,
        [old.id, i.created_by, now, device.spki, device.keyId, device.browser, device.os],
      );
      await endPinSessions(c, { deviceId: old.id }, "device_reregistered", now);
      await c.query("UPDATE device_invites SET device_id = $2 WHERE id = $1", [i.id, old.id]);
      await audit(c, "device_reregistered", by, { ...(await about(c, old)), invite_id: i.id });
      return { id: old.id, kind: old.kind as InviteKind, name: old.name, session_epoch: made[0]!.session_epoch, invite: i, oldKey: old.key_id };
    }

    const { rows: made } = await c.query<{ id: number; session_epoch: number }>(
      `INSERT INTO devices(kind, name, status, registered_by, registered_at, last_used_at, public_key, key_id, browser, os)
       VALUES ($1, $2, 'active', $3, $4, $4, $5, $6, $7, $8)
       ON CONFLICT DO NOTHING RETURNING id, session_epoch`,
      [i.kind, i.name, i.created_by, now, device.spki, device.keyId, device.browser, device.os],
    );
    const d = made[0];
    if (!d) throw alreadyRegistered();
    const managers = people.filter((u) => i.manager_ids.includes(u.id));
    await c.query("INSERT INTO device_managers(device_id, user_id) SELECT $1, unnest($2::bigint[])", [d.id, managers.map((m) => m.id)]);
    await c.query("UPDATE device_invites SET device_id = $2 WHERE id = $1", [i.id, d.id]);
    // 링크를 연 사람은 모른다. 링크를 만든 책임자의 일로 남긴다.
    await audit(c, "device_registered", by, { device_id: d.id, invite_id: i.id, name: i.name, ...usedBy(i.kind, managers) });
    return { id: d.id, kind: i.kind, name: i.name, session_epoch: d.session_epoch, invite: i, oldKey: null };
  });
  hub.keys.add(device.keyId);
  forgetInvites(hub, [done.invite]);
  if (done.oldKey) {
    hub.keys.delete(done.oldKey);
    hub.cut(done.id);
  }
  return done;
}

// ── 등록된 PC ──

export interface KeyedDevice {
  id: number;
  kind: InviteKind;
  name: string;
  status: DeviceStatus;
  session_epoch: number;
  public_key: string;
  usable: boolean;
}

/** 이 키로 등록한 PC(중지한 것도). 삭제했으면 키가 비어 있어 나오지 않는다. */
export async function deviceByKey(db: Queryable, keyId: string): Promise<KeyedDevice | null> {
  const { rows } = await db.query<KeyedDevice>(
    `SELECT d.id, d.kind, d.name, d.status, d.session_epoch, d.public_key, ${SOMEONE_MAY_USE} AS usable FROM devices d WHERE d.key_id = $1`,
    [keyId],
  );
  return rows[0] ?? null;
}

interface DeviceListRow {
  id: number;
  kind: DeviceKind;
  name: string;
  status: DeviceStatus;
  managers: (Person & { blocked: boolean })[];
  usable: boolean;
  browser: string;
  os: string;
  registered_at: Date;
  registered_by_name: string | null;
  last_used_at: Date;
  stopped_at: Date | null;
  stopped_by_name: string | null;
  user_id: number | null;
  user_name: string | null;
}

/** 끝나지 않았고 손대지 않은 시간도 넘지 않은 세션. p = pin_sessions, u = users. $1, $2는 책임자와 담당자가 마지막으로 만졌어야 하는 때(liveSince). */
const LIVE = `p.ended_at IS NULL AND u.status = 'active' AND NOT EXISTS (SELECT 1 FROM pin_tries t WHERE t.user_id = u.id AND t.device_id = p.device_id AND t.locked_at IS NOT NULL)
            AND p.last_active_at >= CASE u.role WHEN 'manager' THEN $1::timestamptz ELSE $2::timestamptz END`;
const liveSince = (now: Date) => [new Date(now.getTime() - serverIdleMs("manager")), new Date(now.getTime() - serverIdleMs("staff"))];

/** PC 목록: 메인 PC, 여러 직원이 쓰는 PC, 책임자만 쓰는 PC 순서. 삭제한 것은 나오지 않는다. */
export async function listDevices(db: Queryable, currentId: number, now: Date, onlyId?: number) {
  const { rows } = await db.query<DeviceListRow>(
    `SELECT d.id, d.kind, d.name, d.status, ${SOMEONE_MAY_USE} AS usable, d.browser, d.os,
            d.registered_at, rb.display_name AS registered_by_name, d.last_used_at, d.stopped_at, sb.display_name AS stopped_by_name,
            s.user_id, s.user_name,
            COALESCE((SELECT json_agg(json_build_object('id', mu.id, 'name', mu.display_name, 'blocked', mu.role <> 'manager' OR mu.status <> 'active') ORDER BY mu.display_name COLLATE "C", mu.id)
                        FROM device_managers m JOIN users mu ON mu.id = m.user_id WHERE m.device_id = d.id AND d.kind = 'managers'), '[]') AS managers
       FROM devices d
       LEFT JOIN users rb ON rb.id = d.registered_by
       LEFT JOIN users sb ON sb.id = d.stopped_by
       LEFT JOIN LATERAL (
         -- 지금 쓰는 직원: 살아 있는 세션 가운데 마지막에 만진 것.
         SELECT u.id AS user_id, u.display_name AS user_name FROM pin_sessions p JOIN users u ON u.id = p.user_id
          WHERE p.device_id = d.id AND ${LIVE}
          ORDER BY p.last_active_at DESC, p.id DESC LIMIT 1
       ) s ON true
      WHERE d.status <> 'deleted' AND ($3::bigint IS NULL OR d.id = $3)
      ORDER BY array_position(ARRAY['main','shared','managers'], d.kind), d.registered_at, d.id`,
    [...liveSince(now), onlyId ?? null],
  );
  return rows.map((d) => ({
    id: d.id,
    kind: d.kind,
    name: d.name,
    status: d.status,
    /** 책임자만 쓰는 PC면 고른 책임자. blocked: 책임자가 아니게 됐거나 사용 중지돼 못 들어온다. */
    managers: d.managers,
    /** 책임자만 쓰는 PC인데 들어올 사람이 하나도 없다. */
    nobody: !d.usable,
    browser: d.browser || null,
    os: d.os || null,
    // 메인 PC는 등록하지 않는다.
    registeredAt: d.kind === "main" ? null : d.registered_at,
    registeredByName: d.registered_by_name,
    // 등록할 때 같은 때를 넣어 둔다(access.ts의 touchDevice). 아직 아무도 PIN을 넣고 쓰지 않았으면 null.
    lastUsedAt: d.last_used_at.getTime() === d.registered_at.getTime() ? null : d.last_used_at,
    suspendedAt: d.status === "suspended" ? d.stopped_at : null,
    suspendedByName: d.status === "suspended" ? d.stopped_by_name : null,
    currentUser: d.user_id === null ? null : { id: d.user_id, name: d.user_name },
    current: d.id === currentId,
  }));
}

interface LockedDevice {
  id: number;
  kind: DeviceKind;
  name: string;
  status: DeviceStatus;
  key_id: string | null;
}

/**
 * 기기 줄을 잡는다. as를 주면 그 책임자가 지금도 이 일을 할 수 있는지 함께 본다(직원 줄을 먼저 잡는다).
 * 직원 로그인이 직원 → 기기 순서로 잡으므로, 거꾸로 잡으면 그 책임자가 이 PC에 PIN을 넣는 순간 중지가 서로 기다리다 실패한다.
 * as가 없으면 부르는 쪽이 직원 줄을 먼저 잡아 두어야 한다.
 */
async function lockDevice(c: Client, id: number, as: { by: By; now: Date } | null = null): Promise<LockedDevice> {
  if (as) await stillManager(c, as.by, as.now, { deviceId: id });
  const { rows } = await c.query<LockedDevice>(
    "SELECT id, kind, name, status, key_id FROM devices WHERE id = $1 AND status <> 'deleted' FOR UPDATE",
    [id],
  );
  if (!rows[0]) throw new HttpError(404, "DEVICE_NOT_FOUND", "없는 PC예요. 목록을 새로 고치세요.");
  return rows[0];
}

/** 책임자만 쓰는 PC에 고른 책임자. 다른 종류면 빈 목록. */
async function managersOf(c: Client, d: { id: number; kind: DeviceKind }): Promise<Person[]> {
  if (d.kind !== "managers") return [];
  const { rows } = await c.query<Person>(`SELECT u.id, u.display_name AS name FROM device_managers m JOIN users u ON u.id = m.user_id WHERE m.device_id = $1 ORDER BY u.display_name COLLATE "C", u.id`, [d.id]);
  return rows;
}
const someoneMayUse = async (c: Client, id: number) => (await c.query(`SELECT 1 FROM devices d WHERE d.id = $1 AND ${SOMEONE_MAY_USE}`, [id])).rows.length > 0;

/** 감사 기록에 남길 PC. */
const about = async (c: Client, d: { id: number; kind: DeviceKind; name: string }) => ({ device_id: d.id, name: d.name, ...usedBy(d.kind, await managersOf(c, d)) });

export interface DevicePatch {
  name?: string;
  kind?: InviteKind;
  managerIds?: number[];
  /** 고치기 시작할 때 화면이 본 쓰는 사람. 주면, 그사이 달라졌을 때 저장하지 않는다. */
  was?: { kind: DeviceKind; managerIds: number[] };
}

/**
 * 이름과 쓰는 사람을 바꾼다. 다시 등록하지 않아도 바로 적용되고, 더는 못 쓰는 사람의 열린 세션을 끝낸다.
 * 돌려주는 값: 쓰던 사람의 화면이 이 일로 닫혔는지.
 */
export async function updateDevice(pool: Pool, hub: AccessHub, by: By, id: number, patch: DevicePatch, now: Date): Promise<boolean> {
  const { name } = patch;
  const currentId = by.device.id;
  const { ended, live } = await withTx(pool, async (c) => {
    if (name !== undefined) await checkName(c, name, now, id);
    // 직원 줄을 기기 줄보다 먼저 잡는다. 아직 잡지 않은 채 읽은 옛 명단은 고를 수 있는 사람을 가리는 데만 쓴다.
    const { rows: was } = await c.query<{ user_id: number }>("SELECT user_id FROM device_managers WHERE device_id = $1", [id]);
    const managers = patch.managerIds && (await lockManagers(c, by.user.id, patch.managerIds, was.map((m) => m.user_id)));
    const d = await lockDevice(c, id, { by, now });
    let next = d;
    if (name !== undefined && name !== d.name) {
      await c.query("UPDATE devices SET name = $2 WHERE id = $1", [id, name]);
      next = { ...d, name };
      await audit(c, "device_renamed", by.user.tailscale_login, { ...(await about(c, next)), from: d.name, to: name });
    }
    const kind = patch.kind ?? d.kind;
    if (patch.kind === undefined && !managers) return { ended: false, live: false };
    if (d.kind === "main") throw new HttpError(409, "MAIN_PC", "메인 PC는 모든 직원이 써요. 쓰는 사람을 바꿀 수 없어요.");
    if ((kind === "managers") !== !!managers) throw new HttpError(400, "BAD_REQUEST", "책임자만 쓰는 PC면 책임자를 한 명 이상 고르세요.");
    if (managers && d.id === currentId && !managers.some((m) => m.id === by.user.id)) {
      throw new HttpError(409, "SELF_EXCLUDED", "지금 쓰는 PC에서 본인을 뺄 수 없어요. 다른 PC나 메인 PC에서 하세요.");
    }
    const before = usedBy(d.kind, await managersOf(c, d));
    const after = usedBy(kind, managers ?? []);
    if (d.kind === kind && same(before.manager_ids, after.manager_ids)) return { ended: false, live: false };
    const { was: seen } = patch;
    if (seen && (seen.kind !== d.kind || !same(before.manager_ids, d.kind === "managers" ? seen.managerIds : []))) {
      throw new HttpError(409, "DEVICE_CHANGED", "그사이 다른 책임자가 쓰는 사람을 바꿨어요. 확인하고 다시 골라 주세요.");
    }
    await c.query("DELETE FROM device_managers WHERE device_id = $1 AND user_id <> ALL($2::bigint[])", [id, after.manager_ids ?? []]);
    await c.query("INSERT INTO device_managers(device_id, user_id) SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING", [id, after.manager_ids ?? []]);
    await c.query("UPDATE devices SET kind = $2 WHERE id = $1", [id, kind]);
    // 이제 못 쓰는 사람의 세션만 끝낸다.
    const { rows: out } = await c.query<{ user_id: number; live: boolean }>(
      `SELECT u.id AS user_id, bool_or(${LIVE}) AS live FROM pin_sessions p JOIN users u ON u.id = p.user_id JOIN devices d ON d.id = p.device_id
        WHERE p.device_id = $3 AND p.ended_at IS NULL AND NOT ${MAY_USE} GROUP BY u.id`,
      [...liveSince(now), id],
    );
    for (const o of out) await endPinSessions(c, { deviceId: id, userId: o.user_id }, "user_changed", now);
    await audit(c, "device_access_changed", by.user.tailscale_login, { device_id: id, name: next.name, ...after, from: before, to: after });
    return { ended: out.length > 0, live: out.some((o) => o.live) };
  });
  // 지금 답하고 있는 PC는 쓰는 사람이 그대로다(SELF_EXCLUDED).
  if (ended && id !== currentId) hub.cut(id);
  return live;
}
const same = (a: readonly number[] = [], b: readonly number[] = []) => a.length === b.length && a.every((x) => b.includes(x));

/** 메인 PC와 지금 쓰는 PC는 중지·삭제하지 않는다. */
function checkStoppable(d: { id: number; kind: DeviceKind }, currentId: number): void {
  if (d.kind === "main") throw new HttpError(409, "MAIN_PC", "메인 PC는 중지하거나 삭제할 수 없어요.");
  if (d.id === currentId) throw new HttpError(409, "CURRENT_DEVICE", "지금 쓰는 PC는 중지하거나 삭제할 수 없어요. 다른 PC나 메인 PC에서 하세요.");
}

/** 중지: 기기 세션과 PIN 세션을 한 트랜잭션에서 끝내고, 처리 중이던 요청(내려받기 등)도 끊는다. 등록은 남아 재연결하면 이어진다. 다시 등록하는 링크가 기다리면 함께 닫는다. */
export async function suspendDevice(pool: Pool, hub: AccessHub, by: By, id: number, now: Date): Promise<void> {
  const closed = await withTx(pool, async (c) => {
    const waiting = await closeReregister(c, by, id, now);
    const d = await lockDevice(c, id, { by, now });
    checkStoppable(d, by.device.id);
    if (d.status === "suspended") throw new HttpError(409, "UNCHANGED", "이미 중지한 PC예요.");
    await c.query("UPDATE devices SET status = 'suspended', session_epoch = session_epoch + 1, stopped_by = $2, stopped_at = $3 WHERE id = $1", [id, by.user.id, now]);
    await endPinSessions(c, { deviceId: id }, "device_suspended", now);
    await audit(c, "device_suspended", by.user.tailscale_login, await about(c, d));
    return waiting;
  });
  forgetInvites(hub, closed);
  hub.cut(id);
}

export async function resumeDevice(pool: Pool, by: By, id: number, now: Date): Promise<void> {
  await withTx(pool, async (c) => {
    const d = await lockDevice(c, id, { by, now });
    if (d.status !== "suspended") throw new HttpError(409, "UNCHANGED", "중지한 PC가 아니에요.");
    await c.query("UPDATE devices SET status = 'active', stopped_by = NULL, stopped_at = NULL WHERE id = $1", [id]);
    await audit(c, "device_resumed", by.user.tailscale_login, await about(c, d));
  });
}

/** 삭제: 바로 끊기고 목록에서 사라진다. 다시 쓰려면 새로 등록해야 한다. 행은 감사 기록이 가리키므로 남기고 키만 비운다. */
export async function deleteDevice(pool: Pool, hub: AccessHub, by: By, id: number, now: Date): Promise<void> {
  const { keyId, closed } = await withTx(pool, async (c) => {
    const waiting = await closeReregister(c, by, id, now);
    const d = await lockDevice(c, id, { by, now });
    checkStoppable(d, by.device.id);
    await c.query(
      `UPDATE devices SET status = 'deleted', session_epoch = session_epoch + 1, public_key = NULL, key_id = NULL, stopped_by = $2, stopped_at = $3
        WHERE id = $1`,
      [id, by.user.id, now],
    );
    await endPinSessions(c, { deviceId: id }, "device_deleted", now);
    await audit(c, "device_deleted", by.user.tailscale_login, await about(c, d));
    // 쓰던 책임자를 나중에 삭제할 때 걸리지 않게 고른 사람도 비운다. 누가 쓰던 PC인지는 감사 기록에 있다.
    await c.query("DELETE FROM device_managers WHERE device_id = $1", [id]);
    // 없어진 PC의 잠금은 뜻이 없다. 그 알림도 함께 닫는다.
    await c.query("DELETE FROM pin_tries WHERE device_id = $1", [id]);
    await c.query("UPDATE notifications SET resolved_by = $2, resolved_at = $3 WHERE kind = 'pin_locked' AND resolved_at IS NULL AND detail->>'device_id' = $1::text", [id, by.user.id, now]);
    return { keyId: d.key_id, closed: waiting };
  });
  forgetInvites(hub, closed);
  if (keyId) hub.keys.delete(keyId);
  hub.cut(id);
}
