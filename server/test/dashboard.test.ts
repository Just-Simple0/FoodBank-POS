import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { HolidayCalendar, recentBusinessDays } from "../src/holidays.js";
import { dayKey, kstDate, periodKey, quarterKey } from "../src/kst.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet } from "./helpers/fake.js";

// 고객·계정·상품은 모두 가짜다(지어낸 이름, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;
let clock: Date;
let holidays: Record<number, string[] | null>;
let staff: { ip: string; login: string };

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE notifications, audit_logs, approvals, devices, login_events, users, provision_exchanges, provision_items, provisions, visits,
              customers, products, category_policies RESTART IDENTITY CASCADE`,
  );
  net = new FakeTailnet();
  // 2026-12-16(수) 10:00 KST. 12-15(화)는 공휴일로 둔다.
  clock = new Date("2026-12-16T01:00:00Z");
  holidays = { 2026: ["2026-12-15"] };
  app = createApp({
    pool,
    whois: net,
    identityMode: "serve",
    maxDevicesPerUser: 3,
    logError: () => undefined,
    now: () => clock,
    holidays: async (y) => (y in holidays ? holidays[y]! : [`${y}-01-01`]),
  });
  staff = await makeUser("staff@example.com", "staff");
});

function get(u: { ip: string; login: string }, p: string) {
  return request(app).get(p).set("X-Forwarded-For", u.ip).set("Tailscale-User-Login", u.login);
}

async function makeUser(login: string, role: "staff" | "manager") {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Test', $2, 'active', now())", [login, role]);
  const ip = net.addDevice(login);
  const me = await get({ ip, login }, "/api/me");
  assert.equal(me.body.state, "ok");
  return { ip, login };
}

async function customer(name: string, status = "지원") {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO customers(name, status, birth) VALUES ($1, $2, '1950-01-02') RETURNING id", [name, status]);
  return rows[0]!.id;
}

/** 제공 기록과 그날 방문을 바로 넣는다. items: [이름, 수량]. */
async function prov(customerId: number, at: string, items: [string, number][]) {
  const d = new Date(at);
  const kd = kstDate(d);
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO provisions(customer_id, customer_name, customer_birth, total, provided_at, handled_by, lifelove, quarter_key)
     VALUES ($1, 'x', '1950-01-02', 0, $2, 'staff@example.com', false, $3) RETURNING id`,
    [customerId, d, quarterKey(kd)],
  );
  for (const [name, quantity] of items) {
    await pool.query("INSERT INTO provision_items(provision_id, name, category, price, quantity) VALUES ($1, $2, '', 1, $3)", [rows[0]!.id, name, quantity]);
  }
  await pool.query(
    `INSERT INTO visits(customer_id, visit_date, period_key, created_at, source) VALUES ($1, $2, $3, $4, 'app')
     ON CONFLICT (customer_id, visit_date) WHERE customer_id IS NOT NULL DO NOTHING`,
    [customerId, dayKey(kd), periodKey(kd), d],
  );
}

const TEN_DAYS = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-16"];

