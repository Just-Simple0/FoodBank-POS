import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { createDecryptor, DumpFailedError, DumpUnavailableError, type DumpRun, type DumpSource } from "../src/backup.js";
import type { Pool } from "../src/db.js";
import { runRetentionChecks } from "../src/retention.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet } from "./helpers/fake.js";

// 계정·고객은 모두 가짜다(지어낸 이름, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;
let clock: Date;
let dump: DumpSource | undefined;
let staff: { ip: string; login: string };
let manager: { ip: string; login: string };

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

function makeApp(opts: { exportMax?: number; backupStallMs?: number } = {}) {
  app = createApp({
    pool,
    whois: net,
    identityMode: "serve",
    maxDevicesPerUser: 3,
    logError: (e) => {
      if (process.env.SHOW_ERRORS) console.error(e);
    },
    now: () => clock,
    holidays: async (y) => [`${y}-01-01`],
    dump: dump ? () => dump!() : undefined,
    ...opts,
  });
}

beforeEach(async () => {
  await pool.query(
    `TRUNCATE notifications, audit_logs, approvals, devices, login_events, users, provision_exchanges, provision_items, provisions, visits,
              customers, products, category_policies, deleted_provision_requests RESTART IDENTITY CASCADE`,
  );
  net = new FakeTailnet();
  // 2026-12-16(수) 10:00 KST
  clock = new Date("2026-12-16T01:00:00Z");
  dump = undefined;
  makeApp();
  staff = await makeUser("staff@example.com", "staff", "사무 가");
  manager = await makeUser("manager@example.com", "manager", "관리 나");
});

function as(u: { ip: string; login: string }) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("X-Forwarded-For", u.ip).set("Tailscale-User-Login", u.login);
  return {
    get: (p: string, q: object = {}) => wrap(agent.get(p)).query(q),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body?: object) => wrap(agent.patch(p)).send(body ?? {}),
  };
}

async function makeUser(login: string, role: "staff" | "manager", name = "Test") {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now())", [login, name, role]);
  const ip = net.addDevice(login);
  const me = await as({ ip, login }).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { ip, login };
}

async function customer(name: string, status = "지원", createdAt = "2020-01-01T00:00:00Z") {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO customers(name, status, birth, created_at) VALUES ($1, $2, '1950-01-02', $3) RETURNING id",
    [name, status, createdAt],
  );
  return rows[0]!.id;
}

async function visit(customerId: number | null, day: string, legacy?: string) {
  await pool.query("INSERT INTO visits(customer_id, legacy_customer_id, visit_date, period_key) VALUES ($1, $2, $3, '00-00')", [customerId, legacy ?? null, day]);
}

async function prov(customerId: number, at: string) {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO provisions(customer_id, customer_name, total, provided_at) VALUES ($1, '가짜', 1, $2) RETURNING id",
    [customerId, at],
  );
  await pool.query("INSERT INTO provision_items(provision_id, name, price, quantity) VALUES ($1, '쌀', 1, 1)", [rows[0]!.id]);
  return rows[0]!.id;
}

