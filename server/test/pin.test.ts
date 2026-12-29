import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { PoolClient } from "pg";
import request from "supertest";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import { cookieNames } from "../src/cookies.js";
import type { Pool } from "../src/db.js";
import { hashPin, verifyPin, weakPinReason } from "../src/pin.js";
import { IDLE_GRACE_MS } from "../src/pin-session.js";
import { Browser, PUBLIC_ORIGIN, PublicBrowser } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 직원 고르기 + PIN. 모든 직원은 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let outside: ReturnType<typeof createApp>;
let hub: AccessHub;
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
const PIN = cookieNames.pin.local;

beforeEach(async () => {
  await pool.query("TRUNCATE notifications, audit_logs, pin_sessions, device_invites, devices, login_events, users RESTART IDENTITY CASCADE");
  clock = START;
  const now = () => new Date(clock);
  hub = new AccessHub(pool, { publicOrigin: PUBLIC_ORIGIN, now });
  app = createApp({ pool, origin: "local", hub, logError: () => undefined, now });
  outside = createApp({ pool, origin: "public", hub, logError: () => undefined, now });
});

async function addUser(login: string, name: string, role: "staff" | "manager") {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now()) RETURNING id",
    [login, name, role],
  );
  return rows[0]!.id;
}

/** boss: 이미 들어와 있는 책임자. main: 아직 아무도 고르지 않은 메인 PC의 브라우저. PIN을 받은 담당자·책임자. */
async function setup() {
  await addUser("boss@example.com", "책임자", "manager");
  const boss = new Browser(app);
  boss.cookies.set(...((await signIn(pool, "boss@example.com")).split("=") as [string, string]));
  const main = new Browser(app);
  const mainDeviceId = (await main.get("/api/me")).body.device.id as number;
  const staffId = await addUser("kim@example.com", "김사무", "staff");
  const managerId = await addUser("lee@example.com", "이관리", "manager");
  await addUser("nopin@example.com", "PIN없음", "staff");
  for (const [id, pin] of [
    [staffId, "111111"],
    [managerId, "222222"],
  ] as const) {
    assert.equal((await boss.post(`/api/admin/users/${id}/pin`, { pin })).status, 200);
  }
  await pool.query("UPDATE users SET pin_hash = NULL WHERE tailscale_login = 'nopin@example.com'");
  return { boss, main, mainDeviceId, staffId, managerId };
}

/** 여러 직원이 쓰는 PC로 등록한 하나. */
async function sharedPc(boss: Browser) {
  const made = await boss.post("/api/admin/device-invites", { kind: "shared", name: "창구 2번" });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const pc = await PublicBrowser.open(outside);
  assert.equal((await pc.register({ code: made.body.code })).status, 201);
  return pc;
}