describe("대시보드", () => {
  it("최근 10영업일 방문 인원, 기준일·앞 영업일 비교, 많이 나간 품목 3개", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const c = await customer("사아자", "중단");
    // 기준일 12-16: 세 명(중단 고객도 센다). 쌀 3+2, 라면 2+1, 김 2, 미역 2
    await prov(a, "2026-12-16T00:30:00Z", [["쌀", 3], ["라면", 2]]);
    await prov(a, "2026-12-16T02:00:00Z", [["김", 2]]); // 같은 고객 같은 날 두 번: 방문은 한 번
    await prov(b, "2026-12-15T23:30:00Z", [["쌀", 2], ["미역", 2]]); // KST 12-16 08:30
    await prov(c, "2026-12-16T14:00:00Z", [["라면", 1]]); // KST 12-16 23:00
    // 12-15(공휴일)는 그래프에서 빠지고, 앞 영업일은 12-14
    await prov(b, "2026-12-15T03:00:00Z", [["쌀", 9]]);
    await prov(b, "2026-12-14T03:00:00Z", [["쌀", 4]]);
    // KST 12-17 0시는 다음 날
    await prov(c, "2026-12-16T15:00:00Z", [["쌀", 5]]);
    // 10영업일보다 앞
    await prov(a, "2026-12-01T03:00:00Z", [["쌀", 1]]);

    const r = await get(staff, "/api/dashboard");
    assert.equal(r.status, 200);
    assert.equal(r.body.refDay, "2026-12-16");
    assert.equal(r.body.prevDay, "2026-12-14");
    assert.equal(r.body.holidaysUnknown, false);
    assert.deepEqual(
      r.body.visits.map((v: { day: string }) => v.day),
      TEN_DAYS,
    );
    assert.deepEqual(r.body.visits.at(-1), { day: "2026-12-16", visitors: 3 });
    assert.deepEqual(r.body.visits.at(-2), { day: "2026-12-14", visitors: 1 });
    assert.deepEqual(r.body.visits[0], { day: "2026-12-02", visitors: 0 });
    assert.equal(r.body.visitors, 3);
    assert.equal(r.body.prevVisitors, 1);
    assert.equal(r.body.items, 12);
    assert.equal(r.body.prevItems, 4);
    // 수량이 같으면 이름 순(김 < 미역)
    assert.deepEqual(r.body.topItems, [
      { name: "쌀", qty: 5 },
      { name: "라면", qty: 3 },
      { name: "김", qty: 2 },
    ]);
  });

  it("오늘이 주말이면 바로 앞 영업일이 기준일", async () => {
    clock = new Date("2026-12-19T03:00:00Z"); // 토요일
    const a = await customer("가나다");
    await prov(a, "2026-12-18T03:00:00Z", [["쌀", 2]]);
    const r = await get(staff, "/api/dashboard");
    assert.equal(r.body.refDay, "2026-12-18");
    assert.equal(r.body.prevDay, "2026-12-17");
    assert.equal(r.body.visits.at(-1).day, "2026-12-18");
    assert.equal(r.body.visits.length, 10);
    assert.equal(r.body.items, 2);
  });

  it("제공이 없으면 0과 빈 목록", async () => {
    const r = await get(staff, "/api/dashboard");
    assert.equal(r.body.visitors, 0);
    assert.equal(r.body.items, 0);
    assert.equal(r.body.prevItems, 0);
    assert.deepEqual(r.body.topItems, []);
    assert.deepEqual(r.body.recentProducts, []);
    assert.ok(r.body.visits.every((v: { visitors: number }) => v.visitors === 0));
  });

  it("최근에 추가·수정된 상품 6개", async () => {
    for (let i = 1; i <= 8; i++) {
      await pool.query("INSERT INTO products(name, price, created_at, updated_at) VALUES ($1, 1, $2, $2)", [`상품${i}`, new Date(Date.UTC(2026, 11, i))]);
    }
    // 오래된 상품을 고치면 맨 앞으로
    await pool.query("UPDATE products SET updated_at = '2026-12-10T00:00:00Z' WHERE name = '상품1'");
    const r = await get(staff, "/api/dashboard");
    assert.deepEqual(
      r.body.recentProducts.map((p: { name: string }) => p.name),
      ["상품1", "상품8", "상품7", "상품6", "상품5", "상품4"],
    );
    assert.equal(r.body.recentProducts[0].updatedAt, "2026-12-10T00:00:00.000Z");
    assert.equal(typeof r.body.recentProducts[0].id, "number");
  });

  it("공휴일을 받지 못하면 알린다", async () => {
    holidays = { 2026: null };
    const r = await get(staff, "/api/dashboard");
    assert.equal(r.body.holidaysUnknown, true);
    // 12-15도 영업일로 본다
    assert.equal(r.body.prevDay, "2026-12-15");
  });

  it("승인·등록된 기기만", async () => {
    const r = await request(app).get("/api/dashboard").set("X-Forwarded-For", "100.64.9.9").set("Tailscale-User-Login", "nobody@example.com");
    assert.notEqual(r.status, 200);
    assert.equal(r.body.visits, undefined);
  });
});

describe("최근 영업일", () => {
  it("오래된 날부터, 60일 안에서만 찾는다", async () => {
    const cal = new HolidayCalendar(async () => ["2026-12-15"], () => clock);
    assert.deepEqual((await recentBusinessDays(cal, "2026-12-16", 10)).days, TEN_DAYS);
    // 모든 날이 쉬는 날이면 60일만 보고 빈 목록
    const allOff = new HolidayCalendar(async (y) => Array.from({ length: 366 }, (_, i) => new Date(Date.UTC(y, 0, 1 + i)).toISOString().slice(0, 10)).filter((d) => d.startsWith(`${y}`)), () => clock);
    assert.deepEqual(await recentBusinessDays(allOff, "2026-12-16", 10), { days: [], fallback: false });
  });
});