const count = async (table: string) => (await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n;

describe("관리 화면 권한", () => {
  it("사무직은 관리 API를 못 쓴다", async () => {
    for (const p of ["/api/admin/summary", "/api/admin/counters", "/api/admin/audit-logs", "/api/admin/cleanup/records", "/api/admin/cleanup/customers"]) {
      assert.equal((await as(staff).get(p)).status, 403, p);
    }
    assert.equal((await as(staff).get("/api/admin/backup/visits", { from: "2026-12-01", to: "2026-12-16" })).status, 403);
    assert.equal((await as(staff).post("/api/admin/cleanup/records", { cutoff: "2023-12-16", confirm: "DELETE-DATA" })).status, 403);
    assert.equal((await as(staff).post("/api/admin/backup/export", { password: "long enough" })).status, 403);
  });
});

describe("탭 배지와 변동 카드", () => {
  it("대기 계정·대기 요청·열린 알림 수", async () => {
    await pool.query("INSERT INTO users(tailscale_login, status) VALUES ('new1@example.com', 'pending'), ('new2@example.com', 'pending')");
    await pool.query("INSERT INTO approvals(type, requested_by, status) VALUES ('customer_add', 'staff@example.com', 'pending'), ('customer_add', 'staff@example.com', 'rejected')");
    await pool.query("INSERT INTO notifications(kind) VALUES ('idle_device'), ('idle_device')");
    await pool.query("UPDATE notifications SET resolved_at = now() WHERE id = 1");
    const r = await as(manager).get("/api/admin/summary");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { pendingUsers: 2, pendingApprovals: 1, openNotifications: 1 });
  });

  it("오늘(KST)과 최근 7일의 역할 변경·사용 중지·기기 해제·계정 승인 수", async () => {
    const at = (iso: string, type: string, data: object) =>
      pool.query("INSERT INTO audit_logs(type, actor, data, created_at) VALUES ($1, 'manager@example.com', $2, $3)", [type, JSON.stringify(data), iso]);
    await pool.query("DELETE FROM audit_logs");
    // 오늘 0시(KST) = 12-15 15:00Z
    await at("2026-12-15T15:00:00Z", "user_updated", { role: ["staff", "manager"], status: ["active", "active"] });
    await at("2026-12-15T16:00:00Z", "user_updated", { role: ["staff", "staff"], status: ["active", "disabled"] });
    await at("2026-12-15T14:59:59Z", "user_updated", { role: ["manager", "staff"], status: ["active", "active"] });
    // 최근 7일 = 12-10 0시(KST, 12-09 15:00Z)부터
    await at("2026-12-09T15:00:00Z", "device_revoked", { user_id: 1, device_id: 1 });
    await at("2026-12-09T14:59:00Z", "user_approved", { user_id: 1 });
    await at("2026-12-16T00:00:00Z", "user_approved", { user_id: 2 });
    const r = await as(manager).get("/api/admin/counters");
    assert.deepEqual(r.body.today, { rolesChanged: 1, usersDisabled: 1, devicesRevoked: 0, usersApproved: 1 });
    assert.deepEqual(r.body.week, { rolesChanged: 2, usersDisabled: 1, devicesRevoked: 1, usersApproved: 1 });
  });
});

describe("감사 로그", () => {
  beforeEach(async () => {
    await pool.query("DELETE FROM audit_logs");
    const add = (type: string, actor: string | null, data: object) =>
      pool.query("INSERT INTO audit_logs(type, actor, data) VALUES ($1, $2, $3)", [type, actor, JSON.stringify(data)]);
    const staffId = (await pool.query<{ id: number }>("SELECT id FROM users WHERE tailscale_login = 'staff@example.com'")).rows[0]!.id;
    await add("user_updated", "manager@example.com", { user_id: staffId, role: ["staff", "staff"], status: ["active", "disabled"] });
    await add("customer_create", "staff@example.com", { customerId: 1 });
    await add("approval_approved", "manager@example.com", { approvalId: 3, type: "customer_add" });
    await add("legacy_thing", "old_100%_user", { note: "예전" });
  });

  it("최근 것부터, 행위자·대상 이름을 붙여 준다", async () => {
    const r = await as(manager).get("/api/admin/audit-logs");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.logs.map((l: { type: string }) => l.type), ["legacy_thing", "approval_approved", "customer_create", "user_updated"]);
    const upd = r.body.logs[3];
    assert.equal(upd.actorName, "관리 나");
    assert.equal(upd.target.login, "staff@example.com");
    assert.equal(upd.target.name, "사무 가");
    assert.equal(r.body.next, null);
  });

  it("종류 묶음과 행위자·대상 검색", async () => {
    const types = async (q: object) => (await as(manager).get("/api/admin/audit-logs", q)).body.logs.map((l: { type: string }) => l.type);
    assert.deepEqual(await types({ group: "accounts" }), ["user_updated"]);
    assert.deepEqual(await types({ group: "customers" }), ["customer_create"]);
    // 사무 가: 행위자로는 고객 추가, 대상으로는 사용 중지
    assert.deepEqual(await types({ q: "사무", who: "actor" }), ["customer_create"]);
    assert.deepEqual(await types({ q: "사무", who: "target" }), ["user_updated"]);
    assert.deepEqual(await types({ q: "staff@" }), ["customer_create", "user_updated"]);
    // %와 _는 글자 그대로 찾는다
    assert.deepEqual(await types({ q: "100%_" }), ["legacy_thing"]);
    assert.deepEqual(await types({ q: "%" }), ["legacy_thing"]);
    assert.equal((await as(manager).get("/api/admin/audit-logs", { group: "nope" })).status, 400);
  });

  it("옮겨 온 로그의 user_id가 숫자가 아니어도 열린다", async () => {
    await pool.query(`INSERT INTO audit_logs(type, actor, data, source) VALUES ('legacy_admin', 'old-admin', '{"user_id":"FakeUidAbc123"}', 'legacy_adminActions')`);
    for (const q of [{}, { group: "accounts" }, { q: "사무" }]) {
      const r = await as(manager).get("/api/admin/audit-logs", q);
      assert.equal(r.status, 200, JSON.stringify(q));
    }
    const all = await as(manager).get("/api/admin/audit-logs");
    assert.equal(all.body.logs[0].target, null);
    assert.equal((await as(manager).get("/api/admin/audit-logs", { before: "1e20" })).status, 400);
  });

  it("50개씩 더 보기", async () => {
    await pool.query("INSERT INTO audit_logs(type, actor) SELECT 'product_updated', 'manager@example.com' FROM generate_series(1, 60)");
    const first = await as(manager).get("/api/admin/audit-logs");
    assert.equal(first.body.logs.length, 50);
    assert.ok(first.body.next);
    const second = await as(manager).get("/api/admin/audit-logs", { before: first.body.next });
    assert.equal(second.body.logs.length, 14);
    assert.equal(second.body.next, null);
    const ids = [...first.body.logs, ...second.body.logs].map((l: { id: number }) => l.id);
    assert.equal(new Set(ids).size, 64);
  });
});

