import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet } from "./helpers/fake.js";

// 모든 계정·기기는 가짜(example.com, 100.64.0.0/10)다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

beforeEach(async () => {
  await pool.query(
    "TRUNCATE notifications, audit_logs, devices, login_events, users RESTART IDENTITY CASCADE",
  );
  net = new FakeTailnet();
  app = createApp({ pool, whois: net, identityMode: "serve", maxDevicesPerUser: 3, logError: () => undefined });
});

/** Serve를 거쳐 온 것처럼 요청한다. */
function as(ip: string, login: string) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("X-Forwarded-For", ip).set("Tailscale-User-Login", login);
  return {
    get: (p: string) => wrap(agent.get(p)),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body: object) => wrap(agent.patch(p)).send(body),
  };
}

async function makeManager(login = "manager@example.com") {
  await pool.query(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Manager', 'manager', 'active', now())",
    [login],
  );
  const ip = net.addDevice(login);
  const me = await as(ip, login).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { ip, login, id: me.body.user.id as number };
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0]!.n;
}

describe("신원 확인", () => {
  it("health는 신원 없이 열린다", async () => {
    const r = await request(app).get("/api/health");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
  });

  it("로그인 헤더가 없으면 401", async () => {
    const ip = net.addDevice("a@example.com");
    const r = await request(app).get("/api/me").set("X-Forwarded-For", ip);
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "NO_IDENTITY");
  });

  it("접속 IP가 없으면 401 NO_CLIENT_IP", async () => {
    const r = await request(app).get("/api/me").set("Tailscale-User-Login", "a@example.com");
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "NO_CLIENT_IP");
  });

  it("tailnet에 없는 기기는 403", async () => {
    const r = await as("100.64.9.9", "a@example.com").get("/api/me");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "UNKNOWN_DEVICE");
  });

  it("헤더 계정과 기기 주인이 다르면 403", async () => {
    const ip = net.addDevice("owner@example.com");
    const r = await as(ip, "someone-else@example.com").get("/api/me");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "IDENTITY_MISMATCH");
  });

  it("X-Forwarded-For 앞쪽에 넣은 다른 주소는 무시한다", async () => {
    const victim = net.addDevice("victim@example.com");
    const mine = net.addDevice("me@example.com");
    const r = await request(app)
      .get("/api/me")
      .set("X-Forwarded-For", `${victim}, ${mine}`)
      .set("Tailscale-User-Login", "me@example.com");
    assert.equal(r.status, 200);
    assert.equal(r.body.user.login, "me@example.com");
  });

  it("태그 달린 기기는 403", async () => {
    const ip = net.addDevice("a@example.com", { tags: ["tag:kiosk"] });
    const r = await as(ip, "a@example.com").get("/api/me");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "TAGGED_DEVICE");
  });

  it("serve 방식에서 127.0.0.1이 아닌 곳에서 온 요청은 403", async () => {
    const ip = net.addDevice("a@example.com");
    const direct = createApp({
      pool,
      whois: net,
      identityMode: "serve",
      maxDevicesPerUser: 3,
      remoteAddressOf: () => ip,
    });
    const r = await request(direct).get("/api/me").set("X-Forwarded-For", ip).set("Tailscale-User-Login", "a@example.com");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "NOT_VIA_SERVE");
  });

  it("direct 방식은 헤더 없이 소켓 주소와 whois로 확인한다", async () => {
    const ip = net.addDevice("a@example.com");
    const direct = createApp({ pool, whois: net, identityMode: "direct", maxDevicesPerUser: 3, remoteAddressOf: () => ip });
    const r = await request(direct).get("/api/me");
    assert.equal(r.status, 200);
    assert.equal(r.body.user.login, "a@example.com");
    assert.equal(r.body.state, "pending_user");
  });

  it("direct 방식은 같은 PC 안(127.0.0.1)에서 온 요청에 신원 헤더가 있어도 믿지 않는다(상태 확인만 열림)", async () => {
    const ip = net.addDevice("boss@example.com");
    const direct = createApp({ pool, whois: net, identityMode: "direct", maxDevicesPerUser: 3, remoteAddressOf: () => "127.0.0.1" });
    const r = await request(direct).get("/api/me").set("X-Forwarded-For", ip).set("Tailscale-User-Login", "boss@example.com");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "NOT_TAILNET");
    assert.equal((await request(direct).get("/api/health")).status, 200);
  });

  it("direct 방식은 다른 사람 헤더를 붙여도 소켓 주소의 계정으로 잡힌다", async () => {
    const shared = net.addDevice("office@example.com");
    net.addDevice("boss@example.com");
    const direct = createApp({ pool, whois: net, identityMode: "direct", maxDevicesPerUser: 3, remoteAddressOf: () => shared });
    const r = await request(direct).get("/api/me").set("Tailscale-User-Login", "boss@example.com");
    assert.equal(r.status, 200);
    assert.equal(r.body.user.login, "office@example.com");
  });
});

