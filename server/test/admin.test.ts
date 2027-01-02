import assert from "node:assert/strict";
import http from "node:http";
import { PassThrough, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { createDecryptor, DumpFailedError, DumpUnavailableError, type DumpRun, type DumpSource } from "../src/backup.js";
import type { Pool } from "../src/db.js";
import { purgeOldData, runRetentionChecks } from "../src/retention.js";
import { AUDIT_DATA, createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 계정·고객은 모두 가짜다(지어낸 이름, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let clock: Date;
let dump: DumpSource | undefined;
let staff: { cookie: string; login: string };
let manager: { cookie: string; login: string };

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

function makeApp(opts: { exportMax?: number; backupStallMs?: number; autoBackupAt?: number } = {}) {
  app = createApp({
    pool,
    origin: "local",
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
  // 2026-12-16(수) 10:00 KST
  clock = new Date("2026-12-16T01:00:00Z");
  dump = undefined;
  makeApp();
  staff = await makeUser("staff@example.com", "staff", "사무 가");
  manager = await makeUser("manager@example.com", "manager", "관리 나");
});

function as(u: { cookie: string }) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("Cookie", u.cookie);
  return {
    get: (p: string, q: object = {}) => wrap(agent.get(p)).query(q),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body?: object) => wrap(agent.patch(p)).send(body ?? {}),
    put: (p: string, body?: object) => wrap(agent.put(p)).send(body ?? {}),
  };
}

async function makeUser(login: string, role: "staff" | "manager", name = "Test") {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now())", [login, name, role]);
  const cookie = await signIn(pool, login);
  const me = await as({ cookie }).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { cookie, login };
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
  it("옮겨 온 예전 계정은 직원 고르기·목록·처리자에 보이지 않고 바꿀 수 없다", async () => {
    const { rows } = await pool.query<{ id: number }>(
      "INSERT INTO users(tailscale_login, email, display_name, role, status, legacy_uid) VALUES (NULL, 'old@example.com', '예전 다', 'manager', 'disabled', 'old-1') RETURNING id",
    );
    const lists = [
      (await as(manager).get("/api/admin/users")).body.users,
      (await as(manager).get("/api/pin/staff")).body.staff,
      (await as(manager).get("/api/stats/handlers")).body.handlers,
    ];
    for (const list of lists) assert.ok(list.length > 0 && !JSON.stringify(list).includes("예전 다"), JSON.stringify(list));
    assert.equal((await as(manager).patch(`/api/admin/users/${rows[0]!.id}`, { status: "active" })).status, 404);
    assert.equal((await as(manager).post(`/api/admin/users/${rows[0]!.id}/pin`, { pin: "482915" })).status, 404);
  });

  it("담당자는 관리 API를 못 쓴다", async () => {
    for (const p of ["/api/admin/summary", "/api/admin/audit-logs", "/api/admin/cleanup/records", "/api/admin/cleanup/rows?kind=customers", "/api/admin/backup/schedule", "/api/admin/notifications", "/api/admin/approvals", "/api/admin/approvals/1"]) {
      assert.equal((await as(staff).get(p)).status, 403, p);
    }
    assert.equal((await as(staff).get("/api/admin/backup/visits", { from: "2026-12-01", to: "2026-12-16" })).status, 403);
    assert.equal((await as(staff).post("/api/admin/cleanup/records", { cutoff: "2023-12-16", confirm: "DELETE-DATA" })).status, 403);
    assert.equal((await as(staff).post("/api/admin/backup/export", { password: "long enough" })).status, 403);
    assert.equal((await as(staff).put("/api/admin/backup/schedule", { from: "02:00", at: "17:10" })).status, 403);
  });
});