describe("승인 요청 목록", () => {
  it("요청자 이름이 함께 온다", async () => {
    await pool.query("INSERT INTO approvals(type, requested_by, payload) VALUES ('customer_delete', 'staff@example.com', '{\"name\":\"가짜\"}')");
    const r = await as(manager).get("/api/admin/approvals");
    assert.equal(r.body.approvals[0].requestedByName, "사무 가");
    assert.equal(r.body.approvals[0].decidedByName, null);
  });

  it("고객 고치기·지우기 요청에는 지금 고객 이름이, 지워졌으면 null이 온다", async () => {
    const id = await customer("하늘");
    await pool.query(
      `INSERT INTO approvals(type, target_id, requested_by, payload) VALUES
        ('customer_update', $1, 'staff@example.com', '{}'), ('customer_delete', '999999', 'staff@example.com', '{}'),
        ('customer_add', NULL, 'staff@example.com', '{}')`,
      [String(id)],
    );
    const r = await as(manager).get("/api/admin/approvals");
    const by = (t: string) => r.body.approvals.find((a: { type: string }) => a.type === t);
    assert.deepEqual(by("customer_update").target, { name: "하늘", birth: "1950-01-02" });
    assert.equal(by("customer_delete").target, null);
    assert.equal(by("customer_add").target, null);
  });
});