describe("첫 접속과 승인", () => {
  it("처음 보는 계정은 승인 대기, 관리직 알림이 생긴다", async () => {
    const ip = net.addDevice("new@example.com");
    const me = await as(ip, "new@example.com").get("/api/me");
    assert.equal(me.status, 200);
    assert.equal(me.body.state, "pending_user");
    assert.equal(me.body.user.status, "pending");
    assert.equal(me.body.device, null);

    const blocked = await as(ip, "new@example.com").get("/api/me/devices");
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, "PENDING_USER");

    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_user' AND resolved_at IS NULL"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM devices WHERE status = 'pending'"), 1);

    // 다시 접속해도 알림이 늘지 않는다
    await as(ip, "new@example.com").get("/api/me");
    assert.equal(await count("SELECT count(*) AS n FROM notifications"), 1);
  });

  it("동시에 처음 접속해도 계정은 하나만 생긴다", async () => {
    const ip = net.addDevice("race@example.com");
    const rs = await Promise.all(Array.from({ length: 8 }, () => as(ip, "race@example.com").get("/api/me")));
    for (const r of rs) assert.equal(r.status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM users WHERE tailscale_login = 'race@example.com'"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM notifications"), 1);
  });

  it("관리직이 승인하면 역할이 정해지고 대기 기기가 등록된다", async () => {
    const mgr = await makeManager();
    const ip = net.addDevice("staff@example.com");
    const first = await as(ip, "staff@example.com").get("/api/me");

    const list = await as(mgr.ip, mgr.login).get("/api/admin/users");
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.users.filter((u: { status: string }) => u.status === "pending").map((u: { login: string }) => u.login),
      ["staff@example.com"],
    );

    const ok = await as(mgr.ip, mgr.login).post(`/api/admin/users/${first.body.user.id}/approve`, { role: "staff" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.status, "active");
    assert.equal(ok.body.user.role, "staff");

    const me = await as(ip, "staff@example.com").get("/api/me");
    assert.equal(me.body.state, "ok");
    assert.equal(me.body.device.status, "active");

    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE resolved_at IS NULL"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'user_approved'"), 1);

    const again = await as(mgr.ip, mgr.login).post(`/api/admin/users/${first.body.user.id}/approve`, { role: "staff" });
    assert.equal(again.status, 409);
  });

  it("승인 요청 값이 틀리면 400", async () => {
    const mgr = await makeManager();
    const r = await as(mgr.ip, mgr.login).post("/api/admin/users/1/approve", { role: "admin" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "BAD_REQUEST");
  });

  it("사무직은 관리직 API를 못 쓴다", async () => {
    const mgr = await makeManager();
    const ip = net.addDevice("staff@example.com");
    const first = await as(ip, "staff@example.com").get("/api/me");
    await as(mgr.ip, mgr.login).post(`/api/admin/users/${first.body.user.id}/approve`, { role: "staff" });
    const r = await as(ip, "staff@example.com").get("/api/admin/users");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "MANAGER_ONLY");
  });
});

