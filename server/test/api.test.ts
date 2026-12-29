import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 메인 PC의 로컬 포트와 계정 관리. 모든 계정은 가짜(example.com)다. 다른 PC의 등록과 바깥 포트는 access.test.ts.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

beforeEach(async () => {
  await pool.query("TRUNCATE notifications, audit_logs, devices, login_events, users RESTART IDENTITY CASCADE");
  app = createApp({ pool, origin: "local", logError: () => undefined });
});

/** 메인 PC에서 이 세션 쿠키로 요청한다. */
function as(cookie: string) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("Cookie", cookie);
  return {
    get: (p: string) => wrap(agent.get(p)),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body: object) => wrap(agent.patch(p)).send(body),
  };
}

async function makeUser(login: string, role: "staff" | "manager") {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Test', $2, 'active', now()) RETURNING id",
    [login, role],
  );
  return { cookie: await signIn(pool, login), login, id: rows[0]!.id };
}
const makeManager = (login = "manager@example.com") => makeUser(login, "manager");

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0]!.n;
}

describe("메인 PC의 로컬 포트", () => {
  it("상태 확인은 누구나", async () => {
    const r = await request(app).get("/api/health");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { ok: true });
  });

  it("등록 없이 메인 PC로 본다. 직원은 PIN으로 고른다", async () => {
    const r = await request(app).get("/api/me");
    assert.equal(r.status, 200);
    assert.equal(r.body.state, "pin_required");
    assert.equal(r.body.device.kind, "main");
    const again = await request(app).get("/api/me").set("Host", "localhost:3000");
    assert.equal(again.body.device.id, r.body.device.id);
    assert.equal(await count("SELECT count(*) AS n FROM devices"), 1);
  });

  it("중계를 거친 요청은 받지 않는다(로컬 포트를 실수로 밖에 이어도 메인 PC로 쓰이지 않게)", async () => {
    const m = await makeManager();
    for (const [k, v] of [
      ["X-Forwarded-For", "192.0.2.9"],
      ["X-Forwarded-Host", "main-pc.example.ts.net"],
      ["Tailscale-User-Login", "manager@example.com"],
      ["Forwarded", "for=192.0.2.9"],
    ] as const) {
      const r = await as(m.cookie).get("/api/me").set(k, v);
      assert.equal(r.status, 403, k);
      assert.equal(r.body.error, "NOT_LOCAL");
    }
  });

  it("다른 이름(Host)으로 들어온 요청은 421. tailnet 이름도 로컬 포트에서는 받지 않는다", async () => {
    for (const host of ["attacker.example", "main-pc.example.ts.net", "main-pc", "100.64.0.1:3000", "localhost.attacker.example"]) {
      const r = await request(app).get("/api/me").set("Host", host);
      assert.equal(r.status, 421, host);
      assert.equal(r.body.error, "BAD_HOST");
    }
  });

  it("바깥 포트의 등록 주소는 로컬 포트에 없다", async () => {
    for (const p of ["/api/device/challenge", "/api/device/session", "/api/register"]) {
      assert.equal((await request(app).post(p).send({})).status, 404, p);
    }
  });

  it("없앤 주소는 404: 승인, 공용 계정, 계정의 기기", async () => {
    const m = await makeManager();
    for (const p of [`/api/admin/users/${m.id}/approve`, `/api/admin/users/${m.id}/shared`, "/api/admin/devices/1/revoke", "/api/me/devices/1/revoke"]) {
      assert.equal((await as(m.cookie).post(p)).status, 404, p);
    }
    for (const p of ["/api/nope", "/api/me/devices", `/api/admin/users/${m.id}/devices`]) assert.equal((await as(m.cookie).get(p)).status, 404, p);
  });
});