describe("방문 기록 백업", () => {
  it("끝일 포함, 날짜·이름 순, 지워진 고객과 옮겨 온 방문도 한 줄씩", async () => {
    const a = await customer("가나다");
    const b = await customer("마바사");
    await visit(b, "2026-12-01");
    await visit(a, "2026-12-01");
    await visit(a, "2026-12-16");
    await visit(null, "2026-12-10", "legacy-abc");
    await visit(a, "2026-11-30");
    await visit(a, "2026-12-17");
    const r = await as(manager).get("/api/admin/backup/visits", { from: "2026-12-01", to: "2026-12-16" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.visits, [
      { day: "2026-12-01", customerId: a, customerRef: String(a), name: "가나다" },
      { day: "2026-12-01", customerId: b, customerRef: String(b), name: "마바사" },
      { day: "2026-12-10", customerId: null, customerRef: "legacy-abc", name: null },
      { day: "2026-12-16", customerId: a, customerRef: String(a), name: "가나다" },
    ]);
    assert.equal((await as(manager).get("/api/admin/backup/visits", { from: "2026-12-16", to: "2026-12-01" })).status, 400);
    // 없는 날짜는 400(DB 오류로 500이 나지 않게)
    assert.equal((await as(manager).get("/api/admin/backup/visits", { from: "2026-02-30", to: "2026-03-01" })).status, 400);
  });

  it("너무 많으면 413", async () => {
    makeApp({ exportMax: 2 });
    const a = await customer("가나다");
    for (const d of ["2026-12-01", "2026-12-02", "2026-12-03"]) await visit(a, d);
    const r = await as(manager).get("/api/admin/backup/visits", { from: "2026-12-01", to: "2026-12-16" });
    assert.equal(r.status, 413);
    assert.equal(r.body.error, "EXPORT_TOO_LARGE");
  });
});

describe("오래된 기록 정리(3년)", () => {
  async function seedOld() {
    const c = await customer("가나다");
    // 기준일 0시(KST) = 2023-12-15T15:00Z
    const oldP = await prov(c, "2023-12-15T14:59:59Z");
    const keepP = await prov(c, "2023-12-15T15:00:00Z");
    await visit(c, "2023-12-15");
    await visit(c, "2023-12-16");
    await pool.query(
      `INSERT INTO approvals(type, requested_by, status, requested_at, decided_at) VALUES
         ('customer_add', 'staff@example.com', 'approved', '2023-01-01', '2023-01-02'),
         ('customer_add', 'staff@example.com', 'pending', '2023-01-01', NULL),
         ('customer_add', 'staff@example.com', 'rejected', '2023-01-01', '2024-01-01')`,
    );
    await pool.query("INSERT INTO audit_logs(type, created_at) VALUES ('old', '2023-12-15T14:00:00Z'), ('new', '2023-12-15T16:00:00Z')");
    await pool.query("INSERT INTO login_events(at) VALUES ('2020-01-01'), ('2025-01-01')");
    await pool.query(
      `INSERT INTO notifications(kind, created_at, resolved_at) VALUES
         ('idle_device', '2020-01-01', '2020-01-02'), ('idle_device', '2020-01-01', NULL), ('old_records', '2026-12-16', NULL)`,
    );
    await pool.query("INSERT INTO deleted_provision_requests VALUES (gen_random_uuid(), '2021-01-01'), (gen_random_uuid(), '2026-01-01')");
    return { c, oldP, keepP };
  }

  const ONE_EACH = { provisions: 1, visits: 1, approvals: 1, auditLogs: 1, loginEvents: 1, notifications: 1, deletedRequests: 1 };

  it("표마다 건수를 미리 보여 준다(대기 요청·열린 알림은 빼고)", async () => {
    await seedOld();
    await pool.query("DELETE FROM audit_logs WHERE type NOT IN ('old', 'new')");
    const r = await as(manager).get("/api/admin/cleanup/records");
    assert.equal(r.status, 200);
    assert.equal(r.body.cutoff, "2023-12-16");
    assert.equal(r.body.phrase, "DELETE-DATA");
    assert.deepEqual(r.body.counts, ONE_EACH);
  });

  it("확인 문구가 다르거나 기준일이 바뀌었으면 지우지 않는다", async () => {
    await seedOld();
    const wrong = await as(manager).post("/api/admin/cleanup/records", { cutoff: "2023-12-16", confirm: "delete-data" });
    assert.equal(wrong.status, 400);
    assert.equal(wrong.body.error, "CONFIRM_MISMATCH");
    const stale = await as(manager).post("/api/admin/cleanup/records", { cutoff: "2023-12-15", confirm: "DELETE-DATA" });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, "CUTOFF_CHANGED");
    assert.equal(await count("provisions"), 2);
  });

  it("한 트랜잭션으로 지우고 건수만 감사 기록에 남긴다", async () => {
    const { oldP, keepP } = await seedOld();
    await pool.query("DELETE FROM audit_logs WHERE type NOT IN ('old', 'new')");
    const r = await as(manager).post("/api/admin/cleanup/records", { cutoff: "2023-12-16", confirm: "DELETE-DATA" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.deleted, ONE_EACH);
    const ids = (await pool.query<{ id: number }>("SELECT id FROM provisions")).rows.map((x) => x.id);
    assert.deepEqual(ids, [keepP]);
    // 품목은 제공과 함께 지워진다
    assert.equal((await pool.query("SELECT 1 FROM provision_items WHERE provision_id = $1", [oldP])).rowCount, 0);
    assert.deepEqual((await pool.query("SELECT visit_date::text AS d FROM visits")).rows, [{ d: "2023-12-16" }]);
    assert.deepEqual((await pool.query("SELECT status FROM approvals ORDER BY id")).rows.map((x) => x.status), ["pending", "rejected"]);
    const log = (await pool.query("SELECT actor, data FROM audit_logs WHERE type = 'records_purged'")).rows[0];
    assert.equal(log.actor, "manager@example.com");
    assert.deepEqual(log.data, { cutoff: "2023-12-16", ...ONE_EACH });
    // 열린 정리 알림은 닫힌다(다른 열린 알림은 그대로)
    assert.deepEqual(
      (await pool.query("SELECT kind FROM notifications WHERE resolved_at IS NULL ORDER BY id")).rows.map((x) => x.kind),
      ["idle_device"],
    );
    // 다시 미리 보면 0
    assert.deepEqual((await as(manager).get("/api/admin/cleanup/records")).body.counts, {
      provisions: 0, visits: 0, approvals: 0, auditLogs: 0, loginEvents: 0, notifications: 0, deletedRequests: 0,
    });
  });
});

describe("오래된 비활성 고객", () => {
  it("중단·제외·사망이고 마지막 방문(없으면 등록)이 3년보다 앞선 고객만", async () => {
    const oldVisit = await customer("가 오래 방문", "중단");
    await visit(oldVisit, "2023-12-15");
    const recent = await customer("나 최근 방문", "제외");
    await visit(recent, "2023-12-15");
    await visit(recent, "2023-12-16");
    const never = await customer("다 방문 없음", "사망", "2023-12-15T14:59:00Z");
    await customer("라 최근 등록", "사망", "2023-12-15T15:00:00Z");
    const support = await customer("마 지원", "지원");
    await visit(support, "2020-01-01");
    // 방문은 오래됐어도 기준일(KST) 이후 제공이 있으면 대상이 아니다(옮겨 온 기록)
    const recentProv = await customer("바 최근 제공", "중단");
    await visit(recentProv, "2020-01-01");
    await prov(recentProv, "2023-12-15T15:00:00Z");
    const r = await as(manager).get("/api/admin/cleanup/customers");
    assert.equal(r.status, 200);
    assert.equal(r.body.cutoff, "2023-12-16");
    assert.equal(r.body.total, 2);
    assert.deepEqual(
      r.body.customers.map((c: { id: number; lastVisit: string | null; createdAt: string }) => [c.id, c.lastVisit, c.createdAt]),
      [
        [oldVisit, "2023-12-15", "2020-01-01"],
        [never, null, "2023-12-15"],
      ],
    );
  });

  const listed = async () =>
    new Map<number, string>((await as(manager).get("/api/admin/cleanup/customers")).body.customers.map((c: { id: number; version: string }) => [c.id, c.version]));

  it("고른 고객을 지우고, 그사이 대상이 아니게 됐거나 고쳐진 고객은 건너뛴다. 기록은 남는다", async () => {
    const a = await customer("가", "중단");
    await visit(a, "2022-05-01");
    const p = await prov(a, "2022-05-01T01:00:00Z");
    const b = await customer("나", "중단");
    const d = await customer("라", "중단");
    const e = await customer("마", "중단");
    await pool.query(`INSERT INTO notifications(kind, detail) VALUES ('old_customers', '{"count": 9}')`);
    const v = await listed();
    // 그사이 나는 다시 지원으로, 라는 제외로(여전히 대상이지만 고른 뒤 바뀜)
    await pool.query("UPDATE customers SET status = '지원', updated_at = clock_timestamp() WHERE id = $1", [b]);
    await pool.query("UPDATE customers SET status = '제외', updated_at = clock_timestamp() WHERE id = $1", [d]);
    const pick = (id: number) => ({ id, version: v.get(id)! });
    const r = await as(manager).post("/api/admin/cleanup/customers", { cutoff: "2023-12-16", customers: [pick(b), pick(a), pick(a), pick(d)] });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { deleted: 1, skipped: 2 });
    assert.deepEqual((await pool.query("SELECT id FROM customers ORDER BY id")).rows.map((x) => x.id), [b, d, e]);
    // 열린 알림의 건수는 남은 대상(라·마)에 맞춘다
    assert.equal((await pool.query("SELECT detail FROM notifications WHERE kind = 'old_customers' AND resolved_at IS NULL")).rows[0].detail.count, 2);
    await as(manager).post("/api/admin/cleanup/customers", { cutoff: "2023-12-16", customers: [pick(e), { id: d, version: (await listed()).get(d)! }] });
    // 방문은 지운 고객 번호로 묶여 남고, 제공은 고객 칸만 비워진다
    assert.deepEqual((await pool.query("SELECT customer_id, former_customer_id FROM visits")).rows, [{ customer_id: null, former_customer_id: a }]);
    assert.equal((await pool.query("SELECT customer_id FROM provisions WHERE id = $1", [p])).rows[0].customer_id, null);
    const log = (await pool.query("SELECT data FROM audit_logs WHERE type = 'customers_purged' ORDER BY id")).rows[0];
    assert.deepEqual(log.data, { cutoff: "2023-12-16", count: 1 });
    assert.equal((await pool.query("SELECT 1 FROM notifications WHERE kind = 'old_customers' AND resolved_at IS NULL")).rowCount, 0);
    // 방문 기록 백업에는 지우기 전 고객 번호로 남는다
    const vb = await as(manager).get("/api/admin/backup/visits", { from: "2022-05-01", to: "2022-05-01" });
    assert.deepEqual(vb.body.visits, [{ day: "2022-05-01", customerId: null, customerRef: String(a), name: null }]);
  });

  it("값이 틀리면 400, 기준일이 바뀌었으면 409, 사무직은 403", async () => {
    assert.equal((await as(staff).post("/api/admin/cleanup/customers", { cutoff: "2023-12-16", customers: [{ id: 1, version: "x" }] })).status, 403);
    assert.equal((await as(manager).post("/api/admin/cleanup/customers", { cutoff: "2023-12-16", customers: [] })).status, 400);
    assert.equal((await as(manager).post("/api/admin/cleanup/customers", { cutoff: "2023-12-16", ids: [1] })).status, 400);
    const r = await as(manager).post("/api/admin/cleanup/customers", { cutoff: "2023-12-15", customers: [{ id: 1, version: "x" }] });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "CUTOFF_CHANGED");
  });
});