async function login(main: Browser, userId: number, pin: string, next?: string) {
  const r = await main.post("/api/pin/login", { userId, pin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // 화면은 이 번호가 내 상태의 것과 같을 때만 안쪽을 연다.
  assert.equal(r.body.sessionId, (await main.get("/api/me")).body.pin.id);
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

describe("직원 고르기와 PIN", () => {
  it("직원을 고르기 전에는 아무것도 열리지 않는다", async () => {
    const { main } = await setup();
    const me = await main.get("/api/me");
    assert.deepEqual(me.body, { state: "pin_required", user: null, device: { id: me.body.device.id, kind: "main", name: "메인 PC", epoch: 0 }, pin: null, web: null });
    const c = await main.get("/api/customers");
    assert.equal(c.status, 403);
    assert.equal(c.body.error, "PIN_REQUIRED");
  });

  it("내보내는 화면의 빌드를 함께 알려, 화면이 바뀌면 달라진다", async () => {
    await setup();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-build-"));
    const build = async (html: string) => {
      fs.writeFileSync(path.join(dir, "index.html"), html);
      return (await request(createApp({ pool, origin: "local", webDir: dir })).get("/api/me")).body.web as string;
    };
    const one = await build('<script src="/assets/index-a.js"></script>');
    assert.match(one, /^[0-9a-f]{12}$/);
    assert.equal(await build('<script src="/assets/index-a.js"></script>'), one);
    assert.notEqual(await build('<script src="/assets/index-b.js"></script>'), one);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("직원 목록에는 PIN을 받은 사용 중 직원만 나온다", async () => {
    const { main, staffId, managerId } = await setup();
    const r = await main.get("/api/pin/staff");
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.body.staff.map((s: { id: number }) => s.id).sort(),
      [1, staffId, managerId].sort(),
    );
    assert.deepEqual(Object.keys(r.body.staff[0]).sort(), ["id", "locked", "name", "role"]);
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

  it("고른 직원으로 기록하고, 어느 PC의 어느 세션인지 함께 남긴다", async () => {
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

  it("PC 하나에서 1분에 30번까지만 확인한다. 이미 쓰는 직원과 다른 PC는 그대로다", async () => {
    const { boss, main, staffId } = await setup();
    const pc = await sharedPc(boss);
    const send = (b: Browser) => b.post("/api/pin/login", { userId: 9999, pin: "111111" });
    const rs = await Promise.all(Array.from({ length: 40 }, () => send(main)));
    assert.equal(rs.filter((r) => r.status === 404).length, 30);
    assert.equal(rs.filter((r) => r.status === 429 && r.body.error === "TOO_MANY").length, 10);
    assert.equal((await main.post("/api/pin/login", { userId: staffId, pin: "111111" })).status, 429);
    assert.equal((await boss.get("/api/admin/users")).status, 200);
    await login(pc, staffId, "111111", "482913");
    // 막힌 시도는 틀린 것으로 세지 않는다.
    assert.equal((await pool.query("SELECT 1 FROM pin_tries WHERE user_id = $1", [staffId])).rowCount, 0);
    clock += MIN;
    await login(main, staffId, "482913");
  });

  it("PIN을 확인하는 동안 DB 연결을 붙잡지 않는다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111");
    const connect = pool.connect.bind(pool) as (...a: unknown[]) => Promise<PoolClient>;
    let held = 0;
    // pool.query도 안에서 connect를 부른다(콜백으로). 트랜잭션이 붙잡은 시간만 잰다.
    pool.connect = (async (...a: unknown[]) => {
      const c = await connect(...a);
      if (a.length) return c;
      const at = performance.now();
      const release = c.release.bind(c);
      c.release = (...b) => ((held += performance.now() - at), (c.release = release), release(...b));
      return c;
    }) as typeof pool.connect;
    try {
      for (const send of [
        () => main.post("/api/me/pin", { current: "999999", next: "482913" }),
        () => main.post("/api/pin/login", { userId: staffId, pin: "111111" }),
      ]) {
        const shares: number[] = [];
        for (let i = 0; i < 4; i++) {
          held = 0;
          const at = performance.now();
          await send();
          shares.push(held / (performance.now() - at));
        }
        assert.ok(Math.min(...shares) < 0.5, shares.join(", "));
      }
    } finally {
      pool.connect = connect;
    }
  });

  it("여러 PC에서 한꺼번에 틀려도 PC마다 5번이면 그 PC에서 잠긴다", async () => {
    const { boss, main, staffId } = await setup();
    const pc = await sharedPc(boss);
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? main : pc).post("/api/pin/login", { userId: staffId, pin: "999999" })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [...Array(8).fill(401), ...Array(4).fill(423)]);
    assert.deepEqual((await pool.query("SELECT failed, locked_at IS NOT NULL AS locked FROM pin_tries WHERE user_id = $1", [staffId])).rows, Array(2).fill({ failed: 5, locked: true }));
  });

  it("한 PC에서 5번 틀리면 그 PC에서만 잠긴다. 다른 PC에서 쓰던 것은 이어지고, 다른 PC에서는 새로 들어올 수도 있다", async () => {
    const { boss, main, mainDeviceId, staffId } = await setup();
    const pc = await sharedPc(boss);
    await login(main, staffId, "111111", "482913");
    for (let i = 1; i <= 5; i++) assert.equal((await pc.post("/api/pin/login", { userId: staffId, pin: "999999" })).status, i < 5 ? 401 : 423);
    assert.equal((await pc.post("/api/pin/login", { userId: staffId, pin: "482913" })).status, 423);
    const shown = async (b: Browser) => (await b.get("/api/pin/staff")).body.staff.find((s: { id: number }) => s.id === staffId).locked;
    assert.deepEqual([await shown(pc), await shown(main)], [true, false]);
    // 메인 PC에서 쓰던 화면은 그대로고, 잠갔다가 다시 들어와도 된다.
    assert.equal((await main.get("/api/customers")).status, 200);
    await main.post("/api/pin/lock");
    await login(main, staffId, "482913");
    // 다른 PC에서 맞혔다고 그 PC의 잠금이 풀리지는 않는다.
    assert.equal(await shown(pc), true);

    const one = async () => (await boss.get("/api/admin/users")).body.users.find((u: { id: number }) => u.id === staffId);
    const u = await one();
    assert.deepEqual([u.state, u.pinLocks.length], ["locked", 1]);
    const where = u.pinLocks[0].device;
    const open = async () => (await boss.get("/api/admin/notifications?open=1")).body.notifications.map((n: { detail: { pc: string; pcs: number } }) => [n.detail.pc, n.detail.pcs]);
    assert.deepEqual(await open(), [[where, 1]]);

    // 지금 PIN을 바꾸다 다 틀리면 이 PC의 세션만 끝난다. 두 번째 PC라 알림에 두 곳이라고 적힌다.
    for (let i = 1; i <= 5; i++) assert.equal((await main.post("/api/me/pin", { current: "999999", next: "573820" })).status, i < 5 ? 401 : 423);
    assert.equal((await main.get("/api/customers")).body.error, "PIN_REQUIRED");
    assert.equal((await one()).pinLocks.length, 2);
    assert.deepEqual((await open())[0][1], 2);
    assert.ok((await pool.query("SELECT 1 FROM pin_tries WHERE device_id = $1 AND locked_at IS NOT NULL", [mainDeviceId])).rowCount);

    // 풀면 모든 PC에서 풀리고 알림도 닫힌다.
    assert.equal((await boss.post(`/api/admin/users/${staffId}/pin/unlock`)).status, 200);
    assert.deepEqual([await shown(pc), await shown(main), (await one()).pinLocks, await open()], [false, false, [], []]);
    await login(pc, staffId, "482913");
  });

  it("PC를 삭제하면 그 PC의 잠금과 알림도 없어진다", async () => {
    const { boss, staffId } = await setup();
    const pc = await sharedPc(boss);
    for (let i = 0; i < 5; i++) await pc.post("/api/pin/login", { userId: staffId, pin: "999999" });
    const id = (await pool.query("SELECT device_id FROM pin_tries WHERE user_id = $1", [staffId])).rows[0].device_id;
    assert.equal((await boss.post(`/api/admin/devices/${id}/delete`)).status, 200);
    assert.equal((await boss.get("/api/admin/users")).body.users.find((u: { id: number }) => u.id === staffId).pin.locked, false);
    assert.equal((await boss.get("/api/admin/notifications?open=1")).body.notifications.length, 0);
  });

  it("PIN을 바꾸는 사이 그 PC를 중지하거나 삭제하면 바뀌지도, 틀린 것으로 세지도 않는다", async () => {
    const { boss, staffId } = await setup();
    const hashNow = async () => (await pool.query<{ pin_hash: string }>("SELECT pin_hash FROM users WHERE id = $1", [staffId])).rows[0]!.pin_hash;
    for (const [stop, current] of [["suspend", "111111"], ["delete", "111111"], ["delete", "999999"]] as const) {
      const pc = await sharedPc(boss);
      await login(pc, staffId, "111111");
      const deviceId = (await pc.get("/api/me")).body.device.id as number;
      const before = await hashNow();
      // 직원 줄을 잡아 두어, 바꾸는 요청이 확인을 마치고 기다리는 동안 PC를 멈춘다.
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SELECT 1 FROM users WHERE id = $1 FOR UPDATE", [staffId]);
        const sent = pc.post("/api/me/pin", { current, next: "573820" }).catch(() => null);
        for (let i = 0; i < 200; i++) {
          if ((await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount) break;
          await new Promise((r) => setTimeout(r, 10));
        }
        assert.equal((await boss.post(`/api/admin/devices/${deviceId}/${stop}`)).status, 200);
        await c.query("COMMIT");
        await sent;
      } finally {
        c.release();
      }
      // 연결은 끊겼어도 하던 일은 이어진다. 그 PC의 차례가 끝나기를 기다린다.
      await hub.pinCheck(deviceId, async () => undefined);
      assert.equal(await hashNow(), before, stop);
      assert.equal((await pool.query("SELECT 1 FROM pin_tries WHERE user_id = $1", [staffId])).rowCount, 0, stop);
      if (stop === "suspend") assert.equal((await boss.post(`/api/admin/devices/${deviceId}/delete`)).status, 200);
    }
  });

  it("확인하는 사이 임시 PIN이 새로 나오면 옛 PIN으로는 들어가지 못한다", async () => {
    const { boss, main, staffId } = await setup();
    for (let i = 0; i < 6; i++) {
      const [old, next] = i % 2 ? ["333333", "111111"] : ["111111", "333333"];
      const [r] = await Promise.all([main.post("/api/pin/login", { userId: staffId, pin: old }), boss.post(`/api/admin/users/${staffId}/pin`, { pin: next })]);
      assert.ok(r.status === 200 || r.status === 401, String(r.status));
      assert.equal((await pool.query("SELECT count(*) AS n FROM pin_sessions WHERE user_id = $1 AND ended_at IS NULL", [staffId])).rows[0].n, 0);
    }
  });

  it("PIN 없는 직원, 사용 중지한 직원, 없는 번호는 고를 수 없다", async () => {
    const { main, staffId } = await setup();
    await pool.query("UPDATE users SET status = 'disabled' WHERE id = $1", [staffId]);
    const nopin = (await pool.query<{ id: number }>("SELECT id FROM users WHERE tailscale_login = 'nopin@example.com'")).rows[0]!.id;
    for (const id of [staffId, nopin, 9999]) {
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
    const { rows } = await pool.query("SELECT end_reason FROM pin_sessions WHERE user_id <> 1 ORDER BY id");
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

  it("알림이 밀려 있어도, 화면이 잠기기 바로 전에 손대면 이어진다", async () => {
    const { main, managerId } = await setup();
    await login(main, managerId, "222222", "482913");
    clock += 60_000;
    assert.equal((await main.post("/api/pin/activity")).status, 200);
    // 앞 활동에서 10초가 안 돼 시각을 고치지 않는 알림. 다음 알림은 30초 뒤라 그 바로 전의 입력까지 40초를 서버가 모른다.
    clock += 9_900;
    assert.equal((await main.post("/api/pin/activity")).status, 200);
    clock += 29_900;
    // 화면은 그 입력부터 5분을 세고, 예고의 마지막 순간에 손댔다. 알림이 오는 데 2초 걸렸다.
    clock += 5 * MIN - 100 + 2_000;
    assert.equal((await main.post("/api/pin/activity")).status, 200);
    clock += 4 * MIN;
    assert.equal((await main.get("/api/me")).body.state, "ok");
  });

  it("담당자로 고르면 관리 기능은 열리지 않는다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await main.get("/api/admin/users")).body.error, "MANAGER_ONLY");
  });

  it("잠금 버튼을 누르면 세션이 끝나고 다시 고르는 화면으로", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    const token = main.cookies.get(PIN);
    const lock = await main.post("/api/pin/lock");
    assert.equal(lock.status, 200);
    // 쿠키는 지우지 않는다(늦게 온 응답이 다음 직원의 쿠키를 지우지 않게). 끝난 세션의 쿠키로는 들어올 수 없다.
    assert.equal(lock.headers["set-cookie"], undefined);
    assert.equal(main.cookies.get(PIN), token);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
    assert.ok((await pool.query("SELECT 1 FROM audit_logs WHERE type = 'pin_lock'")).rowCount);
  });

  it("앞 직원의 잠금 요청이 다음 직원이 들어간 뒤에 도착해도 새 세션은 그대로다", async () => {
    const { main, staffId, managerId } = await setup();
    await login(main, staffId, "111111", "482913");
    const first = main.cookies.get(PIN)!;
    await login(main, managerId, "222222");
    const second = main.cookies.get(PIN)!;
    // 다른 탭에서 앞 쿠키를 들고 보낸 잠금 요청이 늦게 처리된 경우
    main.cookies.set(PIN, first);
    const late = await main.post("/api/pin/lock");
    assert.equal(late.status, 200);
    // 브라우저의 지금 쿠키(다음 직원의 것)를 지우라는 응답을 보내지 않는다
    assert.equal(late.headers["set-cookie"], undefined);
    main.cookies.set(PIN, second);
    const me = await main.get("/api/me");
    assert.equal(me.body.state, "ok");
    assert.equal(me.body.user.id, managerId);
  });

  it("잠그려던 세션이 아니면 끝내지 않는다. 앞 직원의 요청이 다음 직원의 쿠키로 나가도 새 세션은 그대로다", async () => {
    const { main, staffId, managerId } = await setup();
    await login(main, staffId, "111111", "482913");
    const first = (await main.get("/api/me")).body.pin.id;
    await login(main, managerId, "222222");
    const second = (await main.get("/api/me")).body.pin.id;
    assert.equal((await main.post("/api/pin/lock", { sessionId: first })).status, 200);
    assert.equal((await main.get("/api/me")).body.pin?.id, second);
    assert.equal((await main.post("/api/pin/lock", { sessionId: "x" })).status, 400);
    assert.equal((await main.post("/api/pin/lock", { sessionId: second })).status, 200);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
  });

  it("PIN 세션은 연 PC에서만 통한다: 메인 PC와 다른 PC 사이로 쿠키를 옮겨도 못 쓴다", async () => {
    const { boss, main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    const pc = await sharedPc(boss);
    // 이름까지 바꿔 끼워도 그 PC에서 연 세션이 아니다.
    for (const name of Object.values(cookieNames.pin)) pc.cookies.set(name, main.cookies.get(PIN)!);
    assert.equal((await pc.get("/api/me")).body.state, "pin_required");
    assert.equal((await pc.get("/api/customers")).body.error, "PIN_REQUIRED");
    assert.equal((await main.get("/api/me")).body.state, "ok");
    pc.cookies.delete(PIN);
    pc.cookies.delete(cookieNames.pin.public);
    await login(pc, staffId, "482913");
    const other = new Browser(app);
    for (const name of Object.values(cookieNames.pin)) other.cookies.set(name, pc.cookies.get(cookieNames.pin.public)!);
    for (const [k, v] of pc.cookies) if (!other.cookies.has(k)) other.cookies.set(k, v);
    assert.equal((await other.get("/api/me")).body.state, "pin_required");
  });

  it("쿠키는 자바스크립트로 읽을 수 없고 다른 사이트 요청에 붙지 않는다. 바깥 포트는 __Host-와 Secure까지", async () => {
    const { boss, main, staffId } = await setup();
    const pc = await sharedPc(boss);
    const local = (await main.post("/api/pin/login", { userId: staffId, pin: "111111" })).headers["set-cookie"] as unknown as string[];
    const outer = (await pc.post("/api/pin/login", { userId: staffId, pin: "111111" })).headers["set-cookie"] as unknown as string[];
    assert.match(local[0]!, /^pos_pin_local=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
    assert.match(outer[0]!, /^__Host-pos_pin=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
  });

  it("다른 직원으로 바꿔 고르면 앞 세션은 끝난다", async () => {
    const { main, staffId, managerId } = await setup();
    await login(main, staffId, "111111", "482913");
    await login(main, managerId, "222222");
    const { rows } = await pool.query("SELECT user_id, end_reason FROM pin_sessions WHERE user_id <> 1 ORDER BY id");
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

  it("사용을 멈추는 즉시 세션이 끝나, 메인 PC에서 요청이 오기 전에 다시 사용하게 해도 예전 세션은 살아나지 않는다", async () => {
    const { boss, main, staffId } = await setup();
    await login(main, staffId, "111111", "482913");
    assert.equal((await boss.patch(`/api/admin/users/${staffId}`, { status: "disabled" })).status, 200);
    const { rows } = await pool.query("SELECT end_reason FROM pin_sessions WHERE user_id = $1", [staffId]);
    assert.deepEqual(rows.map((r) => r.end_reason), ["user_changed"]);
    assert.equal((await boss.patch(`/api/admin/users/${staffId}`, { status: "active" })).status, 200);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
  });

  it("내 PIN을 바꿀 때 지금 PIN을 틀리면 고를 때와 같은 횟수로 센다. 5번째면 잠기고 세션도 끝난다", async () => {
    const { main, staffId } = await setup();
    await login(main, staffId, "111111");
    const wrong = await main.post("/api/me/pin", { current: "000001", next: "482913" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.details.remaining, 4);
    for (let i = 0; i < 3; i++) await main.post("/api/me/pin", { current: "000001", next: "482913" });
    assert.equal((await main.post("/api/me/pin", { current: "000001", next: "482913" })).status, 423);
    assert.equal((await main.get("/api/me")).body.state, "pin_required");
  });

  it("임시 PIN은 숫자 6자리만, 담당자는 줄 수 없다", async () => {
    const { boss, main, staffId, managerId } = await setup();
    assert.equal((await boss.post(`/api/admin/users/${staffId}/pin`, { pin: "12345" })).body.error, "BAD_PIN");
    await login(main, staffId, "111111", "482913");
    assert.equal((await main.post(`/api/admin/users/${managerId}/pin`, { pin: "000000" })).body.error, "MANAGER_ONLY");
  });
});

describe("직원 추가", () => {
  it("책임자가 이름과 임시 PIN으로 만들면 그 이름으로 일한다", async () => {
    const { boss, main } = await setup();
    // DB에 넣을 수 없는 글자는 500이 아니라 400으로 돌려보낸다.
    assert.equal((await boss.post("/api/admin/users", { name: "박\u0000전용", role: "staff", pin: "333333" })).status, 400);
    const r = await boss.post("/api/admin/users", { name: "  박  전용 ", role: "staff", pin: "333333" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const u = r.body.user;
    assert.equal(u.displayName, "박 전용");
    // 안에서만 쓰는 이름(main-pc:<id>)은 내보내지 않는다.
    assert.ok(!JSON.stringify(u).includes("main-pc:"));
    assert.equal(u.status, "active");
    assert.deepEqual(u.pin, { set: true, mustChange: true, locked: false });

    const listed = (await boss.get("/api/admin/users")).body.users.find((x: { id: number }) => x.id === u.id);
    assert.equal(listed.displayName, "박 전용");
    assert.equal(listed.approvedByName, "책임자");
    const staff = (await main.get("/api/pin/staff")).body.staff as { id: number; name: string }[];
    assert.ok(staff.some((s) => s.id === u.id && s.name === "박 전용"));

    await login(main, u.id, "333333", "482913");
    const me = (await main.get("/api/me")).body;
    assert.equal(me.user.id, u.id);
    assert.ok(!JSON.stringify(me).includes("main-pc:"));
    assert.equal((await main.get("/api/customers")).status, 200);

    // 감사 기록은 안에서 쓰는 이름(main-pc:<id>)으로 남고, 화면에는 직원 이름이 붙는다.
    const logs = (await boss.get("/api/admin/audit-logs")).body.logs as { type: string; actor: string; actorName: string | null; via: string | null; target: { name: string | null } | null }[];
    const created = logs.find((l) => l.type === "user_created_main_pc")!;
    assert.equal(created.actor, "boss@example.com");
    assert.equal(created.target!.name, "박 전용");
    const changed = logs.find((l) => l.type === "pin_changed")!;
    assert.equal(changed.actor, `main-pc:${u.id}`);
    assert.equal(changed.actorName, "박 전용");
    assert.equal(changed.via, "메인 PC");
  });

  it("책임자로 만들면 관리 기능이 열린다", async () => {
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
    const { rows } = await pool.query("SELECT 1 FROM users WHERE display_name LIKE '박%'");
    assert.equal(rows.length, 0);
  });
});
