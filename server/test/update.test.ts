import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import type { UpdateStatus } from "../src/ops/update.js";
import { syncUpdateNotice, UpdateBusyError, UpdateChecker, type UpdateControl, type UpdateMode } from "../src/update-check.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet } from "./helpers/fake.js";

// 관리직 화면 업데이트 안내. 계정은 모두 가짜(example.com, 100.64.0.0/10), 버전 확인·업데이트 작업도 가짜.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

class FakeControl implements UpdateControl {
  current = "0.1.0";
  mode: UpdateMode = "screen";
  latestVersion: string | Error = "0.2.0";
  status: UpdateStatus | null = null;
  launched: string[] = [];
  launchFails = false;
  /** 화면·터미널 공통 잠금을 누가 잡고 있음(터미널의 pos update 등). */
  locked = false;
  /** 확인하는 사이 다른 쪽이 잠금을 먼저 잡음. */
  lockedOnLaunch = false;
  checks = 0;
  constructor(private readonly clock: () => Date) {}
  latest = async () => {
    this.checks++;
    if (this.latestVersion instanceof Error) throw this.latestVersion;
    return this.latestVersion;
  };
  readStatus = () => this.status;
  busy = () => this.locked;
  launch = async (to: string) => {
    if (this.lockedOnLaunch) throw new UpdateBusyError();
    if (this.launchFails) throw new Error("Access is denied.(예시)");
    this.launched.push(to);
    this.status = { state: "queued", from: this.current, to, startedAt: this.clock().toISOString() };
  };
}

async function openNotices() {
  const { rows } = await pool.query<{ kind: string; detail: Record<string, string>; resolved_at: Date | null }>(
    "SELECT kind, detail, resolved_at FROM notifications WHERE kind LIKE 'update_%' ORDER BY id",
  );
  return rows;
}

describe("새 버전 알림", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE notifications RESTART IDENTITY");
  });

  it("새 버전이 있으면 한 번만 남기고, 더 새 버전이 나오면 열린 알림의 버전만 고친다", async () => {
    await syncUpdateNotice(pool, "0.1.0", "0.2.0");
    await syncUpdateNotice(pool, "0.1.0", "0.2.0");
    let rows = await openNotices();
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0]!.detail, { version: "0.2.0", current: "0.1.0" });
    await syncUpdateNotice(pool, "0.1.0", "0.3.0");
    rows = await openNotices();
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.detail.version, "0.3.0");
  });

  it("관리직이 닫은 버전은 다시 알리지 않고, 그보다 새 버전은 알린다", async () => {
    await syncUpdateNotice(pool, "0.1.0", "0.2.0");
    await pool.query("UPDATE notifications SET resolved_at = now()");
    await syncUpdateNotice(pool, "0.1.0", "0.2.0");
    assert.equal((await openNotices()).filter((r) => !r.resolved_at).length, 0);
    await syncUpdateNotice(pool, "0.1.0", "0.2.1");
    assert.equal((await openNotices()).filter((r) => !r.resolved_at).length, 1);
  });

  it("그 버전 이상이 깔리면 열린 알림을 닫는다(더 새 버전 알림은 둔다)", async () => {
    await syncUpdateNotice(pool, "0.1.0", "0.2.0");
    await syncUpdateNotice(pool, "0.2.0", "0.2.0");
    assert.ok((await openNotices())[0]!.resolved_at);
  });

  it("업데이트 실패 알림도 남길 수 있다(새 종류)", async () => {
    await pool.query("INSERT INTO notifications(kind, detail) VALUES ('update_failed', '{\"from\":\"0.1.0\",\"to\":\"0.2.0\"}')");
    await assert.rejects(pool.query("INSERT INTO notifications(kind, detail) VALUES ('update_whatever', '{}')"));
  });

  it("확인이 실패하면 이유만 남기고 알림은 그대로", async () => {
    const clock = new Date("2026-12-17T01:00:00Z");
    const c = new FakeControl(() => clock);
    c.latestVersion = new Error("새 버전을 확인하지 못했어요(예시)");
    const checker = new UpdateChecker(pool, c, () => clock);
    await checker.check();
    const v = checker.view(() => false);
    assert.equal(v.latest, null);
    assert.equal(v.newer, false);
    assert.match(v.checkError ?? "", /예시/);
    assert.equal(v.checkedAt, clock.toISOString());
    assert.deepEqual(await openNotices(), []);
  });

  it("같은 때 여러 번 불러도 한 번만 확인한다", async () => {
    const c = new FakeControl(() => new Date());
    const checker = new UpdateChecker(pool, c);
    await Promise.all([checker.check(), checker.check(), checker.check()]);
    assert.equal(c.checks, 1);
  });
});