describe("계정 관리", () => {
  it("담당자는 책임자 API를 못 쓴다", async () => {
    const staff = await makeUser("staff@example.com", "staff");
    for (const p of ["/api/admin/users", "/api/admin/devices", "/api/admin/device-invites"]) {
      const r = await as(staff.cookie).get(p);
      assert.equal(r.status, 403, p);
      assert.equal(r.body.error, "MANAGER_ONLY");
    }
    assert.equal((await as(staff.cookie).post("/api/admin/device-invites", { kind: "shared", name: "x" })).status, 403);
  });

  it("사용 중지하면 세션이 끝나고, 다시 켜도 PIN부터", async () => {
    const mgr = await makeManager();
    const staff = await makeUser("staff@example.com", "staff");
    assert.equal((await as(staff.cookie).get("/api/me")).body.state, "ok");
    const off = await as(mgr.cookie).patch(`/api/admin/users/${staff.id}`, { status: "disabled" });
    assert.equal(off.status, 200);
    assert.equal((await as(staff.cookie).get("/api/me")).body.state, "pin_required");
    await as(mgr.cookie).patch(`/api/admin/users/${staff.id}`, { status: "active" });
    assert.equal((await as(staff.cookie).get("/api/me")).body.state, "pin_required");
  });

  it("마지막 책임자는 내리거나 중지할 수 없다", async () => {
    const mgr = await makeManager();
    const demote = await as(mgr.cookie).patch(`/api/admin/users/${mgr.id}`, { role: "staff" });
    assert.equal(demote.status, 409);
    assert.equal(demote.body.error, "LAST_MANAGER");

    const mgr2 = await makeManager("manager2@example.com");
    const ok = await as(mgr.cookie).patch(`/api/admin/users/${mgr2.id}`, { role: "staff" });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.role, "staff");
  });

  it("들어올 수 있는 책임자가 한 명은 남아야 한다. PIN이 없거나 잠긴 책임자만 남기고 빠질 수 없다", async () => {
    const mgr = await makeManager();
    const other = await makeManager("manager2@example.com");
    const leave = (body: object) => as(mgr.cookie).patch(`/api/admin/users/${mgr.id}`, body);
    for (const stuck of ["PIN 없음", "쓸 수 있는 PC마다 잠김"]) {
      await pool.query("UPDATE users SET pin_hash = $2 WHERE id = $1", [other.id, stuck === "PIN 없음" ? null : "fake"]);
      if (stuck !== "PIN 없음") await pool.query("INSERT INTO pin_tries(user_id, device_id, failed, locked_at) SELECT $1, id, 5, now() FROM devices", [other.id]);
      for (const body of [{ role: "staff" }, { status: "disabled" }]) {
        const r = await leave(body);
        assert.deepEqual([r.status, r.body.error, r.body.message], [409, "LAST_MANAGER", "다른 책임자는 PIN이 없거나 잠겨서 들어올 수 없어요. PIN을 먼저 주거나 풀어 주세요."], stuck);
      }
      // 들어올 수 없는 책임자를 내리는 것은 된다.
      assert.equal((await as(mgr.cookie).patch(`/api/admin/users/${other.id}`, { role: "staff" })).status, 200);
      assert.equal((await as(mgr.cookie).patch(`/api/admin/users/${other.id}`, { role: "manager" })).status, 200);
    }
    // 한 PC에서 잠겼어도 다른 PC에서 들어올 수 있으면 남은 책임자로 센다.
    await pool.query("INSERT INTO devices(kind, name, public_key, key_id) VALUES ('shared', '창구 2번 PC', 'k', 'k2')");
    assert.equal((await leave({ role: "staff" })).status, 200);
  });

  it("알림은 확인 처리만 하고 지우지 않는다", async () => {
    const mgr = await makeManager();
    await pool.query("INSERT INTO notifications(kind) VALUES ('idle_device')");
    const list = await as(mgr.cookie).get("/api/admin/notifications?open=1");
    const id = list.body.notifications[0].id;
    const r = await as(mgr.cookie).post(`/api/admin/notifications/${id}/resolve`);
    assert.equal(r.status, 200);
    assert.equal((await as(mgr.cookie).get("/api/admin/notifications?open=1")).body.notifications.length, 0);
    assert.equal(await count("SELECT count(*) AS n FROM notifications"), 1);
  });

  it("두 책임자가 동시에 서로를 내려도 한 명은 남고 서버 오류가 없다", async () => {
    const a = await makeManager("m1@example.com");
    const b = await makeManager("m2@example.com");
    for (let i = 0; i < 5; i++) {
      // 먼저 내려간 책임자가 하던 요청은 답을 받거나(403·409) 연결째 끊긴다(null).
      const rs = await Promise.all([
        as(a.cookie).patch(`/api/admin/users/${b.id}`, { role: "staff" }).then((r) => r.status, () => null),
        as(b.cookie).patch(`/api/admin/users/${a.id}`, { role: "staff" }).then((r) => r.status, () => null),
      ]);
      assert.equal(rs.filter((s) => s === 200).length, 1, String(rs));
      assert.ok(!rs.includes(500), String(rs));
      assert.equal(await count("SELECT count(*) AS n FROM users WHERE role = 'manager' AND status = 'active'"), 1);
      // 되돌려 다시 시도
      await pool.query("UPDATE users SET role = 'manager' WHERE id IN ($1, $2)", [a.id, b.id]);
    }
  });
});

describe("요청 막기", () => {
  it("JSON이 아닌 POST(폼 전송)는 415", async () => {
    const mgr = await makeManager();
    const r = await request(app).post("/api/admin/notifications/1/resolve").set("Cookie", mgr.cookie).type("form").send("a=1");
    assert.equal(r.status, 415);
    assert.equal(r.body.error, "JSON_ONLY");
    assert.equal((await request(app).post("/api/admin/notifications/1/resolve").set("Cookie", mgr.cookie)).status, 415);
  });

  it("다른 사이트에서 보낸 요청은 403. localhost의 다른 포트도 다른 사이트로 본다", async () => {
    const mgr = await makeManager();
    const get = () => as(mgr.cookie).get("/api/me").set("Host", "localhost:3000");
    for (const [k, v] of [
      ["Sec-Fetch-Site", "cross-site"],
      ["Sec-Fetch-Site", "same-site"],
      ["Origin", "https://attacker.example"],
      ["Origin", "http://localhost:9999"],
      ["Origin", "null"],
    ] as const) {
      const r = await get().set(k, v);
      assert.equal(r.status, 403, `${k}: ${v}`);
      assert.equal(r.body.error, "CROSS_SITE");
    }
    assert.equal((await get().set("Sec-Fetch-Site", "same-origin").set("Origin", "http://localhost:3000")).status, 200);
  });

  it("너무 큰 본문은 413", async () => {
    const mgr = await makeManager();
    const r = await as(mgr.cookie).post("/api/admin/users", { name: "x".repeat(1_100_000) });
    assert.equal(r.status, 413);
    assert.equal(r.body.error, "BODY_TOO_LARGE");
  });
});
