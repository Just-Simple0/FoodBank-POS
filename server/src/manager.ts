import { activatePending, approveUser, setShared } from "./accounts.js";
import { audit, USER_COLS, type UserRow } from "./access.js";
import type { Client, Pool } from "./db.js";
import { withTx } from "./db.js";
import { hashPin, weakPinReason } from "./pin.js";
import { endPinSessions } from "./pin-session.js";

/**
 * 첫 책임자 계정(메인 PC에서 `pos create-manager`·`pos setup`). 이미 있는 계정이면 책임자·사용으로 바꾼다.
 * login은 normalizeLogin을 거친 값이어야 한다.
 */
export async function createManager(pool: Pool, login: string, name: string): Promise<number> {
  return withTx(pool, async (c) => {
    const { rows } = await c.query<{ id: number }>(
      `INSERT INTO users(tailscale_login, display_name, role, status, approved_at)
       VALUES ($1, $2, 'manager', 'active', now())
       ON CONFLICT (tailscale_login) DO UPDATE
         SET role = 'manager', status = 'active',
             display_name = COALESCE(NULLIF($2, ''), users.display_name),
             approved_at = COALESCE(users.approved_at, now())
       RETURNING id`,
      [login, name.trim()],
    );
    const userId = rows[0]!.id;
    await audit(c, "manager_created_cli", null, { user_id: userId });
    return userId;
  });
}

/** 설치 때 만드는 공용 계정의 이름. */
export const SHARED_NAME = "사무실 공용 계정";

/**
 * 메인 PC에서 본 이 Tailscale 계정의 상태.
 * shared: 이미 공용 계정, manager: 책임자 계정(공용으로 정할 수 없음), disabled: 책임자가 사용 중지함, new: 공용으로 정할 수 있음,
 * bad: 앱이 받지 않는 계정 이름(태그가 붙은 기기 등).
 */
export type AccountKind = "shared" | "manager" | "disabled" | "new" | "bad";

/** 앱이 받는 Tailscale 로그인 이름인지. 태그가 붙은 기기의 이름(tagged-devices)과 메인 PC 전용 직원의 이름('main-pc:<id>')은 아니다. */
const isAccountLogin = (login: string) => /^[^\s:]+@[^\s:]+$/.test(login);

function kindOf(u: UserRow | undefined): AccountKind {
  if (!u) return "new";
  if (u.status === "disabled") return "disabled";
  if (u.shared_account) return "shared";
  // 승인을 기다리는 계정은 역할이 정해지지 않았다(표에는 담당자로 있다).
  return u.role === "manager" ? "manager" : "new";
}

/** 그 계정의 상태만 본다. login은 normalizeLogin을 거친 값이어야 한다. */
export async function accountKind(pool: Pool, login: string): Promise<AccountKind> {
  if (!isAccountLogin(login)) return "bad";
  const { rows } = await pool.query<UserRow>(`SELECT ${USER_COLS} FROM users WHERE tailscale_login = $1`, [login]);
  return kindOf(rows[0]);
}

/**
 * 이 PC(사무실 PC)의 Tailscale 계정을 공용 계정으로 등록한다. 없으면 담당자·사용으로 만들고, 승인을 기다리면 담당자로 승인한다.
 * 이미 공용이면 그대로 둔다. 책임자 계정과 책임자가 사용 중지한 계정은 바꾸지 않고 그 상태를 돌려준다
 * (사용 중지는 책임자가 막은 것이라 설치 프로그램이 풀지 않는다. 책임자가 화면에서 다시 사용하게 한다).
 */
export async function registerSharedAccount(pool: Pool, login: string, now: Date = new Date()): Promise<Exclude<AccountKind, "new">> {
  if (!isAccountLogin(login)) return "bad";
  return withTx(pool, async (c) => {
    await c.query(
      `INSERT INTO users(tailscale_login, display_name, role, status) VALUES ($1, $2, 'staff', 'pending')
       ON CONFLICT (tailscale_login) DO NOTHING`,
      [login, SHARED_NAME],
    );
    const u = await lockByLogin(c, login);
    const kind = kindOf(u);
    if (!u) throw new Error("user row missing after upsert");
    if (kind !== "new") return kind;
    // 공용 계정은 기기 수를 제한하지 않으므로 기다리던 기기를 모두 등록한다.
    if (u.status === "pending") await approveUser(c, u.id, "staff", null, null);
    else {
      for (const id of await activatePending(c, u.id, null)) await audit(c, "device_registered", null, { user_id: u.id, device_id: id });
    }
    await setShared(c, u.id, true, null, now);
    return "shared";
  });
}

async function lockByLogin(c: Client, login: string): Promise<UserRow | undefined> {
  const { rows } = await c.query<UserRow>(`SELECT ${USER_COLS} FROM users WHERE tailscale_login = $1 FOR UPDATE`, [login]);
  return rows[0];
}

/**
 * 책임자 본인이 메인 PC에서 정한 첫 PIN. 임시 PIN이 아니라 바로 쓴다. 너무 쉬운 PIN이면 던진다.
 * 이미 PIN이 있으면 바꾸지 않는다(exists). 사용 중인 책임자가 아니면 missing.
 */
export async function setFirstPin(pool: Pool, login: string, pin: string, now: Date = new Date()): Promise<"set" | "exists" | "missing"> {
  const weak = weakPinReason(pin);
  if (weak) throw new Error(weak);
  const hash = await hashPin(pin);
  return withTx(pool, async (c) => {
    const u = await lockByLogin(c, login);
    if (!u || u.role !== "manager" || u.status !== "active") return "missing";
    const { rowCount } = await c.query(
      `UPDATE users SET pin_hash = $2, pin_set_at = $3, pin_must_change = false, pin_failed = 0, pin_locked_at = NULL
        WHERE id = $1 AND pin_hash IS NULL`,
      [u.id, hash, now],
    );
    if (!rowCount) return "exists";
    await endPinSessions(c, { userId: u.id }, "pin_changed", now);
    await audit(c, "pin_changed", null, { user_id: u.id });
    return "set";
  });
}

export interface ManagerPin {
  login: string;
  name: string;
  hasPin: boolean;
}

/** 사용 중인 책임자와 PIN이 있는지. */
export async function managerPins(pool: Pool): Promise<ManagerPin[]> {
  const { rows } = await pool.query<{ login: string; name: string; has: boolean }>(
    `SELECT tailscale_login AS login, display_name AS name, pin_hash IS NOT NULL AS has
       FROM users WHERE role = 'manager' AND status = 'active' AND tailscale_login IS NOT NULL ORDER BY id`,
  );
  return rows.map((r) => ({ login: r.login, name: r.name, hasPin: r.has }));
}