describe("탭 배지", () => {
  it("대기 요청·열린 알림 수", async () => {
    await pool.query("INSERT INTO approvals(type, requested_by, status) VALUES ('customer_add', 'staff@example.com', 'pending'), ('customer_add', 'staff@example.com', 'rejected')");
    await pool.query("INSERT INTO notifications(kind) VALUES ('idle_device'), ('idle_device')");
    await pool.query("UPDATE notifications SET resolved_at = now() WHERE id = 1");
    const r = await as(manager).get("/api/admin/summary");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { pendingApprovals: 1, openNotifications: 1 });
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
    assert.equal(r.body.total, 4);
    // 종류 묶음, 옮겨 온 기록은 예전 앱
    assert.deepEqual(r.body.logs.map((l: { group: string }) => l.group), ["legacy", "approvals", "customers", "accounts"]);
  });

  it("종류 묶음과 행위자·대상 검색", async () => {
    const types = async (q: object) => (await as(manager).get("/api/admin/audit-logs", q)).body.logs.map((l: { type: string }) => l.type);
    assert.deepEqual(await types({ group: "accounts" }), ["user_updated"]);
    assert.deepEqual(await types({ group: "customers" }), ["customer_create"]);
    assert.deepEqual(await types({ group: "legacy" }), ["legacy_thing"]);
    assert.deepEqual(await types({ group: "legacy", q: "사무" }), []);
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
    assert.equal((await as(manager).get("/api/admin/audit-logs", { page: "1e20" })).status, 400);
  });

  it("20개씩 쪽으로 넘겨 본다", async () => {
    await pool.query("INSERT INTO audit_logs(type, actor) SELECT 'product_updated', 'manager@example.com' FROM generate_series(1, 60)");
    const pages = await Promise.all([1, 2, 3, 4, 5].map((page) => as(manager).get("/api/admin/audit-logs", { page })));
    assert.deepEqual(pages.map((r) => r.body.logs.length), [20, 20, 20, 4, 0]);
    assert.deepEqual([pages[0]!.body.total, pages[0]!.body.pageSize], [64, 20]);
    const ids = pages.flatMap((r) => r.body.logs.map((l: { id: number }) => l.id));
    assert.equal(new Set(ids).size, 64);
  });

  it("번호만 남은 고객·상품·제공·요청·기기는 지금 이름을 붙이고, 그 이름으로도 찾는다", async () => {
    await pool.query("DELETE FROM audit_logs");
    const c = await customer("하늘소리");
    const p = await prov(c, "2026-12-01T01:00:00Z");
    await pool.query("UPDATE provisions SET customer_name = '하늘소리' WHERE id = $1", [p]);
    const prod = (await pool.query<{ id: number }>("INSERT INTO products(name, price) VALUES ('두유', 1) RETURNING id")).rows[0]!.id;
    const req = (
      await pool.query<{ id: number }>("INSERT INTO approvals(type, requested_by, payload) VALUES ('customer_add', 'staff@example.com', '{\"customer\":{\"name\":\"새소리\"}}') RETURNING id")
    ).rows[0]!.id;
    const dev = (await pool.query<{ id: number; name: string }>("SELECT id, name FROM devices ORDER BY id LIMIT 1")).rows[0]!;
    const add = (type: string, data: object) => pool.query("INSERT INTO audit_logs(type, actor, data) VALUES ($1, 'manager@example.com', $2)", [type, JSON.stringify(data)]);
    await add("customer_update", { customerId: c });
    await add("customer_delete", { customerId: 999_999 });
    await add("provision_created", { provision_id: p });
    await add("product_updated", { product_id: prod });
    await add("product_deleted", { product_id: 999_999, name: "지운 상품" });
    // 승인 기록에는 고객 번호도 같이 있지만 요청에 담긴 이름이 먼저
    await add("approval_approved", { approvalId: req, type: "customer_add", customerId: c });
    await add("device_revoked", { user_id: 1, device_id: dev.id });
    const r = await as(manager).get("/api/admin/audit-logs");
    assert.deepEqual(
      r.body.logs.map((l: { type: string; subject: string | null; device: string | null }) => [l.type, l.subject, l.device]),
      [
        ["device_revoked", null, dev.name],
        ["approval_approved", "새소리", null],
        ["product_deleted", "지운 상품", null],
        ["product_updated", "두유", null],
        ["provision_created", "하늘소리", null],
        ["customer_delete", null, null],
        ["customer_update", "하늘소리", null],
      ],
    );
    const types = async (q: object) => (await as(manager).get("/api/admin/audit-logs", q)).body.logs.map((l: { type: string }) => l.type);
    assert.deepEqual(await types({ q: "하늘소리", who: "target" }), ["approval_approved", "provision_created", "customer_update"]);
    assert.deepEqual(await types({ q: "새소리" }), ["approval_approved"]);
    assert.deepEqual(await types({ q: "두유" }), ["product_updated"]);
    assert.deepEqual(await types({ q: "지운 상" }), ["product_deleted"]);
    assert.deepEqual(await types({ q: "하늘소리", who: "actor" }), []);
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

describe("승인 요청 판(4판)", () => {
  const cust = (over: object = {}) => ({
    name: "하늘", birth: "1950-01-02", gender: "여", status: "지원", region1: "가나동", address: "", phonePrimary: "01000000001", phoneSecondary: "", userType: "", category: "", note: "", ...over,
  });
  const list = async () => (await as(manager).get("/api/admin/approvals")).body.approvals;

  it("담당자가 비고를 같이 고친 요청에는 저장된 비고가, 비고를 안 고친 요청에는 없다", async () => {
    const id = await customer("하늘");
    const ver = async () => (await as(staff).get(`/api/customers/${id}`)).body.customer.version;
    const send = async (customer: object, fields: string[]) => as(staff).patch(`/api/customers/${id}`, { version: await ver(), customer, fields });
    assert.equal((await send(cust({ region1: "다라동", note: "둘째 주 화요일" }), ["region1", "note"])).status, 202);
    assert.equal((await send(cust({ region1: "마바동", note: "둘째 주 화요일" }), ["region1"])).status, 202);
    const [second, first] = await list();
    assert.equal(first.savedNote, "둘째 주 화요일");
    assert.equal("savedNote" in second, false);
    assert.equal((await as(manager).get(`/api/admin/approvals/${first.id}`)).body.approval.savedNote, "둘째 주 화요일");
    // 담당자의 내 요청에는 싣지 않는다
    assert.equal("savedNote" in (await as(staff).get("/api/me/approvals")).body.approvals[1], false);
  });

  it("한 번에 함께 보낸 고객 등록은 서로 이어 준다", async () => {
    await pool.query(
      `INSERT INTO approvals(type, requested_by, payload, status) VALUES
         ('customer_add', 'staff@example.com', '{"customer":{"name":"가"}}', 'pending'), ('customer_add', 'staff@example.com', '{"customer":{"name":"나"}}', 'approved'),
         ('customer_delete', 'staff@example.com', '{"name":"다"}', 'pending')`,
    );
    await pool.query(`INSERT INTO approvals(type, requested_by, payload) VALUES ('customer_add', 'staff@example.com', '{"customer":{"name":"라"}}')`);
    const all = await list();
    const by = (n: string) => all.find((a: { payload: { customer?: { name: string } } }) => a.payload.customer?.name === n);
    assert.deepEqual(by("가").batch.map((b: { name: string; status: string }) => [b.name, b.status]), [["가", "pending"], ["나", "approved"]]);
    assert.equal("batch" in by("라"), false);
  });

  it("제공 요청에는 지금 제공 내역이, 대상이 지워졌으면 그렇다고 온다", async () => {
    const c = await customer("하늘");
    const p = await prov(c, "2026-12-01T01:00:00Z");
    await pool.query(
      `INSERT INTO approvals(type, target_id, requested_by, payload) VALUES
         ('provision_delete', $1, 'staff@example.com', '{}'), ('provision_delete', '999999', 'staff@example.com', '{}'), ('product_delete', '999999', 'staff@example.com', '{}'), ('customer_delete', $2, 'staff@example.com', '{}')`,
      [String(p), String(c)],
    );
    const all = (await list()).reverse();
    assert.deepEqual(all[0].provision, { handledBy: null, handlerName: null, total: 1, items: [{ name: "쌀", quantity: 1 }] });
    assert.deepEqual(all.map((a: { targetGone?: boolean }) => a.targetGone === true), [false, true, true, false]);
  });

  const row = (over: object) => ({
    row: 2, name: "", birth: "", gender: "", status: "", region1: "", address: "", mobile: "", tel: "", phone1: "", phone2: "", userType: "", category: "", note: "", broken: [], ...over,
  });
  async function bulk() {
    const a = await customer("하늘"); // 명단에 있음, 행정구역이 바뀜
    const b = await customer("바다"); // 명단에 없음 → 중단
    await visit(b, "2026-11-05");
    const rows = [row({ name: "하늘", birth: "1950-01-02", region1: "새동" }), row({ row: 3, name: "새별", birth: "1960-03-04", region1: "가나동", userType: "일반" })];
    const mode = "all-support-stop-others";
    const p = await as(staff).post("/api/customers/import/preview", { rows, mode });
    const r = await as(staff).post("/api/customers/import", { rows, mode, expected: p.body.summary, fileName: "12월 명단.xlsx" });
    assert.equal(r.status, 202);
    return { id: r.body.approval.id as number, a, b };
  }

  it("엑셀 올리기 요청은 파일 이름과 줄 미리 보기(중단·새 고객·바뀌는 칸)를 준다", async () => {
    const { id, a, b } = await bulk();
    assert.equal((await list())[0].payload.fileName, "12월 명단.xlsx");
    // 보낸 담당자의 내 요청에도 파일 이름은 주되, 올린 줄과 중단될 고객 이름은 주지 않는다.
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0].payload;
    assert.equal(mine.fileName, "12월 명단.xlsx");
    assert.deepEqual([mine.rowCount, mine.rows, mine.stop], [2, undefined, undefined]);
    const r = await as(manager).get(`/api/admin/approvals/${id}`);
    assert.equal(r.status, 200);
    assert.equal(r.body.approval.payload.rows, undefined);
    const { summary, ...rest } = r.body.preview;
    assert.deepEqual([summary.new, summary.update, summary.stop], [1, 1, 1]);
    assert.deepEqual(rest, {
      stop: [{ id: b, name: "바다", birth: "1950-01-02", region1: "", lastVisit: "2026-11-05" }],
      added: [{ row: 3, name: "새별", birth: "1960-03-04", region1: "가나동", userType: "일반" }],
      updated: [{ id: a, name: "하늘", birth: "1950-01-02", changes: { region1: { from: "", to: "새동" } } }],
    });
    await as(manager).post(`/api/admin/approvals/${id}/reject`);
    const after = await as(manager).get(`/api/admin/approvals/${id}`);
    assert.equal(after.body.approval.status, "rejected");
    assert.equal(after.body.preview, undefined);
    assert.equal((await as(manager).get("/api/admin/approvals/999999")).status, 404);
  });

  it("그사이 고객이 바뀌어 숫자가 달라지면 막고, 책임자가 새 숫자를 보고 승인하면 반영한다", async () => {
    const { id } = await bulk();
    const late = await customer("늦게 온 고객");
    const blocked = await as(manager).post(`/api/admin/approvals/${id}/approve`);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error, "PREVIEW_STALE");
    assert.equal(blocked.body.details.summary.stop, 2);
    assert.ok(blocked.body.details.stop.length === 2 && blocked.body.details.stop.some((s: { name: string }) => s.name === "늦게 온 고객"));
    // 본 숫자가 또 달라졌으면 또 막는다
    const stopped = await customer("더 늦게 온 고객");
    assert.equal((await as(manager).post(`/api/admin/approvals/${id}/approve`, { expected: blocked.body.details.summary })).status, 409);
    await pool.query("DELETE FROM customers WHERE id = $1", [stopped]);
    const ok = await as(manager).post(`/api/admin/approvals/${id}/approve`, { expected: blocked.body.details.summary });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.approval.result, { created: 1, updated: 1, stopped: 2 });
    assert.equal((await pool.query("SELECT status FROM customers WHERE id = $1", [late])).rows[0].status, "중단");
  });

  it("새 숫자를 보고 승인했는데 요청할 때의 숫자로 되돌아왔으면, 그것도 다시 묻는다", async () => {
    const { id } = await bulk();
    const late = await customer("늦게 온 고객");
    const { summary } = (await as(manager).post(`/api/admin/approvals/${id}/approve`)).body.details;
    await pool.query("DELETE FROM customers WHERE id = $1", [late]);
    const back = await as(manager).post(`/api/admin/approvals/${id}/approve`, { expected: summary });
    assert.equal(back.status, 409);
    assert.equal(back.body.error, "PREVIEW_STALE");
    assert.equal((await as(manager).post(`/api/admin/approvals/${id}/approve`, { expected: back.body.details.summary })).status, 200);
  });
});