describe("정리 알림 확인", () => {
  it("지울 기록·고객, 90일 넘게 안 쓴 기기를 한 번씩만 알린다", async () => {
    const c = await customer("가", "중단");
    await prov(c, "2020-01-01T00:00:00Z");
    await pool.query("UPDATE devices SET last_seen = '2026-09-01' WHERE user_id = (SELECT id FROM users WHERE tailscale_login = 'staff@example.com')");
    const first = await runRetentionChecks(pool, clock);
    assert.equal(first.oldCustomers, 1);
    assert.equal(first.idleDevices, 1);
    assert.ok(first.oldRecords >= 1);
    await runRetentionChecks(pool, clock);
    const open = (await pool.query("SELECT kind, detail FROM notifications WHERE resolved_at IS NULL ORDER BY id")).rows;
    assert.deepEqual(open.map((n) => n.kind), ["old_records", "old_customers", "idle_device"]);
    assert.equal(open[1].detail.count, 1);
    assert.deepEqual(Object.keys(open[2].detail).sort(), ["deviceId", "nodeName", "userId"]);
    // 기기를 다시 쓰면 그 알림은 닫힌다. 고객이 대상에서 빠지면 그 알림도 닫힌다(정리하지 않았으므로 확인한 사람은 없음).
    await pool.query("UPDATE devices SET last_seen = now()");
    await pool.query("UPDATE customers SET status = '지원' WHERE id = $1", [c]);
    await runRetentionChecks(pool, clock);
    assert.equal((await pool.query("SELECT 1 FROM notifications WHERE kind = 'idle_device' AND resolved_at IS NULL")).rowCount, 0);
    assert.deepEqual((await pool.query("SELECT resolved_by FROM notifications WHERE kind = 'old_customers'")).rows, [{ resolved_by: null }]);
  });

  it("지울 것이 없으면 알림이 없다", async () => {
    await pool.query("DELETE FROM audit_logs");
    const r = await runRetentionChecks(pool, clock);
    assert.deepEqual(r, { oldRecords: 0, oldCustomers: 0, idleDevices: 0 });
    assert.equal(await count("notifications"), 0);
  });
});