describe("관리직 화면 업데이트 API", () => {
  let net: FakeTailnet;
  let app: ReturnType<typeof createApp>;
  let clock: Date;
  let control: FakeControl;
  let staff: { ip: string; login: string };
  let manager: { ip: string; login: string };

  function as(u: { ip: string; login: string }) {
    const agent = request(app);
    const wrap = (r: request.Test) => r.set("X-Forwarded-For", u.ip).set("Tailscale-User-Login", u.login);
    return { get: (p: string) => wrap(agent.get(p)), post: (p: string) => wrap(agent.post(p)).send({}) };
  }

  async function makeUser(login: string, role: "staff" | "manager") {
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now())", [login, "예시", role]);
    const ip = net.addDevice(login);
    assert.equal((await as({ ip, login }).get("/api/me")).body.state, "ok");
    return { ip, login };
  }

  beforeEach(async () => {
    await pool.query("TRUNCATE notifications, audit_logs, devices, login_events, users RESTART IDENTITY CASCADE");
    net = new FakeTailnet();
    clock = new Date("2026-12-17T01:00:00Z");
    control = new FakeControl(() => clock);
    app = createApp({
      pool,
      whois: net,
      identityMode: "serve",
      maxDevicesPerUser: 3,
      logError: (e) => {
        if (process.env.SHOW_ERRORS) console.error(e);
      },
      now: () => clock,
      updates: new UpdateChecker(pool, control, () => clock),
    });
    staff = await makeUser("staff@example.com", "staff");
    manager = await makeUser("manager@example.com", "manager");
  });

  it("관리직만 본다", async () => {
    assert.equal((await as(staff).get("/api/admin/update")).status, 403);
    assert.equal((await as(staff).post("/api/admin/update")).status, 403);
    const r = await as(manager).get("/api/admin/update");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { current: "0.1.0", latest: null, newer: false, checkedAt: null, checkError: null, mode: "screen", run: null, running: false });
  });

  it("지금 확인하면 새 버전과 알림", async () => {
    const r = await as(manager).post("/api/admin/update/check");
    assert.equal(r.status, 200);
    assert.equal(r.body.latest, "0.2.0");
    assert.equal(r.body.newer, true);
    assert.equal((await openNotices()).length, 1);
  });

  it("업데이트 시작: 그 자리에서 다시 확인하고 작업을 띄운 뒤 기록을 남긴다", async () => {
    const r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 202, JSON.stringify(r.body));
    assert.deepEqual(control.launched, ["0.2.0"]);
    assert.equal(r.body.running, true);
    assert.equal(r.body.run.state, "queued");
    const { rows } = await pool.query<{ actor: string; data: Record<string, unknown> }>("SELECT actor, data FROM audit_logs WHERE type = 'update_started'");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.actor, "manager@example.com");
    assert.equal(rows[0]!.data.from, "0.1.0");
    assert.equal(rows[0]!.data.to, "0.2.0");
    // 진행 중이면 다시 누를 수 없다.
    const again = await as(manager).post("/api/admin/update");
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "UPDATE_RUNNING");
  });

  it("오래 멈춘 진행 기록은 진행 중으로 보지 않는다", async () => {
    control.status = { state: "running", from: "0.1.0", to: "0.2.0", startedAt: "2026-12-16T01:00:00Z" };
    const r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 202, JSON.stringify(r.body));
  });

  it("Scoop 설치(터미널 방식)는 화면에서 띄우지 않는다", async () => {
    control.mode = "terminal";
    const r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "UPDATE_TERMINAL");
    assert.deepEqual(control.launched, []);
  });

  it("이미 최신이거나 확인이 실패하면 띄우지 않는다", async () => {
    control.latestVersion = "0.1.0";
    let r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "UPDATE_LATEST");
    control.latestVersion = new Error("확인 실패(예시)");
    r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 502);
    assert.equal(r.body.error, "UPDATE_CHECK_FAILED");
    assert.deepEqual(control.launched, []);
  });

  it("터미널의 pos update가 잠금을 잡고 있으면 확인·띄우기·기록 없이 거절하고, 화면에는 진행 중으로 보인다", async () => {
    control.locked = true;
    const r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "UPDATE_RUNNING");
    assert.equal(control.checks, 0);
    assert.deepEqual(control.launched, []);
    assert.equal(control.status, null);
    const { rows } = await pool.query("SELECT 1 FROM audit_logs WHERE type = 'update_started'");
    assert.equal(rows.length, 0);
    const v = await as(manager).get("/api/admin/update");
    assert.equal(v.body.running, true);
  });

  it("확인하는 사이 다른 쪽이 먼저 잠금을 잡으면 쓰지 않고 거절한다", async () => {
    control.lockedOnLaunch = true;
    const r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "UPDATE_RUNNING");
    assert.equal(control.status, null);
    const { rows } = await pool.query("SELECT 1 FROM audit_logs WHERE type = 'update_started'");
    assert.equal(rows.length, 0);
  });

  it("작업을 띄우지 못하면 터미널 방법을 알려 주고 기록을 남기지 않는다", async () => {
    control.launchFails = true;
    const r = await as(manager).post("/api/admin/update");
    assert.equal(r.status, 500);
    assert.equal(r.body.error, "UPDATE_LAUNCH_FAILED");
    assert.match(r.body.message, /pos update/);
    const { rows } = await pool.query("SELECT 1 FROM audit_logs WHERE type = 'update_started'");
    assert.equal(rows.length, 0);
  });
});
