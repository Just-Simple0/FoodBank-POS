import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { countOldRecords, cutoffDay, purgeOldData } from "../src/retention.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet, PEER_HEADER, peerFromHeader } from "./helpers/fake.js";

// 고객·계정·상품은 모두 가짜다(지어낸 이름, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;
type User = { id: number; ip: string; login: string };
let staff: User;
let other: User;
let manager: User;
// 2026-12-18(금) 10:00 KST
const NOW = new Date("2026-12-18T01:00:00Z");

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE today_settings, backup_runs, notifications, audit_logs, approvals, devices, login_events, users, provision_exchanges, provision_items, provisions, visits,
              customers, products, category_policies RESTART IDENTITY CASCADE`,
  );
  net = new FakeTailnet();
  app = createApp({
    pool,
    whois: net,
    remoteAddressOf: peerFromHeader,
    maxDevicesPerUser: 3,
    logError: () => undefined,
    now: () => NOW,
    holidays: async (y) => [`${y}-01-01`],
  });
  staff = await makeUser("staff@example.com", "이담당", "staff");
  other = await makeUser("other@example.com", "정다솜", "staff");
  manager = await makeUser("manager@example.com", "박책임", "manager");
});

async function makeUser(login: string, name: string, role: "staff" | "manager"): Promise<User> {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now()) RETURNING id",
    [login, name, role],
  );
  const ip = net.addDevice(login);
  const me = await request(app).get("/api/me").set(PEER_HEADER, ip);
  assert.equal(me.body.state, "ok");
  return { id: rows[0]!.id, ip, login };
}

const as = (u: User) => ({
  get: (p: string) => request(app).get(p).set(PEER_HEADER, u.ip),
  post: (p: string, body: object = {}) => request(app).post(p).set(PEER_HEADER, u.ip).send(body),
  put: (p: string, body: object = {}) => request(app).put(p).set(PEER_HEADER, u.ip).send(body),
});
const today = async (u: User) => {
  const r = await as(u).get("/api/dashboard");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const notices = async (u: User) => (await as(u).get("/api/me/notifications")).body;

async function customer(name: string, over: { status?: string; created?: string } = {}) {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO customers(name, status, birth, created_at) VALUES ($1, $2, '1950-01-02', $3) RETURNING id", [
    name,
    over.status ?? "지원",
    over.created ?? "2026-12-01T00:00:00Z",
  ]);
  return rows[0]!.id;
}
async function product(name: string) {
  const { rows } = await pool.query<{ id: number; version: string }>("INSERT INTO products(name, price) VALUES ($1, 1) RETURNING id, updated_at::text AS version", [name]);
  return rows[0]!;
}
/** 요청을 바로 넣는다(시각을 정하려고). */
async function ask(u: User, type: string, at: string, payload: object = {}, targetId: number | null = null) {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO approvals(type, target_id, payload, requested_by, requested_at) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
    type,
    targetId === null ? null : String(targetId),
    JSON.stringify(payload),
    u.login,
    at,
  ]);
  return rows[0]!.id;
}
const add = (name: string) => ({ customer: { name, birth: "1951-02-03", phonePrimary: "01000000001" } });

describe("승인·거부 알림(#47)", () => {
  it("거부하면 요청한 담당자에게만 알림 하나. 다른 담당자와 책임자 알림에는 섞이지 않는다", async () => {
    const id = await customer("노은별");
    const version = (await as(staff).get(`/api/customers/${id}`)).body.customer.version;
    const req = await as(staff).post(`/api/customers/${id}/delete`, { version });
    assert.equal(req.status, 202, JSON.stringify(req.body));
    const aid = req.body.approval.id;
    assert.deepEqual(await notices(staff), { count: 0, recent: [] });

    assert.equal((await as(manager).post(`/api/admin/approvals/${aid}/reject`, { note: "아직 오세요" })).status, 200);
    const mine = await notices(staff);
    assert.equal(mine.count, 1);
    const { id: nid, createdAt, ...rest } = mine.recent[0];
    assert.ok(nid && createdAt);
    assert.deepEqual(rest, { approvalId: aid, result: "rejected", type: "customer_delete", hasNote: true, target: "노은별", targetHidden: false, rowCount: null });
    // 알림 자체에는 이름도 사유도 없다
    assert.deepEqual((await pool.query("SELECT detail FROM notifications WHERE user_id IS NOT NULL")).rows, [{ detail: { approvalId: aid, type: "customer_delete", hasNote: true } }]);

    assert.equal((await notices(other)).count, 0);
    assert.deepEqual((await as(manager).get("/api/admin/notifications?open=1")).body.notifications, []);
    assert.ok((await as(manager).get("/api/admin/notifications")).body.notifications.every((n: { kind: string }) => n.kind === "pending_approval"));
    assert.equal((await as(manager).get("/api/admin/summary")).body.openNotifications, 0);
    assert.equal((await today(manager)).notices.count, 0);
    // 책임자가 번호를 알아도 확인 처리할 수 없다
    assert.equal((await as(manager).post(`/api/admin/notifications/${nid}/resolve`)).status, 404);
    // 다시 거부해도(이미 처리됨) 알림이 늘지 않는다
    assert.equal((await as(manager).post(`/api/admin/approvals/${aid}/reject`)).status, 409);
    assert.equal((await notices(staff)).count, 1);
  });

  it("승인해도 알림이 가고, 자기 요청을 열면 확인된다. 남의 요청·없는 요청은 404", async () => {
    const p = await product("두유");
    const q = await product("라면");
    const a = (await as(staff).post(`/api/products/${p.id}/delete`, { version: p.version })).body.approval.id;
    const b = (await as(staff).post(`/api/products/${q.id}/delete`, { version: q.version })).body.approval.id;
    for (const x of [a, b]) assert.equal((await as(manager).post(`/api/admin/approvals/${x}/approve`)).status, 200);
    const mine = await notices(staff);
    assert.equal(mine.count, 2);
    assert.deepEqual(mine.recent.map((n: { target: string; result: string }) => [n.target, n.result]), [["라면", "approved"], ["두유", "approved"]]);

    assert.equal((await as(other).post(`/api/me/approvals/${a}/seen`)).status, 404);
    assert.equal((await as(manager).post(`/api/me/approvals/${a}/seen`)).status, 404);
    assert.equal((await as(staff).post("/api/me/approvals/9999/seen")).status, 404);
    assert.equal((await notices(staff)).count, 2);
    const seen = await as(staff).post(`/api/me/approvals/${a}/seen`);
    assert.equal(seen.status, 204);
    assert.deepEqual((await notices(staff)).recent.map((n: { approvalId: number }) => n.approvalId), [b]);
    // 다시 열어도, 알림이 없는 요청을 열어도 그대로 204
    assert.equal((await as(staff).post(`/api/me/approvals/${a}/seen`)).status, 204);
    assert.deepEqual((await pool.query("SELECT resolved_by FROM notifications WHERE user_id IS NOT NULL AND resolved_at IS NOT NULL")).rows, [{ resolved_by: staff.id }]);
  });

  it("최근 100건보다 오래된 요청도 결과를 확인하기 전에는 내 요청 목록에 있다", async () => {
    const old = await ask(staff, "customer_add", "2026-10-01T01:00:00Z", add("문가을"));
    await pool.query(
      `INSERT INTO approvals(type, payload, requested_by, requested_at, status)
       SELECT 'customer_add', $1, $2, '2026-12-01T01:00:00Z'::timestamptz + n * interval '1 minute', 'cancelled' FROM generate_series(1, 100) n`,
      [JSON.stringify(add("정하린")), staff.login],
    );
    const ids = async () => (await as(staff).get("/api/me/approvals")).body.approvals.map((a: { id: number }) => a.id) as number[];
    assert.equal((await ids()).length, 100);
    assert.equal((await as(manager).post(`/api/admin/approvals/${old}/reject`)).status, 200);
    assert.equal((await ids()).at(-1), old);
    assert.equal((await as(staff).post(`/api/me/approvals/${old}/seen`)).status, 204);
    assert.equal((await ids()).includes(old), false);
    // 열어 둔 판은 그 요청만 따로 읽는다. 남의 요청은 없는 것처럼
    const one = await as(staff).get(`/api/me/approvals/${old}`);
    assert.deepEqual([one.status, one.body.approval.status], [200, "rejected"]);
    assert.equal((await as(other).get(`/api/me/approvals/${old}`)).status, 404);
  });

  it("스스로 취소하면 알림이 없고, 승인이 실패해도 남지 않는다. 기다리는 요청을 열어도 책임자 알림은 그대로", async () => {
    const p = await product("두유");
    const first = (await as(staff).post(`/api/products/${p.id}/delete`, { version: p.version })).body.approval.id;
    assert.equal((await as(staff).post(`/api/me/approvals/${first}/seen`)).status, 204);
    assert.equal((await as(manager).get("/api/admin/summary")).body.openNotifications, 1);
    assert.equal((await as(staff).post(`/api/me/approvals/${first}/cancel`)).status, 200);
    const second = (await as(staff).post(`/api/products/${p.id}/delete`, { version: p.version })).body.approval.id;
    await pool.query("UPDATE products SET updated_at = now() + interval '1 second' WHERE id = $1", [p.id]);
    assert.equal((await as(manager).post(`/api/admin/approvals/${second}/approve`)).body.error, "STALE");
    assert.equal((await notices(staff)).count, 0);
  });

  it("책임자가 상품을 직접 지워 저절로 거절된 요청도 알림 하나", async () => {
    const p = await product("두유");
    const a = (await as(staff).post(`/api/products/${p.id}/delete`, { version: p.version })).body.approval.id;
    assert.equal((await as(manager).post(`/api/products/${p.id}/delete`, { version: p.version })).status, 200);
    const mine = await notices(staff);
    assert.equal(mine.count, 1);
    assert.deepEqual([mine.recent[0].approvalId, mine.recent[0].result, mine.recent[0].hasNote], [a, "rejected", true]);
  });

  it("담당자였던 책임자가 자기 요청을 스스로 처리하면 알림을 만들지 않는다", async () => {
    const id = await ask(manager, "customer_add", "2026-12-18T00:00:00Z", add("가나다"));
    assert.equal((await as(manager).post(`/api/admin/approvals/${id}/reject`)).status, 200);
    assert.equal((await notices(manager)).count, 0);
  });

  it("지금 볼 수 없는 고객의 이름은 싣지 않는다", async () => {
    const id = await customer("한여름", { status: "중단" });
    const a = await ask(staff, "customer_update", "2026-12-18T00:00:00Z", {}, id);
    assert.equal((await as(manager).post(`/api/admin/approvals/${a}/reject`)).status, 200);
    const n = (await notices(staff)).recent[0];
    assert.deepEqual([n.target, n.targetHidden, n.hasNote], [null, true, false]);
  });

  it("받는 사람은 직원 알림에만 있고, 3년 지난 소식은 확인하지 않았어도 정리된다", async () => {
    await assert.rejects(pool.query("INSERT INTO notifications(kind) VALUES ('request_approved')"));
    await assert.rejects(pool.query("INSERT INTO notifications(kind, user_id) VALUES ('pin_locked', $1)", [staff.id]));
    await pool.query("INSERT INTO notifications(kind, user_id, detail, created_at) VALUES ('request_approved', $1, '{\"approvalId\":1}', '2020-01-01'), ('request_approved', $1, '{\"approvalId\":2}', '2026-12-01')", [staff.id]);
    await pool.query("INSERT INTO notifications(kind, created_at) VALUES ('pin_locked', '2020-01-01')");
    const day = cutoffDay(NOW);
    assert.equal((await countOldRecords(pool, day)).notifications, 1);
    await purgeOldData(pool, day, [], NOW, { id: manager.id, login: manager.login });
    assert.deepEqual((await pool.query("SELECT kind, user_id FROM notifications ORDER BY id")).rows, [
      { kind: "request_approved", user_id: staff.id },
      { kind: "pin_locked", user_id: null },
    ]);
  });
});

describe("요청 카드와 알림 카드(#48)", () => {
  it("책임자는 모든 요청 가운데 가장 오래 기다린 세 건, 담당자는 자기 요청만", async () => {
    const c = await customer("유바다");
    await ask(other, "customer_delete", "2026-12-17T05:00:00Z", { name: "유바다" }, c);
    await ask(staff, "provision_update", "2026-12-17T06:00:00Z", { summary: { customerName: "박구름", providedAt: "2026-12-16T01:00:00Z" } });
    await ask(staff, "customer_bulk_upload", "2026-12-17T07:00:00Z", { rows: [{}, {}] });
    await ask(other, "customer_add", "2026-12-17T08:00:00Z", add("문가을"));
    const done = await ask(staff, "customer_add", "2026-12-16T00:00:00Z", add("가나다"));
    await pool.query("UPDATE approvals SET status = 'approved' WHERE id = $1", [done]);

    const m = (await today(manager)).requests;
    assert.equal(m.count, 4);
    assert.deepEqual(
      m.oldest.map((x: Record<string, unknown>) => [x.type, x.requestedBy, x.target, x.rowCount, x.more]),
      [
        ["customer_delete", "정다솜", "유바다", null, 0],
        ["provision_update", "이담당", "박구름", null, 0],
        ["customer_bulk_upload", "이담당", null, 2, 0],
      ],
    );
    const s = await today(staff);
    assert.equal(s.requests.count, 2);
    assert.deepEqual(s.requests.oldest.map((x: { type: string }) => x.type), ["provision_update", "customer_bulk_upload"]);
    assert.equal(JSON.stringify(s).includes("유바다") || JSON.stringify(s).includes("문가을"), false, "남의 요청 내용은 오지 않는다");
    // 요청 내용(전화번호 등)은 카드에 싣지 않는다
    assert.equal(JSON.stringify(m).includes("01000000001"), false);
    // 책임자만의 카드 내용
    assert.equal(s.notices, undefined);
    assert.equal(s.backup, undefined);
  });

  it("담당자가 이어서 보낸 고객 등록은 한 줄로 묶는다", async () => {
    await ask(staff, "customer_add", "2026-12-18T05:20:00Z", add("문가을"));
    await ask(staff, "customer_add", "2026-12-18T05:25:00Z", add("정하린"));
    await ask(staff, "customer_add", "2026-12-18T05:34:00Z", add("백시온"));
    await ask(staff, "provision_update", "2026-12-18T06:58:00Z", { summary: { customerName: "박구름" } });
    await ask(staff, "customer_add", "2026-12-18T07:05:00Z", add("한여름"));
    await ask(staff, "customer_add", "2026-12-18T09:05:00Z", add("표나래"));
    const r = (await today(staff)).requests;
    assert.equal(r.count, 6);
    assert.deepEqual(r.oldest.map((x: { target: string; more: number }) => [x.target, x.more]), [["문가을", 2], ["박구름", 0], ["한여름", 0]]);
    // 책임자는 하나씩 처리하므로 묶지 않는다
    assert.deepEqual((await today(manager)).requests.oldest.map((x: { target: string }) => x.target), ["문가을", "정하린", "백시온"]);
  });

  it("이어 보낸 고객 등록이 아주 많아도 남은 수와 그 뒤의 요청이 맞다", async () => {
    await pool.query(
      `INSERT INTO approvals(type, payload, requested_by, requested_at)
       SELECT 'customer_add', $1, $2, '2026-12-18T01:00:00Z'::timestamptz + n * interval '1 second' FROM generate_series(1, 250) n`,
      [JSON.stringify(add("문가을")), staff.login],
    );
    await ask(staff, "provision_update", "2026-12-18T06:58:00Z", { summary: { customerName: "박구름" } });
    const r = (await today(staff)).requests;
    assert.equal(r.count, 251);
    assert.deepEqual(r.oldest.map((x: { target: string; more: number }) => [x.target, x.more]), [["문가을", 249], ["박구름", 0]]);
  });

  it("알림 카드에는 확인 안 한 수와 최근 두 건, 계정 이름", async () => {
    await pool.query(
      `INSERT INTO notifications(kind, detail, created_at, resolved_at) VALUES
        ('pin_locked', $1, '2026-12-18T00:00:00Z', NULL), ('idle_device', $2, '2026-12-17T00:00:00Z', NULL),
        ('update_available', '{"version":"9.9.9"}', '2026-12-16T00:00:00Z', NULL), ('pin_locked', $1, '2026-12-18T00:30:00Z', now())`,
      [JSON.stringify({ user_id: other.id }), JSON.stringify({ userId: staff.id, nodeName: "pc-1" })],
    );
    const n = (await today(manager)).notices;
    assert.equal(n.count, 3);
    assert.deepEqual(n.recent.map((x: { kind: string; who: string }) => [x.kind, x.who]), [["pin_locked", "정다솜"], ["idle_device", "이담당"]]);
  });

  it("지난밤 자동 백업 결과. 끝나지 않은 시도와 다른 백업은 보지 않는다", async () => {
    assert.equal((await today(manager)).backup, null);
    await pool.query(
      `INSERT INTO backup_runs(kind, started_at, ok, size, reason) VALUES
        ('nightly', '2026-12-16T17:00:00Z', true, 100, NULL), ('nightly', '2026-12-17T17:00:00Z', false, NULL, 'folder_missing'),
        ('nightly', '2026-12-18T00:00:00Z', NULL, NULL, NULL), ('update', '2026-12-18T00:30:00Z', true, 5, NULL)`,
    );
    assert.deepEqual((await today(manager)).backup, { at: "2026-12-17T17:00:00.000Z", ok: false, size: null, reason: "folder_missing", lastNight: true });
    await pool.query("DELETE FROM backup_runs WHERE ok = false");
    assert.deepEqual((await today(manager)).backup, { at: "2026-12-16T17:00:00.000Z", ok: true, size: 100, reason: null, lastNight: false });
  });
});

describe("오늘 설정(#49)", () => {
  const DEF = ["visit", "give", "req", "recent", "exp", "noti"];

  it("처음엔 기본 배치에 모두 꺼짐. 직원마다 따로 저장되고, 준 것만 바뀐다", async () => {
    let d = await today(staff);
    assert.deepEqual(d.settings, { order: DEF, extras: [] });
    assert.deepEqual(d.extras, {});
    const order = ["noti", "give", "req", "recent", "exp", "visit"];
    const saved = await as(staff).put("/api/me/today", { order });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.settings, { order, extras: [] });
    assert.deepEqual((await as(staff).put("/api/me/today", { extras: ["life", "month"] })).body.settings, { order, extras: ["life", "month"] });
    d = await today(staff);
    assert.deepEqual(d.settings, { order, extras: ["life", "month"] });
    assert.deepEqual(Object.keys(d.extras).sort(), ["life", "month"], "켠 카드만 센다");
    assert.deepEqual((await today(other)).settings, { order: DEF, extras: [] });
    // 처음 자리로
    assert.deepEqual((await as(staff).put("/api/me/today", { order: DEF, extras: [] })).body.settings, { order: DEF, extras: [] });
  });

  it("모르는 카드·겹친 카드·빠진 카드·빈 요청은 받지 않는다", async () => {
    for (const body of [{}, { order: DEF.slice(1) }, { order: [...DEF.slice(1), "give"] }, { order: [...DEF.slice(1), "x"] }, { extras: ["month", "month"] }, { extras: ["visit"] }]) {
      assert.equal((await as(staff).put("/api/me/today", body)).status, 400, JSON.stringify(body));
    }
    // 옛 판에서 저장한 배치에 모르는 카드가 있거나 새 카드가 빠져 있어도 열린다
    await pool.query("INSERT INTO today_settings(user_id, card_order, extras) VALUES ($1, '{noti,gone,visit}', '{gone,idle}')", [staff.id]);
    assert.deepEqual((await today(staff)).settings, { order: ["noti", "visit", "give", "req", "recent", "exp"], extras: ["idle"] });
  });

  it("이번 달 방문은 기록 탭의 월간 카드와 같고, 생명사랑은 이번 분기에 받은 고객 수", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    await customer("사아자", { status: "중단" });
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-12-01', '26-27'), ($2, '2026-12-18', '26-27'), ($1, '2026-11-30', '26-27')", [a, b]);
    const life = (cid: number | null, q: string, on = true, legacy: string | null = null) =>
      pool.query("INSERT INTO provisions(customer_id, legacy_customer_id, total, provided_at, lifelove, quarter_key) VALUES ($1, $4, 1, '2026-12-18T00:00:00Z', $3, $2)", [cid, q, on, legacy]);
    await life(a, "2026-Q4");
    await life(a, "2026-Q4");
    await life(null, "2026-Q4", true, "old-1");
    await life(null, "2026-Q4");
    await life(b, "2026-Q3");
    await life(b, "2026-Q4", false);
    await as(staff).put("/api/me/today", { extras: ["month", "life"] });
    const { extras } = await today(staff);
    assert.deepEqual(extras.month, { month: "2026-12", visitors: 2, supportCustomers: 2 });
    assert.deepEqual(extras.life, { quarter: "2026-Q4", customers: 3 });
    const ov = (await as(staff).get("/api/stats/overview")).body;
    assert.deepEqual([ov.month.visitors, ov.supportCustomers], [extras.month.visitors, extras.month.supportCustomers]);
  });

  it("오래 안 온 지원 고객: 마지막 방문(없으면 등록일)이 3개월을 넘은 지원 고객만", async () => {
    const old = { created: "2025-01-01T00:00:00Z" };
    const a = await customer("강하늬", old);
    const b = await customer("노은별", old);
    const c = await customer("표나래", old);
    const d = await customer("한여름", old);
    await customer("등록만", { created: "2026-06-01T00:00:00Z" });
    await customer("새로온", { created: "2026-12-01T00:00:00Z" });
    await customer("중단된", { ...old, status: "중단" });
    const visit = (id: number, day: string) => pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, $2, '26-27')", [id, day]);
    await visit(a, "2026-03-01");
    await visit(b, "2026-04-01");
    await visit(c, "2026-09-17"); // 3개월에서 하루 넘음
    await visit(d, "2026-09-18"); // 꼭 3개월: 넘지 않음
    await as(staff).put("/api/me/today", { extras: ["idle"] });
    assert.deepEqual((await today(staff)).extras.idle, { count: 4, names: ["강하늬", "노은별", "등록만"] });
  });
});
