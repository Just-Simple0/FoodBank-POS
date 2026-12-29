import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { hashPin, verifyPin, weakPinReason } from "../src/pin.js";
import { IDLE_GRACE_MS } from "../src/pin-session.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet, PEER_HEADER, peerFromHeader } from "./helpers/fake.js";

// 사무실 PC(공용 계정의 기기)에서 직원 고르기 + PIN. 모든 계정·기기는 가짜(example.com, 100.64.0.0/10)다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;
let clock: number;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

const MIN = 60_000;
const START = Date.UTC(2026, 11, 17, 1, 0, 0);

beforeEach(async () => {
  await pool.query("TRUNCATE notifications, audit_logs, pin_sessions, devices, login_events, users RESTART IDENTITY CASCADE");
  net = new FakeTailnet();
  clock = START;
  app = createApp({ pool, whois: net, remoteAddressOf: peerFromHeader, maxDevicesPerUser: 3, logError: () => undefined, now: () => new Date(clock) });
});

/** 그 tailnet 주소의 기기에서, 쿠키를 들고 요청하는 브라우저 하나. */
function browser(ip: string) {
  let cookie: string | null = null;
  const agent = request(app);
  const wrap = (r: request.Test) => {
    r.set(PEER_HEADER, ip);
    if (cookie) r.set("Cookie", cookie);
    return r.then((res) => {
      for (const c of (res.headers["set-cookie"] as unknown as string[] | undefined) ?? []) {
        const [pair] = c.split(";");
        cookie = c.includes("Max-Age=0") ? null : pair!;
      }
      return res;
    });
  };
  return {
    get: (p: string) => wrap(agent.get(p)),
    post: (p: string, body?: object) => wrap(agent.post(p).send(body ?? {})),
    patch: (p: string, body: object) => wrap(agent.patch(p).send(body)),
    get cookie() {
      return cookie;
    },
    set cookie(v: string | null) {
      cookie = v;
    },
  };
}

async function addUser(login: string, name: string, role: "staff" | "manager") {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now()) RETURNING id",
    [login, name, role],
  );
  return rows[0]!.id;
}