describe("백업 내보내기", () => {
  const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    let called = false;
    const once = (err: Error | null) => {
      if (called) return;
      called = true;
      cb(err, Buffer.concat(chunks));
    };
    res.on("data", (c: Buffer) => chunks.push(c));
    res.on("end", () => once(null));
    res.on("error", (e: Error) => once(e));
  };

  async function decrypt(file: Buffer, password: string): Promise<Buffer> {
    const out: Buffer[] = [];
    await pipeline(
      Readable.from([file]),
      createDecryptor(password),
      new Writable({
        write(c: Buffer, _e, cb) {
          out.push(c);
          cb();
        },
      }),
    );
    return Buffer.concat(out);
  }

  /** 가짜 pg_dump. 조각을 내놓은 뒤 성공·실패로 끝난다. */
  function fakeDump(chunks: Buffer[], end: "ok" | Error = "ok"): DumpSource {
    return (): DumpRun => {
      const stdout = new PassThrough();
      let fail: (e: Error) => void = () => undefined;
      let ok: () => void = () => undefined;
      const done = new Promise<void>((res, rej) => {
        ok = res;
        fail = rej;
      });
      setImmediate(() => {
        for (const c of chunks) stdout.write(c);
        stdout.end();
        setImmediate(() => (end === "ok" ? ok() : fail(end)));
      });
      return { stdout, done, kill: () => undefined };
    };
  }

  it("정한 암호로 풀리는 한 파일, 감사 기록과 알림", async () => {
    const data = Buffer.from("PGDMP fake dump ".repeat(5000));
    dump = fakeDump([data.subarray(0, 1000), data.subarray(1000)]);
    makeApp();
    const r = await as(manager).post("/api/admin/backup/export", { password: "가짜 암호 1234" }).buffer(true).parse(binary);
    assert.equal(r.status, 200);
    assert.equal(r.headers["content-type"], "application/octet-stream");
    assert.match(String(r.headers["content-disposition"]), /filename="foodbank-pos-backup-20261216-1000\.posbak"/);
    const file = r.body as Buffer;
    assert.equal(file.subarray(0, 8).toString("ascii"), "FBPOSBK1");
    assert.equal(file.includes(Buffer.from("PGDMP")), false, "평문이 보이면 안 된다");
    assert.deepEqual(await decrypt(file, "가짜 암호 1234"), data);
    await assert.rejects(decrypt(file, "틀린 암호 1234"), /암호가 틀렸거나/);
    // 감사 기록은 응답을 다 보낸 뒤 남는다
    let log;
    for (let i = 0; i < 50 && !log; i++) {
      log = (await pool.query("SELECT actor, data FROM audit_logs WHERE type = 'backup_exported'")).rows[0];
      if (!log) await new Promise((res) => setTimeout(res, 20));
    }
    assert.equal(log.actor, "manager@example.com");
    assert.equal(log.data.size, file.length);
    assert.equal(JSON.stringify(log.data).includes("암호"), false);
    assert.equal((await pool.query("SELECT 1 FROM notifications WHERE kind = 'backup_exported'")).rowCount, 1);
  });

  it("암호가 짧으면 400, pg_dump가 없거나 바로 실패하면 오류 응답", async () => {
    dump = fakeDump([Buffer.from("x")]);
    makeApp();
    assert.equal((await as(manager).post("/api/admin/backup/export", { password: "short" })).status, 400);

    dump = undefined;
    makeApp();
    assert.equal((await as(manager).post("/api/admin/backup/export", { password: "long enough" })).body.error, "BACKUP_UNAVAILABLE");

    dump = fakeDump([], new DumpUnavailableError("없음"));
    makeApp();
    const missing = await as(manager).post("/api/admin/backup/export", { password: "long enough" });
    assert.equal(missing.status, 503);
    assert.equal(missing.body.error, "BACKUP_UNAVAILABLE");

    dump = fakeDump([], new DumpFailedError("접속 실패"));
    makeApp();
    const failed = await as(manager).post("/api/admin/backup/export", { password: "long enough" });
    assert.equal(failed.status, 500);
    assert.equal(failed.body.error, "BACKUP_FAILED");
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE type = 'backup_exported'")).rowCount, 0);
  });

  it("중간에 실패하면 응답이 끊기고 남은 파일은 풀리지 않는다", async () => {
    dump = fakeDump([Buffer.from("PGDMP part ".repeat(1000))], new DumpFailedError("끊김"));
    makeApp();
    const server = app.listen(0, "127.0.0.1");
    await new Promise((res) => server.once("listening", res));
    try {
      const { port } = server.address() as { port: number };
      const got = await new Promise<{ status: number; body: Buffer; complete: boolean }>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers: { "Content-Type": "application/json", "X-Forwarded-For": manager.ip, "Tailscale-User-Login": manager.login } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("close", () => resolve({ status: res.statusCode!, body: Buffer.concat(chunks), complete: res.complete }));
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ password: "long enough" }));
      });
      assert.equal(got.status, 200);
      assert.equal(got.complete, false, "응답이 끝까지 오지 않고 끊긴다");
      await assert.rejects(decrypt(got.body, "long enough"));
    } finally {
      server.close();
    }
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE type = 'backup_exported'")).rowCount, 0);
  });

  it("내려받기가 멈추면 pg_dump를 끊고 다음 백업을 받는다", async () => {
    let killed = 0;
    dump = () => {
      const stdout = new PassThrough();
      setImmediate(() => stdout.write(Buffer.from("PGDMP")));
      // 끝나지 않는 pg_dump
      return { stdout, done: new Promise<void>(() => undefined), kill: () => void killed++ };
    };
    makeApp({ backupStallMs: 150 });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((res) => server.once("listening", res));
    try {
      const { port } = server.address() as { port: number };
      const complete = await new Promise<boolean>((resolve, reject) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers: { "Content-Type": "application/json", "X-Forwarded-For": manager.ip, "Tailscale-User-Login": manager.login } },
          (res) => {
            res.resume();
            res.on("close", () => resolve(res.complete));
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ password: "long enough" }));
      });
      assert.equal(complete, false);
      for (let i = 0; i < 50 && killed === 0; i++) await new Promise((res) => setTimeout(res, 10));
      assert.ok(killed > 0, "pg_dump를 끊는다");
    } finally {
      server.close();
    }
    // 같은 앱에서 다음 백업이 막히지 않는다
    dump = fakeDump([Buffer.from("PGDMP")]);
    assert.equal((await as(manager).post("/api/admin/backup/export", { password: "long enough" }).buffer(true).parse(binary)).status, 200);
  });

  it("pg_dump가 아무것도 내놓기 전에 멈춰도 끊고 다음 백업을 받는다", async () => {
    let killed = 0;
    // 잠금을 기다리느라 첫 출력이 없는 pg_dump
    dump = () => ({ stdout: new PassThrough(), done: new Promise<void>(() => undefined), kill: () => void killed++ });
    makeApp({ backupStallMs: 150 });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((res) => server.once("listening", res));
    try {
      const { port } = server.address() as { port: number };
      await new Promise<void>((resolve) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers: { "Content-Type": "application/json", "X-Forwarded-For": manager.ip, "Tailscale-User-Login": manager.login } },
          (res) => {
            res.resume();
            res.on("close", () => resolve());
          },
        );
        req.on("error", () => resolve());
        req.end(JSON.stringify({ password: "long enough" }));
      });
      for (let i = 0; i < 50 && killed === 0; i++) await new Promise((res) => setTimeout(res, 10));
      assert.ok(killed > 0, "pg_dump를 끊는다");
    } finally {
      server.close();
    }
    dump = fakeDump([Buffer.from("PGDMP")]);
    assert.equal((await as(manager).post("/api/admin/backup/export", { password: "long enough" }).buffer(true).parse(binary)).status, 200);
  });

  it("한 번에 하나만 만든다", async () => {
    const stdout = new PassThrough();
    let finish: () => void = () => undefined;
    let started = false;
    dump = () => {
      started = true;
      return { stdout, done: new Promise<void>((res) => (finish = res)), kill: () => undefined };
    };
    makeApp();
    const first = as(manager).post("/api/admin/backup/export", { password: "long enough" }).buffer(true).parse(binary).then((r) => r);
    for (let i = 0; i < 100 && !started; i++) await new Promise((res) => setTimeout(res, 10));
    stdout.write(Buffer.from("PGDMP"));
    const second = await as(manager).post("/api/admin/backup/export", { password: "long enough" });
    assert.equal(second.status, 409);
    assert.equal(second.body.error, "BACKUP_BUSY");
    stdout.end();
    finish();
    const r = await first;
    assert.equal(r.status, 200);
    assert.deepEqual(await decrypt(r.body as Buffer, "long enough"), Buffer.from("PGDMP"));
  });
});