describe("기기 3대 제한", () => {
  async function approvedStaff(login = "staff@example.com") {
    const mgr = await makeManager();
    const ip = net.addDevice(login);
    const first = await as(ip, login).get("/api/me");
    await as(mgr.ip, mgr.login).post(`/api/admin/users/${first.body.user.id}/approve`, { role: "staff" });
    return { mgr, ip, login, id: first.body.user.id as number };
  }

  it("승인 뒤 3대까지 자동 등록, 4번째는 차단", async () => {
    const s = await approvedStaff();
    const ip2 = net.addDevice(s.login);
    const ip3 = net.addDevice(s.login);
    const ip4 = net.addDevice(s.login);
    assert.equal((await as(ip2, s.login).get("/api/me")).body.state, "ok");
    assert.equal((await as(ip3, s.login).get("/api/me")).body.state, "ok");
    const fourth = await as(ip4, s.login).get("/api/me");
    assert.equal(fourth.body.state, "device_limit");
    assert.equal(fourth.body.activeDevices, 3);
    const blocked = await as(ip4, s.login).get("/api/me/devices");
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, "DEVICE_LIMIT");
  });

  it("새 기기 여러 대가 동시에 들어와도 3대만 등록된다", async () => {
    const s = await approvedStaff();
    const ips = Array.from({ length: 5 }, () => net.addDevice(s.login));
    await Promise.all(ips.map((ip) => as(ip, s.login).get("/api/me")));
    assert.equal(await count("SELECT count(*) AS n FROM devices WHERE user_id = $1 AND status = 'active'", [s.id]), 3);
  });

  it("본인 기기 해제: 관리직 알림이 가고 빈자리에 새 기기가 들어온다", async () => {
    const s = await approvedStaff();
    const ip2 = net.addDevice(s.login);
    const ip3 = net.addDevice(s.login);
    const ip4 = net.addDevice(s.login);
    await as(ip2, s.login).get("/api/me");
    const third = await as(ip3, s.login).get("/api/me");

    const mine = await as(s.ip, s.login).get("/api/me/devices");
    assert.equal(mine.body.devices.length, 3);
    assert.equal(mine.body.devices.filter((d: { current: boolean }) => d.current).length, 1);

    const self = await as(s.ip, s.login).post(`/api/me/devices/${third.body.device.id}/revoke`);
    assert.equal(self.status, 200);
    assert.equal(self.body.device.status, "revoked");

    const n = await as(s.mgr.ip, s.mgr.login).get("/api/admin/notifications?open=1");
    const kinds = n.body.notifications.map((x: { kind: string }) => x.kind);
    assert.deepEqual(kinds, ["device_self_revoked"]);
    assert.equal(n.body.notifications[0].detail.device_id, third.body.device.id);

    assert.equal((await as(ip4, s.login).get("/api/me")).body.state, "ok");
    // 해제한 기기 행은 지워지지 않고 남는다
    assert.equal(await count("SELECT count(*) AS n FROM devices WHERE id = $1 AND status = 'revoked'", [third.body.device.id]), 1);
  });

  it("지금 쓰는 기기와 남의 기기는 본인이 해제할 수 없다", async () => {
    const s = await approvedStaff();
    const me = await as(s.ip, s.login).get("/api/me");
    const cur = await as(s.ip, s.login).post(`/api/me/devices/${me.body.device.id}/revoke`);
    assert.equal(cur.status, 409);

    const mgrMe = await as(s.mgr.ip, s.mgr.login).get("/api/me");
    const other = await as(s.ip, s.login).post(`/api/me/devices/${mgrMe.body.device.id}/revoke`);
    assert.equal(other.status, 404);
    assert.equal(other.body.error, "DEVICE_NOT_FOUND");
  });

  it("관리직은 다른 사람 기기를 해제할 수 있다", async () => {
    const s = await approvedStaff();
    const me = await as(s.ip, s.login).get("/api/me");
    const r = await as(s.mgr.ip, s.mgr.login).post(`/api/admin/devices/${me.body.device.id}/revoke`);
    assert.equal(r.status, 200);
    assert.equal(r.body.device.blocked, true);
    // 관리직이 해제한 기기는 자리가 있어도 다시 등록되지 않는다(잃어버린 기기 막기)
    const blocked = await as(s.ip, s.login).get("/api/me");
    assert.equal(blocked.body.state, "device_blocked");
    const denied = await as(s.ip, s.login).get("/api/me/devices");
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, "DEVICE_BLOCKED");
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'device_revoked'"), 1);

    // 다시 허용하면 다음 접속에 새로 등록된다. 해제 기록은 남는다.
    const un = await as(s.mgr.ip, s.mgr.login).post(`/api/admin/devices/${me.body.device.id}/unblock`);
    assert.equal(un.status, 200);
    assert.equal(un.body.device.status, "revoked");
    const again = await as(s.ip, s.login).get("/api/me");
    assert.equal(again.body.state, "ok");
    assert.notEqual(again.body.device.id, me.body.device.id);
    assert.equal(await count("SELECT count(*) AS n FROM devices WHERE id = $1 AND status = 'revoked'", [me.body.device.id]), 1);
    const twice = await as(s.mgr.ip, s.mgr.login).post(`/api/admin/devices/${me.body.device.id}/unblock`);
    assert.equal(twice.status, 404);
  });

  it("본인이 해제한 기기는 막히지 않는다(자리가 있으면 다시 등록)", async () => {
    const s = await approvedStaff();
    const second = net.addDevice(s.login);
    const me2 = await as(second, s.login).get("/api/me");
    const r = await as(s.ip, s.login).post(`/api/me/devices/${me2.body.device.id}/revoke`);
    assert.equal(r.status, 200);
    assert.equal(r.body.device.blocked, false);
    const again = await as(second, s.login).get("/api/me");
    assert.equal(again.body.state, "ok");
  });
});