/** 책임자 개인 기기, 공용 계정(책임자가 정함)이 로그인한 사무실 PC, PIN을 받은 담당자·책임자. */
async function setup() {
  await addUser("boss@example.com", "책임자", "manager");
  const bossIp = net.addDevice("boss@example.com");
  const boss = browser(bossIp);
  assert.equal((await boss.get("/api/me")).body.state, "ok");

  const officeId = await addUser("office@example.com", "사무실 공용", "staff");
  const mainIp = net.addDevice("office@example.com");
  const main = browser(mainIp);
  const before = await main.get("/api/me");
  assert.equal(before.body.state, "ok");
  const mainDeviceId = before.body.device.id as number;
  const r = await boss.post(`/api/admin/users/${officeId}/shared`, { shared: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.sharedAccount, true);
  // 목록과 같은 모양으로 돌려준다(PIN 상태와 기기 수 포함)
  assert.deepEqual(r.body.user.pin, { set: false, mustChange: false, locked: false });
  assert.equal(r.body.user.activeDevices, 1);

  const staffId = await addUser("kim@example.com", "김사무", "staff");
  const managerId = await addUser("lee@example.com", "이관리", "manager");
  await addUser("nopin@example.com", "PIN없음", "staff");
  for (const [id, pin] of [
    [staffId, "111111"],
    [managerId, "222222"],
  ] as const) {
    assert.equal((await boss.post(`/api/admin/users/${id}/pin`, { pin })).status, 200);
  }
  return { boss, main, mainIp, mainDeviceId, officeId, staffId, managerId };
}

async function login(main: ReturnType<typeof browser>, userId: number, pin: string, next?: string) {
  const r = await main.post("/api/pin/login", { userId, pin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (next) assert.equal((await main.post("/api/me/pin", { current: pin, next })).status, 200);
}

describe("PIN 해시", () => {
  it("맞는 PIN만 맞고, 쉬운 PIN은 막는다", async () => {
    const h = await hashPin("482913");
    assert.ok(await verifyPin("482913", h));
    assert.ok(!(await verifyPin("482914", h)));
    assert.ok(!(await verifyPin("482913", "scrypt$1048576$8$1$AAAA$BBBB")));
    assert.equal(weakPinReason("482913"), null);
    for (const p of ["000000", "123456", "987654", "12345", "abcdef"]) assert.ok(weakPinReason(p), p);
  });
});

describe("공용 계정(사무실 PC)", () => {
  it("공용 계정으로 정하면 직원을 고르기 전에는 아무것도 열리지 않는다", async () => {
    const { main } = await setup();
    const me = await main.get("/api/me");
    assert.equal(me.body.state, "pin_required");
    assert.equal(me.body.shared, true);
    const c = await main.get("/api/customers");
    assert.equal(c.status, 403);
    assert.equal(c.body.error, "PIN_REQUIRED");
  });

  it("직원 목록에는 PIN을 받은 사용 중 계정만, 공용 계정은 빼고 나온다", async () => {
    const { main, staffId, managerId } = await setup();
    const r = await main.get("/api/pin/staff");
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.body.staff.map((s: { id: number }) => s.id).sort(),
      [staffId, managerId].sort(),
    );
    assert.deepEqual(Object.keys(r.body.staff[0]).sort(), ["id", "locked", "name", "role"]);
  });

  it("공용 계정의 기기가 아니면 직원 목록을 볼 수 없다", async () => {
    const { boss } = await setup();
    const r = await boss.get("/api/pin/staff");
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "NOT_SHARED");
  });

  it("임시 PIN으로 들어오면 PIN을 바꾸기 전에는 PIN 바꾸기만 열린다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111");
    const me = await main.get("/api/me");
    assert.equal(me.body.state, "ok");
    assert.equal(me.body.user.id, staffId);
    assert.deepEqual(me.body.pin, { id: me.body.pin.id, mustChange: true, idleMs: 10 * MIN });
    assert.ok(Number.isInteger(me.body.pin.id));
    assert.equal((await main.get("/api/customers")).body.error, "PIN_CHANGE_REQUIRED");

    assert.equal((await main.post("/api/me/pin", { current: "111111", next: "123456" })).body.error, "WEAK_PIN");
    assert.equal((await main.post("/api/me/pin", { current: "111111", next: "111111" })).body.error, "WEAK_PIN");
    assert.equal((await main.post("/api/me/pin", { current: "111111", next: "482913" })).status, 200);
    assert.equal((await main.get("/api/me")).body.pin.mustChange, false);
    assert.equal((await main.get("/api/customers")).status, 200);
  });

  it("고른 직원으로 기록하고, 사무실 PC와 세션을 함께 남긴다", async () => {
    const { main, mainDeviceId, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    const { rows } = await pool.query<{ type: string; actor: string; data: Record<string, unknown> }>(
      "SELECT type, actor, data FROM audit_logs WHERE type IN ('pin_login','pin_changed') ORDER BY id",
    );
    assert.deepEqual(rows.map((r) => [r.type, r.actor]), [
      ["pin_login", "kim@example.com"],
      ["pin_changed", "kim@example.com"],
    ]);
    assert.equal(rows[0]!.data.device_id, mainDeviceId);
    assert.equal(rows[1]!.data.shared_device_id, mainDeviceId);
    assert.equal(typeof rows[1]!.data.pin_session_id, "number");
  });

  it("5번 틀리면 잠기고, 책임자가 풀면 다시 고를 수 있다", async () => {
    const { boss, main, staffId } = await setup();
    for (let i = 1; i <= 4; i++) {
      const r = await main.post("/api/pin/login", { userId: staffId, pin: "999999" });
      assert.equal(r.status, 401);
      assert.equal(r.body.details.remaining, 5 - i);
    }
    const fifth = await main.post("/api/pin/login", { userId: staffId, pin: "999999" });
    assert.equal(fifth.status, 423);
    // 잠긴 뒤에는 맞는 PIN도 받지 않는다.
    assert.equal((await main.post("/api/pin/login", { userId: staffId, pin: "111111" })).status, 423);
    const list = await main.get("/api/pin/staff");
    assert.equal(list.body.staff.find((s: { id: number }) => s.id === staffId).locked, true);
    const users = await boss.get("/api/admin/users");
    assert.deepEqual(users.body.users.find((u: { id: number }) => u.id === staffId).pin, { set: true, mustChange: true, locked: true });
    const notes = await boss.get("/api/admin/notifications?open=1");
    assert.ok(notes.body.notifications.some((n: { kind: string; detail: { user_id: number } }) => n.kind === "pin_locked" && n.detail.user_id === staffId));
    const logs = (await pool.query<{ type: string; actor: string | null }>("SELECT type, actor FROM audit_logs WHERE type LIKE 'pin_%' AND type <> 'pin_reset' ORDER BY id")).rows;
    assert.deepEqual(logs.map((r) => r.type), ["pin_failed", "pin_failed", "pin_failed", "pin_failed", "pin_failed", "pin_locked"]);
    // 누가 넣었는지 모르므로 행위자는 비워 둔다(고른 직원은 data.user_id).
    assert.ok(logs.every((r) => r.actor === null));

    assert.equal((await boss.post(`/api/admin/users/${staffId}/pin/unlock`)).status, 200);
    assert.equal((await boss.post(`/api/admin/users/${staffId}/pin/unlock`)).body.error, "NOT_LOCKED");
    assert.equal((await boss.get("/api/admin/notifications?open=1")).body.notifications.length, 0);
    await login(main, staffId, "111111");
  });

  it("맞히면 틀린 횟수가 0으로 돌아간다", async () => {
    const { main, staffId } = await setup();
    for (let i = 0; i < 4; i++) await main.post("/api/pin/login", { userId: staffId, pin: "999999" });
    await login(main, staffId, "111111");
    await main.post("/api/pin/lock");
    const r = await main.post("/api/pin/login", { userId: staffId, pin: "999999" });
    assert.equal(r.body.details.remaining, 4);
  });

  it("공용 계정이나 PIN 없는 직원, 없는 번호는 고를 수 없다", async () => {
    const { main, officeId } = await setup();
    const nopin = (await pool.query<{ id: number }>("SELECT id FROM users WHERE tailscale_login = 'nopin@example.com'")).rows[0]!.id;
    for (const id of [officeId, nopin, 9999]) {
      const r = await main.post("/api/pin/login", { userId: id, pin: "111111" });
      assert.equal(r.status, 404, String(id));
    }
  });

  it("책임자를 고르면 관리 기능이 열리고, 5분 손대지 않으면 잠긴다", async () => {
    const { main, managerId } = await setup();
    await login(main, managerId, "222222", "482913");
    assert.equal((await main.get("/api/me")).body.pin.idleMs, 5 * MIN);
    assert.equal((await main.get("/api/admin/users")).status, 200);
    clock += 4 * MIN;
    // 화면의 자동 새로 고침(GET)은 손댄 것으로 보지 않는다.
    assert.equal((await main.get("/api/admin/users")).status, 200);
    // 화면은 5분에 잠그고, 서버는 활동 알림이 늦게 간 만큼(IDLE_GRACE_MS) 더 기다린다.
    clock += 1 * MIN + 1000;
    assert.equal((await main.get("/api/admin/users")).status, 200);
    clock += IDLE_GRACE_MS;
    const r = await main.get("/api/admin/users");
    assert.equal(r.body.error, "PIN_REQUIRED");
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
    const { rows } = await pool.query("SELECT end_reason FROM pin_sessions ORDER BY id");
    assert.deepEqual(rows.map((r) => r.end_reason), ["idle"]);
  });

  it("담당자는 10분, 화면을 만지면(activity) 그만큼 다시 늘어난다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    clock += 9 * MIN;
    assert.equal((await main.post("/api/pin/activity")).status, 200);
    clock += 9 * MIN;
    assert.equal((await main.get("/api/me")).body.state, "ok");
    clock += 1 * MIN + IDLE_GRACE_MS + 1000;
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
  });

  it("담당자로 고르면 관리 기능은 열리지 않는다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await main.get("/api/admin/users")).body.error, "MANAGER_ONLY");
  });

  it("잠금 버튼을 누르면 세션이 끝나고 다시 고르는 화면으로", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    const token = main.cookie;
    const lock = await main.post("/api/pin/lock");
    assert.equal(lock.status, 200);
    // 쿠키는 지우지 않는다(늦게 온 응답이 다음 직원의 쿠키를 지우지 않게). 끝난 세션의 쿠키로는 들어올 수 없다.
    assert.equal(lock.headers["set-cookie"], undefined);
    assert.equal(main.cookie, token);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
    assert.ok((await pool.query("SELECT 1 FROM audit_logs WHERE type = 'pin_lock'")).rowCount);
  });

  it("앞 직원의 잠금 요청이 다음 직원이 들어간 뒤에 도착해도 새 세션은 그대로다", async () => {
    const { main, staffId, managerId } = await setup();
    await login(main, staffId, "111111", "482913");
    const first = main.cookie;
    await login(main, managerId, "222222");
    const second = main.cookie;
    // 다른 탭에서 앞 쿠키를 들고 보낸 잠금 요청이 늦게 처리된 경우
    main.cookie = first;
    const late = await main.post("/api/pin/lock");
    assert.equal(late.status, 200);
    // 브라우저의 지금 쿠키(다음 직원의 것)를 지우라는 응답을 보내지 않는다
    assert.equal(late.headers["set-cookie"], undefined);
    main.cookie = second;
    const me = await main.get("/api/me");
    assert.equal(me.body.state, "ok");
    assert.equal(me.body.user.id, managerId);
  });

  it("공용 계정으로 새 기기가 들어와도 PIN 없이는 못 쓰고, 사무실 PC의 쿠키도 통하지 않는다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    // Tailscale을 다시 깔았거나 다른 PC에서 같은 공용 계정으로 들어온 경우.
    const otherIp = net.addDevice("office@example.com");
    const other = browser(otherIp);
    const fresh = await other.get("/api/me");
    assert.equal(fresh.body.state, "pin_required");
    assert.equal((await other.get("/api/customers")).body.error, "PIN_REQUIRED");
    // 사무실 PC에서 연 세션의 쿠키는 그 기기에서만 통한다.
    other.cookie = main.cookie;
    const me = await other.get("/api/me");
    assert.equal(me.body.state, "pin_required");
    assert.equal(me.body.pin, null);
    assert.equal((await main.get("/api/me")).body.state, "ok");
  });

  it("다른 직원으로 바꿔 고르면 앞 세션은 끝난다", async () => {
    const { main, staffId, managerId } = await setup();
    await login(main, staffId, "111111", "482913");
    await login(main, managerId, "222222");
    const { rows } = await pool.query("SELECT user_id, end_reason FROM pin_sessions ORDER BY id");
    assert.deepEqual(rows.map((r) => [Number(r.user_id), r.end_reason]), [
      [staffId, "replaced"],
      [managerId, null],
    ]);
  });

  it("책임자가 임시 PIN을 다시 주거나 사용을 멈추면 열려 있던 세션이 끝난다", async () => {
    const { boss, main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await boss.post(`/api/admin/users/${staffId}/pin`, { pin: "333333" })).status, 200);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
    await login(main, staffId, "333333", "584920");
    assert.equal((await boss.patch(`/api/admin/users/${staffId}`, { status: "disabled" })).status, 200);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
    assert.equal((await main.post("/api/pin/login", { userId: staffId, pin: "584920" })).status, 404);
  });

  it("사용을 멈추는 즉시 세션이 끝나, 사무실 PC에서 요청이 오기 전에 다시 사용하게 해도 예전 세션은 살아나지 않는다", async () => {
    const { boss, main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await boss.patch(`/api/admin/users/${staffId}`, { status: "disabled" })).status, 200);
    const { rows } = await pool.query("SELECT end_reason FROM pin_sessions WHERE user_id = $1", [staffId]);
    assert.deepEqual(rows.map((r) => r.end_reason), ["user_changed"]);
    assert.equal((await boss.patch(`/api/admin/users/${staffId}`, { status: "active" })).status, 200);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
  });

  it("공용 계정을 사용 중지하면 그 기기의 직원 세션도 끝나, 다시 사용하게 해도 PIN부터 넣어야 한다", async () => {
    const { boss, main, officeId, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await boss.patch(`/api/admin/users/${officeId}`, { status: "disabled" })).status, 200);
    const { rows } = await pool.query("SELECT end_reason FROM pin_sessions WHERE user_id = $1", [staffId]);
    assert.deepEqual(rows.map((r) => r.end_reason), ["user_changed"]);
    assert.equal((await boss.patch(`/api/admin/users/${officeId}`, { status: "active" })).status, 200);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
  });

  it("직원 로그인과 공용 계정 사용 중지가 겹쳐도 세션이 남지 않는다", async () => {
    const { main, officeId, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    await main.post("/api/pin/lock");
    // 책임자의 사용 중지가 공용 계정 줄을 잡은 채 진행되는 동안 직원이 로그인한다
    const c = await pool.connect();
    let committed = false;
    let pending: Promise<unknown> | undefined;
    try {
      await c.query("BEGIN");
      await c.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [officeId]);
      await c.query("UPDATE users SET status = 'disabled' WHERE id = $1", [officeId]);
      const login = main.post("/api/pin/login", { userId: staffId, pin: "482913" });
      pending = login.then(() => undefined, () => undefined);
      // 로그인이 공용 계정 줄의 잠금을 기다리기 시작할 때까지 기다린다(시간만 재지 않고 상태로 확인)
      for (let i = 0; ; i++) {
        const w = await pool.query(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%FOR SHARE%' AND datname = current_database()",
        );
        if (w.rows[0].n > 0) break;
        assert.ok(i < 200, "로그인이 공용 계정 줄을 기다리지 않았어요");
        await new Promise((r) => setTimeout(r, 25));
      }
      await c.query(
        "UPDATE pin_sessions SET ended_at = now(), end_reason = 'user_changed' WHERE ended_at IS NULL AND device_id IN (SELECT id FROM devices WHERE user_id = $1)",
        [officeId],
      );
      await c.query("COMMIT");
      committed = true;
      const res = await login;
      assert.equal(res.status, 409);
      assert.equal(res.body.error, "NOT_SHARED");
    } finally {
      // 중간에 실패해도 열린 트랜잭션을 되돌리고, 기다리던 요청이 끝난 뒤 연결을 돌려준다(다음 테스트가 막히지 않게).
      if (!committed) await c.query("ROLLBACK").catch(() => undefined);
      await pending;
      c.release();
    }
    const open = await pool.query("SELECT count(*)::int AS n FROM pin_sessions WHERE ended_at IS NULL");
    assert.equal(open.rows[0].n, 0);
  });

  it("공용 계정을 되돌리면 세션이 끝나고 그 계정으로 돌아간다", async () => {
    const { boss, main, officeId, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await boss.post(`/api/admin/users/${officeId}/shared`, { shared: false })).status, 200);
    const me = await main.get("/api/me");
    assert.equal(me.body.state, "ok");
    assert.equal(me.body.user.login, "office@example.com");
    const { rows } = await pool.query("SELECT end_reason FROM pin_sessions");
    assert.deepEqual(rows.map((r) => r.end_reason), ["not_shared"]);
  });

  it("공용 계정은 기기 수를 세지 않는다. 사무실 PC가 몇 대든 접속하면 바로 직원 고르기가 뜬다", async () => {
    const { boss, officeId, staffId } = await setup();
    const pcs = Array.from({ length: 5 }, () => browser(net.addDevice("office@example.com")));
    for (const pc of pcs) {
      const me = await pc.get("/api/me");
      assert.equal(me.body.state, "pin_required");
      assert.equal((await pc.get("/api/pin/staff")).status, 200);
    }
    await login(pcs[4]!, staffId, "111111", "482913");
    assert.equal((await pcs[4]!.get("/api/me")).body.user.displayName, "김사무");
    const listed = (await boss.get("/api/admin/users")).body.users.find((u: { id: number }) => u.id === officeId);
    assert.equal(listed.activeDevices, 6);
    // 개인 계정은 그대로 3대까지다.
    const states: string[] = [];
    for (let i = 0; i < 4; i++) states.push((await browser(net.addDevice("kim@example.com")).get("/api/me")).body.state);
    assert.deepEqual(states, ["ok", "ok", "ok", "device_limit"]);
  });

  it("공용 계정의 기기라도 책임자가 해제한 기기와 다른 계정에 등록된 기기는 막는다", async () => {
    const { boss } = await setup();
    const ip = net.addDevice("office@example.com");
    const pc = browser(ip);
    const id = (await pc.get("/api/me")).body.device.id;
    assert.equal((await boss.post(`/api/admin/devices/${id}/revoke`)).status, 200);
    assert.equal((await pc.get("/api/me")).body.state, "device_blocked");
    assert.equal((await pc.get("/api/pin/staff")).body.error, "DEVICE_BLOCKED");
    // 김사무의 기기로 등록된 PC가 사무실 계정으로 다시 로그인했다.
    assert.equal((await browser(net.addDevice("kim@example.com", { nodeId: "nSAMECNTRL" })).get("/api/me")).body.state, "ok");
    assert.equal((await browser(net.addDevice("office@example.com", { nodeId: "nSAMECNTRL" })).get("/api/me")).body.state, "device_conflict");
  });

  it("한도 때문에 기다리던 기기는 공용 계정으로 정하면 등록되고, 해제하면 먼저 등록한 3대만 남는다", async () => {
    const { boss } = await setup();
    // 승인하기 전에 다섯 대가 접속해 두면 승인할 때 세 대만 등록되고 두 대는 기다린다.
    const pcs = Array.from({ length: 5 }, () => browser(net.addDevice("desk@example.com")));
    for (const pc of pcs) assert.equal((await pc.get("/api/me")).body.state, "pending_user");
    const id = (await pool.query("SELECT id FROM users WHERE tailscale_login = 'desk@example.com'")).rows[0].id as number;
    assert.equal((await boss.post(`/api/admin/users/${id}/approve`, { role: "staff" })).status, 200);
    const states = async () => {
      const out: string[] = [];
      for (const pc of pcs) out.push((await pc.get("/api/me")).body.state);
      return out;
    };
    const limited = ["ok", "ok", "ok", "device_limit", "device_limit"];
    assert.deepEqual(await states(), limited);

    const on = await boss.post(`/api/admin/users/${id}/shared`, { shared: true });
    assert.equal(on.body.user.activeDevices, 5);
    assert.deepEqual(await states(), Array(5).fill("pin_required"));

    // 되돌리면 PIN 없이 쓰이게 되므로 한도를 넘는 기기는 다시 막힌다. 막아 둔(blocked) 것은 아니라 다시 정하면 살아난다.
    const off = await boss.post(`/api/admin/users/${id}/shared`, { shared: false });
    assert.equal(off.body.user.activeDevices, 3);
    assert.deepEqual(await states(), limited);
    const devices = (await boss.get(`/api/admin/users/${id}/devices`)).body.devices as { status: string; blocked: boolean }[];
    assert.deepEqual(devices.map((d) => [d.status, d.blocked]), [
      ["active", false],
      ["active", false],
      ["active", false],
      ["pending", false],
      ["pending", false],
    ]);
    const { rows } = await pool.query("SELECT data FROM audit_logs WHERE type = 'account_shared' AND (data->>'user_id')::int = $1 ORDER BY id", [id]);
    assert.equal(rows[0].data.devices_activated.length, 2);
    assert.deepEqual([...rows[1].data.devices_waiting].sort(), [...rows[0].data.devices_activated].sort());

    assert.equal((await boss.post(`/api/admin/users/${id}/shared`, { shared: true })).body.user.activeDevices, 5);
    assert.deepEqual(await states(), Array(5).fill("pin_required"));
  });

  it("내 PIN 바꾸기는 개인 기기에서도 되고, 지금 PIN을 틀리면 같은 횟수로 센다", async () => {
    const { staffId } = await setup();
    const kim = browser(net.addDevice("kim@example.com"));
    assert.equal((await kim.get("/api/me")).body.state, "ok");
    const wrong = await kim.post("/api/me/pin", { current: "000001", next: "482913" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.details.remaining, 4);
    assert.equal((await kim.post("/api/me/pin", { current: "111111", next: "482913" })).status, 200);
    const { rows } = await pool.query("SELECT pin_must_change, pin_failed FROM users WHERE id = $1", [staffId]);
    assert.deepEqual(rows[0], { pin_must_change: false, pin_failed: 0 });
    const nopin = browser(net.addDevice("nopin@example.com"));
    assert.equal((await nopin.post("/api/me/pin", { current: "111111", next: "482913" })).body.error, "NO_PIN");
  });

  it("내 계정·책임자·사무실 PC 전용 직원은 공용 계정이 될 수 없고, 공용 계정은 책임자나 PIN을 받을 수 없다", async () => {
    const { boss, officeId, managerId } = await setup();
    const bossId = (await boss.get("/api/me")).body.user.id;
    const shared = (id: number) => boss.post(`/api/admin/users/${id}/shared`, { shared: true });
    assert.equal((await shared(bossId)).body.error, "SELF");
    assert.equal((await shared(managerId)).body.error, "NOT_STAFF");
    assert.equal((await shared(officeId)).body.error, "UNCHANGED");
    const pc = (await boss.post("/api/admin/users", { name: "박전용", role: "staff", pin: "333333" })).body.user.id;
    assert.equal((await shared(pc)).body.error, "MAIN_PC_ONLY");
    assert.equal((await boss.patch(`/api/admin/users/${officeId}`, { role: "manager" })).body.error, "SHARED_ACCOUNT");
    assert.equal((await boss.post(`/api/admin/users/${officeId}/pin`, { pin: "333333" })).body.error, "SHARED_ACCOUNT");
    await assert.rejects(pool.query("UPDATE users SET role = 'manager' WHERE id = $1", [officeId]), /users_shared_account_staff/);
    const listed = (await boss.get("/api/admin/users")).body.users.find((u: { id: number }) => u.id === officeId);
    assert.equal(listed.sharedAccount, true);
    assert.ok((await pool.query("SELECT 1 FROM audit_logs WHERE type = 'account_shared'")).rowCount);
  });

  it("공용 계정이 되면 그 계정이 받아 둔 PIN은 지운다", async () => {
    const { boss } = await setup();
    const id = await addUser("desk@example.com", "사무실 2", "staff");
    assert.equal((await boss.post(`/api/admin/users/${id}/pin`, { pin: "333333" })).status, 200);
    assert.equal((await boss.post(`/api/admin/users/${id}/shared`, { shared: true })).status, 200);
    const { rows } = await pool.query("SELECT pin_hash FROM users WHERE id = $1", [id]);
    assert.equal(rows[0].pin_hash, null);
  });

  it("임시 PIN은 숫자 6자리만, 담당자는 줄 수 없다", async () => {
    const { boss, main, staffId, managerId } = await setup();
    assert.equal((await boss.post(`/api/admin/users/${staffId}/pin`, { pin: "12345" })).body.error, "BAD_PIN");
    await login(main, staffId, "111111", "482913");
    assert.equal((await main.post(`/api/admin/users/${managerId}/pin`, { pin: "000000" })).body.error, "MANAGER_ONLY");
  });
});