describe("알림 목록(#44)", () => {
  it("모든 알림은 최근 30일만, 확인 안 한 알림은 기간·개수와 상관없이", async () => {
    // 지금은 2026-12-16 10:00 KST
    await pool.query(
      `INSERT INTO notifications(kind, created_at, resolved_at) VALUES
         ('pin_locked', '2026-11-15T01:00:00Z', '2026-11-15T02:00:00Z'),
         ('pending_user', '2026-11-15T01:00:00Z', NULL),
         ('backup_failed', '2026-11-17T01:00:00Z', '2026-12-01T00:00:00Z')`,
    );
    const kinds = async (q: object) => (await as(manager).get("/api/admin/notifications", q)).body.notifications.map((n: { kind: string }) => n.kind);
    assert.deepEqual(await kinds({}), ["backup_failed", "pending_user"]);
    assert.deepEqual(await kinds({ open: 1 }), ["pending_user"]);
    // 목록에서만 빠지고 지우지 않는다
    assert.equal(await count("notifications"), 3);
    await pool.query("INSERT INTO notifications(kind, created_at) SELECT 'idle_device', '2026-12-01' FROM generate_series(1, 250)");
    assert.equal((await kinds({ open: 1 })).length, 251);
    assert.equal((await as(manager).get("/api/admin/summary")).body.openNotifications, 251);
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
    // 내려받은 사람과 건수가 감사 기록에 남는다.
    const log = await pool.query(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'visit_backup'`);
    assert.deepEqual(log.rows, [{ actor: "manager@example.com", data: { from: "2026-12-01", to: "2026-12-16", count: 4 } }]);
    assert.equal((await as(manager).get("/api/admin/audit-logs", { group: "data" })).body.logs[0].type, "visit_backup");
    assert.equal((await as(manager).get("/api/admin/backup/visits", { from: "2026-12-16", to: "2026-12-01" })).status, 400);
    // 없는 날짜는 400(DB 오류로 500이 나지 않게)
    assert.equal((await as(manager).get("/api/admin/backup/visits", { from: "2026-02-30", to: "2026-03-01" })).status, 400);
  });

  it("고객을 지워도 방문은 지우기 전 고객 번호로 묶여 남는다", async () => {
    const a = await customer("가");
    await visit(a, "2026-05-01");
    const p = await prov(a, "2026-05-01T01:00:00Z");
    const { version } = (await as(manager).get(`/api/customers/${a}`)).body.customer;
    assert.equal((await as(manager).post(`/api/customers/${a}/delete`, { version })).status, 200);
    assert.deepEqual((await pool.query("SELECT customer_id, former_customer_id FROM visits")).rows, [{ customer_id: null, former_customer_id: a }]);
    assert.equal((await pool.query("SELECT customer_id FROM provisions WHERE id = $1", [p])).rows[0].customer_id, null);
    const r = await as(manager).get("/api/admin/backup/visits", { from: "2026-05-01", to: "2026-05-01" });
    assert.deepEqual(r.body.visits, [{ day: "2026-05-01", customerId: null, customerRef: String(a), name: null }]);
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
    const log = (await pool.query(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'records_purged'`)).rows[0];
    assert.equal(log.actor, "manager@example.com");
    assert.deepEqual(log.data, { cutoff: "2023-12-16", ...ONE_EACH, customers: 0 });
    assert.deepEqual(r.body.customers, { deleted: 0, skipped: 0 });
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

describe("오래된 비활성 고객(#45: 기록 정리에 합침)", () => {
  interface Target {
    id: number;
    version: string;
  }
  const seen = async () => (await as(manager).get("/api/admin/cleanup/records")).body.customers as { total: number; more: number; first: { id: number; lastVisit: string | null; createdAt: string }[]; targets: Target[] };
  const purge = (customers?: Target[]) => as(manager).post("/api/admin/cleanup/records", { cutoff: "2023-12-16", confirm: "DELETE-DATA", customers });
  const left = async () => (await pool.query<{ id: number }>("SELECT id FROM customers ORDER BY id")).rows.map((x) => x.id);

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
    const s = await seen();
    assert.equal(s.total, 2);
    assert.deepEqual(s.targets.map((t) => t.id), [oldVisit, never]);
    assert.deepEqual(
      s.first.map((c) => [c.id, c.lastVisit, c.createdAt]),
      [
        [oldVisit, "2023-12-15", "2020-01-01"],
        [never, null, "2023-12-15"],
      ],
    );
    // 정리하면 두 사람만 지워진다. 지원 고객은 3년 방문이 없어도, 중단 고객은 3년 안에 방문했으면 남는다.
    const before = await left();
    const r = await purge(s.targets);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.customers, { deleted: 2, skipped: 0 });
    assert.deepEqual(await left(), before.filter((id) => id !== oldVisit && id !== never));
  });

  it("옮겨 온 고객처럼 등록일이 최근이어도, 마지막 방문 기록을 같이 지우면서 대상에서 빠지지 않는다", async () => {
    const a = await customer("가", "중단", "2026-12-01T00:00:00Z");
    await visit(a, "2022-05-01");
    await prov(a, "2022-05-01T01:00:00Z");
    const r = await purge((await seen()).targets);
    assert.deepEqual(r.body.customers, { deleted: 1, skipped: 0 });
    assert.deepEqual([r.body.deleted.provisions, r.body.deleted.visits], [1, 1]);
    assert.deepEqual(await left(), []);
    const log = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'records_purged'`)).rows;
    assert.equal(log.length, 1);
    assert.equal(log[0].data.customers, 1);
  });

  it("그사이 방문했거나 고쳤거나 새로 대상이 된 고객은 남기고, 남긴 수를 알린다", async () => {
    const a = await customer("가", "중단");
    const b = await customer("나", "중단");
    const d = await customer("라", "중단");
    const e = await customer("마", "중단");
    const f = await customer("바", "지원");
    const s = await seen();
    assert.equal(s.total, 4);
    // 나는 다시 지원으로, 라는 제외로(여전히 대상이지만 본 뒤 바뀜), 마는 방문, 바는 이제 막 중단(화면이 본 적 없음)
    await pool.query("UPDATE customers SET status = '지원', updated_at = clock_timestamp() WHERE id = $1", [b]);
    await pool.query("UPDATE customers SET status = '제외', updated_at = clock_timestamp() WHERE id = $1", [d]);
    await visit(e, "2026-12-16");
    await pool.query("UPDATE customers SET status = '중단', updated_at = clock_timestamp() WHERE id = $1", [f]);
    const r = await purge([...s.targets, s.targets[0]!]);
    assert.deepEqual(r.body.customers, { deleted: 1, skipped: 3 });
    assert.deepEqual(await left(), [b, d, e, f]);
    assert.ok(!(await left()).includes(a));
  });

  it("고객을 보내지 않으면(예전 화면) 기록만 지우고, 남은 대상은 알림에 남는다", async () => {
    const a = await customer("가", "중단");
    await pool.query(`INSERT INTO notifications(kind, detail) VALUES ('old_customers', '{"count": 9}')`);
    const r = await purge();
    assert.deepEqual(r.body.customers, { deleted: 0, skipped: 0 });
    assert.deepEqual(await left(), [a]);
    const open = (await pool.query("SELECT kind, detail FROM notifications WHERE resolved_at IS NULL")).rows;
    assert.deepEqual(open.map((n) => [n.kind, n.detail.customers]), [["old_records", 1]]);
  });

  it("지울 고객이 없다고 보고 정리하는 사이 새로 대상이 된 고객의 옛 방문은 남긴다", async () => {
    const a = await customer("가", "중단");
    await pool.query("UPDATE customers SET created_at = '2026-12-01'");
    await visit(a, "2022-05-01");
    assert.deepEqual((await purge([])).body.customers, { deleted: 0, skipped: 0 });
    assert.deepEqual((await seen()).targets.map((t: { id: number }) => t.id), [a]);
  });

  it("한 번에 다 못 지우면 남는 고객의 옛 방문은 남겨, 다음에도 대상으로 나온다", async () => {
    const a = await customer("가", "중단");
    const b = await customer("나", "중단");
    // 옮겨 온 고객처럼 등록일은 최근이라, 옛 방문이 없으면 대상이 아니다
    await pool.query("UPDATE customers SET created_at = '2026-12-01'");
    await visit(a, "2022-05-01");
    await visit(b, "2022-06-01");
    const s = await seen();
    assert.equal(s.more, 0);
    const mine = s.targets.filter((t: { id: number }) => t.id === a);
    const { id } = (await pool.query<{ id: number }>("SELECT id FROM users WHERE tailscale_login = 'manager@example.com'")).rows[0]!;
    const out = await purgeOldData(pool, "2023-12-16", mine, clock, { id, login: "manager@example.com" });
    assert.deepEqual(out.customers, { deleted: 1, skipped: 0 });
    assert.deepEqual(await left(), [b]);
    assert.deepEqual((await pool.query("SELECT customer_id FROM visits")).rows, [{ customer_id: b }]);
    assert.deepEqual((await seen()).targets.map((t: { id: number }) => t.id), [b]);
  });

  it("중간에 실패하면 기록도 고객도 하나도 지우지 않는다", async () => {
    const a = await customer("가", "중단");
    await visit(a, "2022-05-01");
    const { targets } = await seen();
    await pool.query(`CREATE FUNCTION stop_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'stop'; END $$`);
    await pool.query("CREATE TRIGGER stop_delete BEFORE DELETE ON customers FOR EACH ROW EXECUTE FUNCTION stop_delete()");
    try {
      assert.equal((await purge(targets)).status, 500);
    } finally {
      await pool.query("DROP TRIGGER stop_delete ON customers; DROP FUNCTION stop_delete()");
    }
    assert.deepEqual(await left(), [a]);
    assert.equal(await count("visits"), 1);
    assert.equal((await pool.query("SELECT 1 FROM audit_logs WHERE type = 'records_purged'")).rowCount, 0);
  });

  it("지우는 순간 들어오던 제공이 끝나기를 기다렸다가 그 고객은 남긴다", async () => {
    const a = await customer("가", "중단");
    const { targets } = await seen();
    // 창구의 제공처럼 고객 줄을 잡고 방문을 적는 중
    const c = await pool.connect();
    let done;
    try {
      await c.query("BEGIN");
      await c.query("SELECT id FROM customers WHERE id = $1 FOR UPDATE", [a]);
      await c.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-12-16', '26-27')", [a]);
      done = purge(targets).then((r) => r);
      for (let i = 0; i < 100; i++) {
        const w = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if (w.rowCount) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    assert.deepEqual((await done!).body.customers, { deleted: 0, skipped: 1 });
    assert.deepEqual(await left(), [a]);
  });

  it("값이 틀리면 400, 기준일이 바뀌었으면 409, 담당자는 403", async () => {
    const body = { cutoff: "2023-12-16", confirm: "DELETE-DATA" };
    assert.equal((await as(staff).post("/api/admin/cleanup/records", { ...body, customers: [{ id: 1, version: "x" }] })).status, 403);
    assert.equal((await as(manager).post("/api/admin/cleanup/records", { ...body, customers: [1] })).status, 400);
    const r = await as(manager).post("/api/admin/cleanup/records", { ...body, cutoff: "2023-12-15", customers: [{ id: 1, version: "x" }] });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "CUTOFF_CHANGED");
  });
});

describe("지울 것 자세히 보기(#45)", () => {
  const rows = async (kind: string, page = 1) => (await as(manager).get("/api/admin/cleanup/rows", { kind, page })).body;

  it("종류마다 실제 줄을 20개씩, 지우는 조건과 같게", async () => {
    await pool.query("DELETE FROM audit_logs");
    const c = await customer("가나다", "중단");
    await prov(c, "2023-12-15T14:00:00Z");
    await prov(c, "2023-12-10T01:00:00Z");
    await prov(await customer("최근"), "2026-12-15T14:00:00Z");
    await visit(c, "2023-12-15");
    await pool.query("INSERT INTO visits(legacy_customer_id, visit_date, period_key) VALUES ('legacy-1', '2020-01-01', '19-20')");
    await pool.query(
      `INSERT INTO approvals(type, requested_by, status, requested_at, decided_at, payload) VALUES
         ('customer_delete', 'staff@example.com', 'rejected', '2023-01-01', '2023-01-02', '{"name":"가짜"}'), ('customer_add', 'staff@example.com', 'pending', '2023-01-01', NULL, '{}')`,
    );
    await pool.query("INSERT INTO audit_logs(type, actor, created_at) VALUES ('user_updated', 'manager@example.com', '2023-01-01')");
    await pool.query("INSERT INTO login_events(user_id, at, providers) SELECT 1, '2020-01-01'::timestamptz + n * interval '1 day', '{google}' FROM generate_series(1, 25) n");
    await pool.query("INSERT INTO notifications(kind, detail, created_at, resolved_at) VALUES ('idle_device', '{}', '2020-01-01', '2020-01-02'), ('idle_device', '{}', '2020-01-01', NULL)");

    const cust = await rows("customers");
    assert.equal(cust.cutoff, "2023-12-16");
    assert.deepEqual(cust.rows, [{ id: c, name: "가나다", birth: "1950-01-02", status: "중단", region1: "", lastVisit: "2023-12-15", createdAt: "2020-01-01" }]);
    const p = await rows("provisions");
    assert.deepEqual(p.rows.map((x: { providedAt: string }) => x.providedAt), ["2023-12-15T14:00:00.000Z", "2023-12-10T01:00:00.000Z"]);
    assert.deepEqual(p.rows[0].items, [{ name: "쌀", quantity: 1 }]);
    assert.equal(p.rows[0].total, 1);
    assert.deepEqual((await rows("visits")).rows.map((v: { day: string; name: string | null; customerRef: string | null }) => [v.day, v.name, v.customerRef]), [
      ["2023-12-15", "가나다", String(c)],
      ["2020-01-01", null, "legacy-1"],
    ]);
    const a = await rows("approvals");
    assert.deepEqual(a.rows.map((x: { status: string; requestedByName: string }) => [x.status, x.requestedByName]), [["rejected", "사무 가"]]);
    assert.deepEqual((await rows("auditLogs")).rows.map((x: { type: string; actorName: string }) => [x.type, x.actorName]), [["user_updated", "관리 나"]]);
    const l1 = await rows("loginEvents");
    const l2 = await rows("loginEvents", 2);
    assert.deepEqual([l1.total, l1.rows.length, l2.rows.length], [25, 20, 5]);
    assert.equal(l1.rows[0].at, "2020-01-26T00:00:00.000Z");
    assert.equal((await rows("notifications")).total, 1);
    // 판에 보인 건수와 같다
    const counts = (await as(manager).get("/api/admin/cleanup/records")).body.counts;
    for (const k of ["provisions", "visits", "approvals", "auditLogs", "loginEvents", "notifications"]) assert.equal((await rows(k)).total, counts[k], k);
    assert.equal((await as(manager).get("/api/admin/cleanup/rows", { kind: "users" })).status, 400);
  });
});

describe("정리 알림 확인", () => {
  it("지울 기록·고객, 90일 넘게 안 쓴 기기를 한 번씩만 알린다", async () => {
    const c = await customer("가", "중단");
    await prov(c, "2020-01-01T00:00:00Z");
    // 메인 PC는 오래 안 써도 알리지 않는다.
    await pool.query("UPDATE devices SET last_used_at = '2026-09-01'");
    await pool.query("INSERT INTO devices(kind, name, status, public_key, key_id, last_used_at) VALUES ('shared', '창구 2번', 'active', 'k', 'k', '2026-09-01')");
    const first = await runRetentionChecks(pool, clock);
    assert.equal(first.oldCustomers, 1);
    assert.equal(first.idleDevices, 1);
    assert.ok(first.oldRecords >= 1);
    await runRetentionChecks(pool, clock);
    const open = (await pool.query("SELECT kind, detail FROM notifications WHERE resolved_at IS NULL ORDER BY id")).rows;
    // 오래된 비활성 고객은 따로 알리지 않고 3년 정리 알림에 수를 함께 적는다(#45)
    assert.deepEqual(open.map((n) => n.kind), ["old_records", "idle_device"]);
    assert.equal(open[0].detail.customers, 1);
    assert.deepEqual(Object.keys(open[1].detail).sort(), ["deviceId", "nodeName"]);
    // 기기를 다시 쓰면 그 알림은 닫힌다. 지울 것이 없어지면 정리 알림도 닫힌다(정리하지 않았으므로 확인한 사람은 없음).
    await pool.query("UPDATE devices SET last_used_at = now()");
    await pool.query("UPDATE customers SET status = '지원' WHERE id = $1", [c]);
    await runRetentionChecks(pool, clock);
    assert.equal((await pool.query("SELECT detail FROM notifications WHERE kind = 'old_records'")).rows[0].detail.customers, 0);
    await pool.query("DELETE FROM provisions");
    await runRetentionChecks(pool, clock);
    assert.equal((await pool.query("SELECT 1 FROM notifications WHERE kind = 'idle_device' AND resolved_at IS NULL")).rowCount, 0);
    assert.deepEqual((await pool.query("SELECT resolved_by FROM notifications WHERE kind = 'old_records'")).rows, [{ resolved_by: null }]);
  });

  it("예전 버전이 따로 남긴 비활성 고객 알림은 닫고, 고객만 있어도 정리 알림을 남긴다", async () => {
    await pool.query("DELETE FROM audit_logs");
    await customer("가", "중단");
    await pool.query(`INSERT INTO notifications(kind, detail) VALUES ('old_customers', '{"count": 1}')`);
    assert.deepEqual(await runRetentionChecks(pool, clock), { oldRecords: 0, oldCustomers: 1, idleDevices: 0 });
    const open = (await pool.query("SELECT kind, detail FROM notifications WHERE resolved_at IS NULL")).rows;
    assert.deepEqual(open.map((n) => [n.kind, n.detail.customers]), [["old_records", 1]]);
  });

  it("지울 것이 없으면 알림이 없다", async () => {
    await pool.query("DELETE FROM audit_logs");
    const r = await runRetentionChecks(pool, clock);
    assert.deepEqual(r, { oldRecords: 0, oldCustomers: 0, idleDevices: 0 });
    assert.equal(await count("notifications"), 0);
  });
});

describe("자동 백업 시각(#106)", () => {
  const PATH = "/api/admin/backup/schedule";
  const logged = async () => (await pool.query(`SELECT type, actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'backup_time_changed' ORDER BY id`)).rows;
  beforeEach(async () => {
    await pool.query("TRUNCATE backup_time, backup_runs");
    makeApp({ autoBackupAt: 120 });
  });

  it("화면에서 바꾸면 pos.env의 시각보다 먼저이고, 누가 무엇을 무엇으로 바꿨는지 남는다", async () => {
    assert.equal((await as(manager).get(PATH)).body.at, "02:00");
    await pool.query("INSERT INTO backup_runs(kind, started_at, ok, size) VALUES ('nightly', '2026-12-15T17:02:00Z', true, 100)");
    const r = await as(manager).put(PATH, { from: "02:00", at: "17:10" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.at, "17:10");
    // 지금은 16일 10:00 KST. 오늘 02:02에 했지만 반나절이 넘게 떨어져 있어 오늘 17:10에 또 한다.
    assert.equal(r.body.next, "2026-12-16T08:10:00.000Z");
    // 다시 켠 앱도, pos.env의 시각이 달라져도 화면에서 정한 것을 쓴다.
    makeApp({ autoBackupAt: 300 });
    assert.equal((await as(manager).get(PATH)).body.at, "17:10");
    assert.deepEqual(await logged(), [{ type: "backup_time_changed", actor: manager.login, data: { from: "02:00", to: "17:10" } }]);
    const logs = (await as(manager).get("/api/admin/audit-logs", { group: "data" })).body.logs;
    assert.deepEqual([logs[0].type, logs[0].group, logs[0].actorName], ["backup_time_changed", "data", "관리 나"]);
  });

  it("그사이 다른 책임자가 바꿨으면 막고, 동시에 바꾸면 하나만 된다", async () => {
    assert.equal((await as(manager).put(PATH, { from: "02:00", at: "17:10" })).status, 200);
    const late = await as(manager).put(PATH, { from: "02:00", at: "18:00" });
    assert.deepEqual([late.status, late.body.error], [409, "STALE"]);
    const both = await Promise.all(["19:00", "20:00"].map((at) => as(manager).put(PATH, { from: "17:10", at })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal((await as(manager).get(PATH)).body.at, both[0]!.status === 200 ? "19:00" : "20:00");
    assert.equal((await logged()).length, 2);
  });

  it("시각이 아닌 값과 바뀌지 않은 값은 400이고, 저장한 것은 그대로다", async () => {
    for (const at of ["24:00", "9:00", "17:60", "", " 17:10", "17:10:00", 1030, null, undefined, ["17:10"]]) {
      const r = await as(manager).put(PATH, { from: "02:00", at });
      assert.deepEqual([r.status, r.body.error], [400, "BAD_REQUEST"], JSON.stringify(at));
    }
    const same = await as(manager).put(PATH, { from: "02:00", at: "02:00" });
    assert.deepEqual([same.status, same.body.error], [400, "NO_CHANGES"]);
    assert.equal((await as(manager).get(PATH)).body.at, "02:00");
    assert.deepEqual(await logged(), []);
  });

  it("자동 백업이 없는 서버는 꺼져 있다고 하고 시각을 받지 않는다", async () => {
    makeApp();
    assert.deepEqual((await as(manager).get(PATH)).body, { at: null, state: "off", last: null, fail: null, missed: null });
    assert.equal((await as(manager).get("/api/dashboard")).body.autoBackup.state, "off");
    const r = await as(manager).put(PATH, { from: "02:00", at: "17:10" });
    assert.deepEqual([r.status, r.body.error], [503, "BACKUP_UNAVAILABLE"]);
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
      log = (await pool.query(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'backup_exported'`)).rows[0];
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
          { host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers: { "Content-Type": "application/json", Cookie: manager.cookie } },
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
    makeApp({ backupStallMs: 500 });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((res) => server.once("listening", res));
    try {
      const { port } = server.address() as { port: number };
      const complete = await new Promise<boolean>((resolve) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers: { "Content-Type": "application/json", Cookie: manager.cookie } },
          (res) => {
            res.resume();
            res.on("close", () => resolve(res.complete));
          },
        );
        // 컴퓨터가 바쁘면 머리글을 보내기 전에 끊길 수 있다. 끝까지 받지 못한 것은 같다.
        req.on("error", () => resolve(false));
        req.end(JSON.stringify({ password: "long enough" }));
      });
      assert.equal(complete, false);
      for (let i = 0; i < 300 && killed === 0; i++) await new Promise((res) => setTimeout(res, 10));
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
    // 아래의 다음 백업도 이 시간으로 본다. 느린 컴퓨터에서 멀쩡한 것까지 끊지 않을 만큼은 둔다.
    makeApp({ backupStallMs: 600 });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((res) => server.once("listening", res));
    try {
      const { port } = server.address() as { port: number };
      await new Promise<void>((resolve) => {
        const req = http.request(
          { host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers: { "Content-Type": "application/json", Cookie: manager.cookie } },
          (res) => {
            res.resume();
            res.on("close", () => resolve());
          },
        );
        req.on("error", () => resolve());
        req.end(JSON.stringify({ password: "long enough" }));
      });
      for (let i = 0; i < 300 && killed === 0; i++) await new Promise((res) => setTimeout(res, 10));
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