describe("계정 관리", () => {
  it("사용 중지된 계정은 차단, 다시 켜면 통과", async () => {
    const mgr = await makeManager();
    const ip = net.addDevice("staff@example.com");
    const first = await as(ip, "staff@example.com").get("/api/me");
    await as(mgr.ip, mgr.login).post(`/api/admin/users/${first.body.user.id}/approve`, { role: "staff" });

    const off = await as(mgr.ip, mgr.login).patch(`/api/admin/users/${first.body.user.id}`, { status: "disabled" });
    assert.equal(off.status, 200);
    assert.equal((await as(ip, "staff@example.com").get("/api/me")).body.state, "disabled");
    assert.equal((await as(ip, "staff@example.com").get("/api/me/devices")).status, 403);

    await as(mgr.ip, mgr.login).patch(`/api/admin/users/${first.body.user.id}`, { status: "active" });
    assert.equal((await as(ip, "staff@example.com").get("/api/me")).body.state, "ok");
  });

  it("마지막 관리직은 내리거나 중지할 수 없다", async () => {
    const mgr = await makeManager();
    const demote = await as(mgr.ip, mgr.login).patch(`/api/admin/users/${mgr.id}`, { role: "staff" });
    assert.equal(demote.status, 409);
    assert.equal(demote.body.error, "LAST_MANAGER");

    const mgr2 = await makeManager("manager2@example.com");
    const ok = await as(mgr.ip, mgr.login).patch(`/api/admin/users/${mgr2.id}`, { role: "staff" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, "staff");
  });

  it("알림은 확인 처리만 하고 지우지 않는다", async () => {
    const mgr = await makeManager();
    const ip = net.addDevice("new@example.com");
    await as(ip, "new@example.com").get("/api/me");
    const list = await as(mgr.ip, mgr.login).get("/api/admin/notifications?open=1");
    const id = list.body.notifications[0].id;
    const r = await as(mgr.ip, mgr.login).post(`/api/admin/notifications/${id}/resolve`);
    assert.equal(r.status, 200);
    assert.equal((await as(mgr.ip, mgr.login).get("/api/admin/notifications?open=1")).body.notifications.length, 0);
    assert.equal(await count("SELECT count(*) AS n FROM notifications"), 1);
  });

  it("없는 주소는 404", async () => {
    const mgr = await makeManager();
    const r = await as(mgr.ip, mgr.login).get("/api/nope");
    assert.equal(r.status, 404);
  });
});

describe("요청 막기", () => {
  it("다른 이름(Host)으로 들어온 요청은 421", async () => {
    const ip = net.addDevice("a@example.com");
    const r = await as(ip, "a@example.com").get("/api/me").set("Host", "attacker.example");
    assert.equal(r.status, 421);
    assert.equal(r.body.error, "BAD_HOST");
  });

  it("JSON이 아닌 POST(폼 전송)는 415", async () => {
    const mgr = await makeManager();
    const r = await request(app)
      .post("/api/admin/notifications/1/resolve")
      .set("X-Forwarded-For", mgr.ip)
      .set("Tailscale-User-Login", mgr.login)
      .type("form")
      .send("a=1");
    assert.equal(r.status, 415);
    assert.equal(r.body.error, "JSON_ONLY");
    const empty = await request(app)
      .post("/api/admin/notifications/1/resolve")
      .set("X-Forwarded-For", mgr.ip)
      .set("Tailscale-User-Login", mgr.login);
    assert.equal(empty.status, 415);
  });

  it("다른 사이트에서 보낸 요청은 403", async () => {
    const mgr = await makeManager();
    const r = await as(mgr.ip, mgr.login).get("/api/me").set("Sec-Fetch-Site", "cross-site");
    assert.equal(r.status, 403);
    assert.equal(r.body.error, "CROSS_SITE");
    const same = await as(mgr.ip, mgr.login).get("/api/me").set("Sec-Fetch-Site", "same-origin");
    assert.equal(same.status, 200);
  });

  it("너무 큰 본문은 413", async () => {
    const mgr = await makeManager();
    const r = await as(mgr.ip, mgr.login).post("/api/admin/users/1/approve", { role: "x".repeat(1_100_000) });
    assert.equal(r.status, 413);
    assert.equal(r.body.error, "BODY_TOO_LARGE");
  });

  it("로그인 이름 대소문자가 달라도 같은 계정", async () => {
    await pool.query(
      "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('mixed@example.com', 'M', 'manager', 'active', now())",
    );
    const ip = net.addDevice("Mixed@Example.com");
    const r = await as(ip, "MIXED@example.com").get("/api/me");
    assert.equal(r.status, 200);
    assert.equal(r.body.state, "ok");
    assert.equal(r.body.user.login, "mixed@example.com");
  });

  it("두 관리직이 동시에 서로를 내려도 한 명은 남고 서버 오류가 없다", async () => {
    const a = await makeManager("m1@example.com");
    const b = await makeManager("m2@example.com");
    for (let i = 0; i < 5; i++) {
      const [ra, rb] = await Promise.all([
        as(a.ip, a.login).patch(`/api/admin/users/${b.id}`, { role: "staff" }),
        as(b.ip, b.login).patch(`/api/admin/users/${a.id}`, { role: "staff" }),
      ]);
      const statuses = [ra.status, rb.status].sort();
      assert.ok(!statuses.includes(500), JSON.stringify([ra.body, rb.body]));
      assert.equal(await count("SELECT count(*) AS n FROM users WHERE role = 'manager' AND status = 'active'"), 1);
      // 되돌려 다시 시도
      await pool.query("UPDATE users SET role = 'manager' WHERE id IN ($1, $2)", [a.id, b.id]);
    }
  });
});