describe("사무실 PC 전용 직원", () => {
  it("책임자가 이름과 임시 PIN으로 만들면 사무실 PC에서 그 이름으로 일한다", async () => {
    const { boss, main } = await setup();
    const r = await boss.post("/api/admin/users", { name: "  박  전용 ", role: "staff", pin: "333333" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const u = r.body.user;
    assert.equal(u.displayName, "박 전용");
    assert.equal(u.mainPcOnly, true);
    assert.equal(u.login, null);
    assert.equal(u.status, "active");
    assert.deepEqual(u.pin, { set: true, mustChange: true, locked: false });

    const listed = (await boss.get("/api/admin/users")).body.users.find((x: { id: number }) => x.id === u.id);
    assert.equal(listed.login, null);
    assert.equal(listed.mainPcOnly, true);
    const staff = (await main.get("/api/pin/staff")).body.staff as { id: number; name: string }[];
    assert.ok(staff.some((s) => s.id === u.id && s.name === "박 전용"));

    await login(main, u.id, "333333", "482913");
    const me = (await main.get("/api/me")).body;
    assert.equal(me.user.id, u.id);
    assert.equal(me.user.mainPcOnly, true);
    assert.equal(me.user.login, null);
    assert.equal((await main.get("/api/customers")).status, 200);

    // 감사 기록은 안에서 쓰는 이름(main-pc:<id>)으로 남고, 화면에는 직원 이름이 붙는다.
    const logs = (await boss.get("/api/admin/audit-logs")).body.logs as { type: string; actor: string; actorName: string | null; target: { name: string | null } | null }[];
    const created = logs.find((l) => l.type === "user_created_main_pc")!;
    assert.equal(created.actor, "boss@example.com");
    assert.equal(created.target!.name, "박 전용");
    const changed = logs.find((l) => l.type === "pin_changed")!;
    assert.equal(changed.actor, `main-pc:${u.id}`);
    assert.equal(changed.actorName, "박 전용");
  });

  it("책임자로 만들면 사무실 PC에서 관리 기능이 열린다", async () => {
    const { boss, main } = await setup();
    const { body } = await boss.post("/api/admin/users", { name: "최관리", role: "manager", pin: "444444" });
    await login(main, body.user.id, "444444", "593024");
    assert.equal((await main.get("/api/admin/users")).status, 200);
    assert.equal((await main.get("/api/me")).body.pin.idleMs, 5 * MIN);
  });

  it("이름이 겹치거나 PIN이 6자리가 아니면 만들지 않고, 담당자는 만들 수 없다", async () => {
    const { boss, main, staffId } = await setup();
    assert.equal((await boss.post("/api/admin/users", { name: "김사무", role: "staff", pin: "333333" })).body.error, "NAME_TAKEN");
    assert.equal((await boss.post("/api/admin/users", { name: "박전용", role: "staff", pin: "3333" })).body.error, "BAD_PIN");
    assert.equal((await boss.post("/api/admin/users", { name: "   ", role: "staff", pin: "333333" })).status, 400);
    assert.equal((await boss.post("/api/admin/users", { name: "가".repeat(41), role: "staff", pin: "333333" })).status, 400);
    await login(main, staffId, "111111", "482913");
    assert.equal((await main.post("/api/admin/users", { name: "박전용", role: "staff", pin: "333333" })).body.error, "MANAGER_ONLY");
    const { rows } = await pool.query("SELECT 1 FROM users WHERE main_pc_only");
    assert.equal(rows.length, 0);
  });

  it("':'가 든 Tailscale 로그인은 받지 않고, 'main-pc:'는 전용 직원에게만 쓴다", async () => {
    const odd = browser(net.addDevice("main-pc:1"));
    const r = await odd.get("/api/me");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "BAD_LOGIN");
    await assert.rejects(
      pool.query("INSERT INTO users(tailscale_login, display_name, status) VALUES ('main-pc:9', 'x', 'active')"),
      /users_main_pc_only_login/,
    );
    await assert.rejects(
      pool.query("INSERT INTO users(tailscale_login, display_name, status, main_pc_only) VALUES ('a@example.com', 'x', 'active', true)"),
      /users_main_pc_only_login/,
    );
  });
});
