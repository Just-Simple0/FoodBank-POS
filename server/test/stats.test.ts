import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { deleteCustomer } from "../src/customer-store.js";
import { readSnapshot } from "../src/db.js";
import type { Pool } from "../src/db.js";
import { businessDays, HolidayCalendar, nagerHolidays } from "../src/holidays.js";
import { dayKey, kstDate, periodKey, quarterKey } from "../src/kst.js";
import { AUDIT_DATA, createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 고객·계정은 모두 가짜다(지어낸 이름, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let clock: Date;
let holidays: Record<number, string[] | null>;
let staff: { cookie: string; login: string };
let manager: { cookie: string; login: string };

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
  // 2026-12-16(수) 10:00 KST
  clock = new Date("2026-12-16T01:00:00Z");
  holidays = { 2026: ["2026-12-15"] };
  app = createApp({
    pool,
    origin: "local",
    logError: () => undefined,
    now: () => clock,
    holidays: async (y) => (y in holidays ? holidays[y]! : [`${y}-01-01`]),
  });
  staff = await makeUser("staff@example.com", "staff");
  manager = await makeUser("manager@example.com", "manager");
});

function as(u: { cookie: string }) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("Cookie", u.cookie);
  return {
    get: (p: string, q: object = {}) => wrap(agent.get(p)).query(q),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body?: object) => wrap(agent.patch(p)).send(body ?? {}),
  };
}

async function addUser(login: string, name: string, opts: { status?: string } = {}) {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ($1, $2, 'staff', $3)", [login, name, opts.status ?? "active"]);
}

async function makeUser(login: string, role: "staff" | "manager") {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Test', $2, 'active', now())", [login, role]);
  const cookie = await signIn(pool, login);
  const me = await as({ cookie }).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { cookie, login };
}

async function customer(name: string, opts: { status?: string; birth?: string | null; gender?: string; userType?: string; category?: string } = {}) {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO customers(name, status, birth, gender, user_type, category) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
    [name, opts.status ?? "지원", opts.birth === undefined ? "1950-01-02" : opts.birth, opts.gender ?? null, opts.userType ?? "", opts.category ?? ""],
  );
  return rows[0]!.id;
}

/** 제공 기록을 바로 넣는다(등록 규칙은 provision.test.ts에서 본다). 방문 기록도 함께. */
async function prov(
  customerId: number,
  at: string,
  items: [string, number, number][] = [["쌀", 1, 1]],
  opts: { lifelove?: boolean; handledBy?: string; visit?: boolean } = {},
) {
  const c = (await pool.query<{ name: string; birth: string | null }>("SELECT name, birth FROM customers WHERE id = $1", [customerId])).rows[0]!;
  const d = new Date(at);
  const kd = kstDate(d);
  const total = items.reduce((s, [, p, q]) => s + p * q, 0);
  const { rows } = await pool.query<{ id: number }>(
    `INSERT INTO provisions(customer_id, customer_name, customer_birth, total, provided_at, handled_by, lifelove, quarter_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [customerId, c.name, c.birth, total, d, opts.handledBy ?? "staff@example.com", opts.lifelove ?? false, quarterKey(kd)],
  );
  const id = rows[0]!.id;
  for (const [name, price, quantity] of items) {
    await pool.query("INSERT INTO provision_items(provision_id, name, category, price, quantity) VALUES ($1, $2, '', $3, $4)", [id, name, price, quantity]);
  }
  if (opts.visit !== false) {
    await pool.query(
      `INSERT INTO visits(customer_id, visit_date, period_key, created_at, source) VALUES ($1, $2, $3, $4, 'app')
       ON CONFLICT (customer_id, visit_date) WHERE customer_id IS NOT NULL DO NOTHING`,
      [customerId, dayKey(kd), periodKey(kd), d],
    );
  }
  return id;
}

const version = async (id: number) => (await pool.query<{ version: number }>("SELECT version FROM provisions WHERE id = $1", [id])).rows[0]!.version;
const visitDays = async (customerId: number) =>
  (await pool.query<{ d: string }>("SELECT visit_date::text AS d FROM visits WHERE customer_id = $1 ORDER BY 1", [customerId])).rows.map((r) => r.d);

describe("영업일", () => {
  it("주말·근로자의 날·공휴일을 건너뛴다", async () => {
    const cal = new HolidayCalendar(async () => ["2026-12-25"], () => clock);
    assert.deepEqual(await businessDays(cal, "2026-12-16"), { refDay: "2026-12-16", prevDay: "2026-12-15", fallback: false });
    // 토요일 → 금요일, 그 앞은 목요일
    assert.deepEqual(await businessDays(cal, "2026-12-19"), { refDay: "2026-12-18", prevDay: "2026-12-17", fallback: false });
    // 월요일의 앞 영업일은 지난 금요일
    assert.equal((await businessDays(cal, "2026-12-21")).prevDay, "2026-12-18");
    // 성탄절(금) → 목요일
    assert.equal((await businessDays(cal, "2026-12-25")).refDay, "2026-12-24");
    // 5월 1일은 받은 목록에 없어도 쉰다
    assert.equal((await businessDays(cal, "2026-05-01")).refDay, "2026-04-30");
  });

  it("공휴일을 받지 못하면 전에 받은 것을, 그것도 없으면 근로자의 날만 빼고 알린다", async () => {
    let list: string[] | null = null;
    let calls = 0;
    let t = new Date("2026-01-01T00:00:00Z");
    const cal = new HolidayCalendar(async () => (calls++, list), () => t);
    assert.deepEqual(await businessDays(cal, "2026-03-02"), { refDay: "2026-03-02", prevDay: "2026-02-27", fallback: true });
    assert.equal(calls, 1, "한 번 계산할 때 해마다 한 번만 묻는다");
    await businessDays(cal, "2026-03-02");
    assert.equal(calls, 1, "받지 못한 것도 1시간은 다시 받으러 가지 않는다");
    list = ["2026-03-02"];
    t = new Date("2026-01-01T01:00:01Z");
    assert.equal((await businessDays(cal, "2026-03-02")).refDay, "2026-02-27", "1시간 뒤 다시 받는다");
    const before = calls;
    await cal.year(2026);
    assert.equal(calls, before, "30일 안에는 다시 받지 않는다");

    // 30일이 지나면 전 목록을 바로 쓰고 뒤에서 새로 받는다. 받지 못해도 전 목록을 1시간 더 쓴다.
    t = new Date("2026-02-15T00:00:00Z");
    list = null;
    const y = await cal.year(2026);
    assert.equal(y.origin, "cache");
    assert.ok(y.days.has("2026-03-02"), "받지 못하면 전에 받은 목록을 쓴다");
    await new Promise((r) => setImmediate(r));
    const after = calls;
    assert.equal(after, before + 1);
    await cal.year(2026);
    assert.equal(calls, after);
  });

  it("바깥 서버가 늦어도 기한 지난 목록이 있으면 기다리지 않는다", async () => {
    let t = new Date("2026-01-01T00:00:00Z");
    let slow = false;
    const cal = new HolidayCalendar(
      (year) => (slow ? new Promise<string[] | null>(() => {}) : Promise.resolve([`${year}-12-25`])),
      () => t,
    );
    await cal.year(2026);
    slow = true;
    t = new Date("2026-03-01T00:00:00Z");
    const y = await cal.year(2026);
    assert.ok(y.days.has("2026-12-25"));
  });

  it("빈 공휴일 목록은 받지 못한 것으로 보고, 전에 받은 목록이나 기본값을 쓴다", async () => {
    let list: string[] | null = [];
    let t = new Date("2026-01-01T00:00:00Z");
    const cal = new HolidayCalendar(async () => list, () => t);
    const first = await cal.year(2026);
    assert.equal(first.origin, "fallback", "빈 목록을 정상으로 기억하지 않는다");
    assert.deepEqual(await businessDays(cal, "2026-03-02"), { refDay: "2026-03-02", prevDay: "2026-02-27", fallback: true });
    list = ["2026-03-02"];
    t = new Date("2026-01-01T01:00:01Z");
    assert.equal((await cal.year(2026)).origin, "api");
    // 30일 뒤 빈 목록이 와도 전에 받은 목록을 지킨다.
    list = [];
    t = new Date("2026-02-15T00:00:00Z");
    await cal.year(2026);
    await new Promise((r) => setImmediate(r));
    const y = await cal.year(2026);
    assert.equal(y.origin, "cache");
    assert.ok(y.days.has("2026-03-02"));
  });

  it("공개 API 응답에서 그해 날짜만 받고, 오류면 null", async () => {
    const ok = nagerHolidays((async (url: string) => {
      assert.equal(url, "https://date.nager.at/api/v3/PublicHolidays/2026/KR");
      return new Response(JSON.stringify([{ date: "2026-01-01" }, { date: "2025-12-31" }, { date: "bad" }, {}]), { status: 200 });
    }) as typeof fetch);
    assert.deepEqual(await ok(2026), ["2026-01-01"]);
    const empty = nagerHolidays((async () => new Response(JSON.stringify([{ date: "2025-12-31" }]), { status: 200 })) as typeof fetch);
    assert.equal(await empty(2026), null, "그해 날짜가 하나도 없으면 받지 못한 것");
    assert.equal(await nagerHolidays((async () => new Response("x", { status: 500 })) as typeof fetch)(2026), null);
    assert.equal(await nagerHolidays((async () => { throw new Error("offline"); }) as typeof fetch)(2026), null);
  });
});

describe("통계 숫자", () => {
  it("기준일·앞 영업일의 방문 인원과 제공 수량, 그 달 방문 인원과 지원 고객 수", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    await customer("사아자", { status: "중단" });
    // 기준일 12-16: 두 명, 수량 3+2(한 명은 같은 날 두 번)
    await prov(a, "2026-12-16T00:30:00Z", [["쌀", 1, 3]]);
    await prov(a, "2026-12-16T02:00:00Z", [["라면", 1, 1]]);
    await prov(b, "2026-12-15T23:30:00Z", [["김", 1, 1]]); // KST 12-16 08:30
    // 12-15는 공휴일이라 앞 영업일은 12-14
    await prov(b, "2026-12-14T03:00:00Z", [["쌀", 1, 4]]);
    // 지난달
    await prov(a, "2026-11-30T03:00:00Z");
    const r = await as(staff).get("/api/stats/overview");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {
      refDay: "2026-12-16",
      prevDay: "2026-12-14",
      holidaysUnknown: false,
      daily: { visitors: 2, prevVisitors: 1, items: 5, prevItems: 4 },
      month: { month: "2026-12", visitors: 3 },
      supportCustomers: 2,
    });
  });

  it("월별 일일 방문은 그 달 모든 날짜와 합계", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    await prov(a, "2026-11-03T01:00:00Z");
    await prov(b, "2026-11-03T02:00:00Z");
    await prov(b, "2026-11-30T14:59:00Z"); // KST 11-30 23:59
    await prov(a, "2026-11-30T15:00:00Z"); // KST 12-01
    const r = await as(staff).get("/api/stats/month", { month: "2026-11" });
    assert.equal(r.body.days.length, 30);
    assert.deepEqual(r.body.days[2], { day: "2026-11-03", visitors: 2 });
    assert.deepEqual(r.body.days[29], { day: "2026-11-30", visitors: 1 });
    assert.equal(r.body.total, 3);
    assert.equal((await as(staff).get("/api/stats/month", { month: "2026-13" })).status, 400);
  });
});

describe("제공 내역", () => {
  it("KST 기간으로 고르고, 담당자는 지원 중인 고객 것만 본다", async () => {
    const a = await customer("가나다");
    const s = await customer("사아자", { status: "중단" });
    await prov(a, "2026-12-14T15:00:00Z", [["쌀", 1.5, 2], ["김", 0.5, 1]]); // KST 12-15 00:00
    await prov(s, "2026-12-15T03:00:00Z");
    await prov(a, "2026-12-15T15:00:00Z"); // KST 12-16 00:00, 기간 밖
    const q = { from: "2026-12-15", to: "2026-12-15" };
    const st = await as(staff).get("/api/stats/provisions", q);
    assert.equal(st.status, 200);
    assert.equal(st.body.total, 1);
    assert.equal(st.body.provisions[0].customerName, "가나다");
    assert.deepEqual(st.body.provisions[0].items, [
      { name: "쌀", category: "", price: 1.5, quantity: 2 },
      { name: "김", category: "", price: 0.5, quantity: 1 },
    ]);
    assert.equal(st.body.provisions[0].total, 3.5);
    const mg = await as(manager).get("/api/stats/provisions", q);
    assert.equal(mg.body.total, 2);
    assert.equal((await as(staff).get("/api/stats/provisions", { from: "2026-12-16", to: "2026-12-15" })).status, 400);
    assert.equal((await as(staff).get("/api/stats/provisions", { from: "2026-02-30", to: "2026-03-01" })).status, 400);
  });

  it("통합 검색, 칸별 검색(정확히 일치), 품목 이름 검색, 정렬, 쪽 나누기", async () => {
    const a = await customer("김 가나", { birth: "1950-03-04" });
    const b = await customer("이다라", { birth: "1960-05-06" });
    await prov(a, "2026-12-10T01:00:00Z", [["햇반", 1, 1]], { handledBy: "kim@example.com" });
    await prov(b, "2026-12-11T01:00:00Z", [["라면 큰컵", 1, 1]], { handledBy: "lee@example.com" });
    await prov(b, "2026-12-12T01:00:00Z", [["쌀", 1, 1]], { handledBy: "kim@example.com" });
    const base = { from: "2026-12-01", to: "2026-12-31" };
    const names = (r: request.Response) => r.body.provisions.map((p: { customerName: string }) => p.customerName);
    // 통합 검색은 공백·하이픈 무시
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "김가" })), ["김 가나"]);
    // 품목 이름(예전 앱에서는 맞지 않던 칸)
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "items", fq: "라면큰" })), ["이다라"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "items", fq: "라면", exact: "1" })), []);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "items", fq: "라면 큰컵", exact: "1" })), ["이다라"]);
    // 모든 칸에서도 정확히 일치를 쓸 수 있다
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "이다", exact: "1" })), []);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "이다라", exact: "1" })), ["이다라", "이다라"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "2026. 12. 10.", exact: "1" })), ["김 가나"]);
    // 생년월일은 하이픈·점 어느 쪽으로도
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "birth", fq: "1960-05-06", exact: "1" })), ["이다라", "이다라"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "1950.03" })), ["김 가나"]);
    // 처리자는 이름으로도 계정으로도 찾는다
    await addUser("kim@example.com", "한 처리");
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "handler", fq: "한처리", exact: "1" })), ["김 가나", "이다라"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "kim@" })), ["김 가나", "이다라"]);
    // 이름이 있으면 이름으로 정렬한다
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, sort: "handler", dir: "desc" })), ["김 가나", "이다라", "이다라"]);
    await pool.query("DELETE FROM users WHERE tailscale_login = 'kim@example.com'");
    // 처리자 정렬(같으면 날짜순), 내림차순
    const h = await as(staff).get("/api/stats/provisions", { ...base, sort: "handler", dir: "desc" });
    assert.deepEqual(names(h), ["이다라", "김 가나", "이다라"]);
    // 쪽 나누기: 끝보다 뒤 쪽이어도 전체 건수는 알려 준다
    const p2 = await as(staff).get("/api/stats/provisions", { ...base, pageSize: 10, page: 2 });
    assert.deepEqual(p2.body.provisions, []);
    assert.equal(p2.body.total, 3);
    assert.equal((await as(staff).get("/api/stats/provisions", { ...base, pageSize: 30 })).status, 400);
  });

  it("화면에 보이는 날짜 모양으로도 찾고, 제공일은 날짜만으로 정확히 맞는다. 모르는 칸은 무시", async () => {
    const a = await customer("가나다", { birth: "1950-03-04" });
    const b = await customer("라마바", { birth: "1950-12-30" });
    await prov(a, "2026-12-10T01:00:00Z");
    await prov(b, "2026-12-11T01:00:00Z");
    const base = { from: "2026-12-01", to: "2026-12-31" };
    const names = (r: request.Response) => r.body.provisions.map((p: { customerName: string }) => p.customerName);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "birth", fq: "1950. 3. 4.", exact: "1" })), ["가나다"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, q: "1950. 3." })), ["가나다"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "date", fq: "2026-12-10", exact: "1" })), ["가나다"]);
    assert.deepEqual(names(await as(staff).get("/api/stats/provisions", { ...base, field: "date", fq: "2026.12.11 10:00", exact: "1" })), ["라마바"]);
    for (const field of ["constructor", "__proto__", "toString"]) {
      const r = await as(staff).get("/api/stats/provisions", { ...base, field, fq: "x" });
      assert.equal(r.status, 200, field);
      assert.equal(r.body.total, 2, field);
    }
  });

  it("내려받기 한도는 엑셀 줄 수(품목 줄 + 소계 줄)로 센다", async () => {
    app = createApp({
      pool,
      origin: "local",
      logError: () => undefined,
      now: () => clock,
      holidays: async (y) => [`${y}-01-01`],
      exportMax: 5,
    });
    const a = await customer("가나다");
    const q = { from: "2026-12-01", to: "2026-12-31" };
    await prov(a, "2026-12-01T01:00:00Z", [["쌀", 1, 1], ["김", 1, 1]], { visit: false }); // 3줄
    assert.equal((await as(manager).get("/api/stats/provisions/export", q)).status, 200);
    await prov(a, "2026-12-02T01:00:00Z", [["쌀", 1, 1]], { visit: false }); // 2줄, 합 5줄
    const ok = await as(manager).get("/api/stats/provisions/export", q);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.provisions.length, 2);
    await prov(a, "2026-12-03T01:00:00Z", [["쌀", 1, 1]], { visit: false }); // 합 7줄, 제공은 3건
    const over = await as(manager).get("/api/stats/provisions/export", q);
    assert.equal(over.status, 413);
    assert.equal(over.body.error, "TOO_MANY_ROWS");
    assert.match(over.body.message, /5줄까지/);
    // 목록은 그대로 나뉘어 나온다.
    assert.equal((await as(manager).get("/api/stats/provisions", q)).body.total, 3);
  });

  it("한 시점 읽기는 두 조회 사이의 교환·삭제를 보지 않는다", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-01T01:00:00Z", [["쌀", 1, 2]], { visit: false });
    const seen = await readSnapshot(pool, async (c) => {
      const t = (await c.query<{ total: string }>("SELECT total FROM provisions WHERE id = $1", [id])).rows[0]!.total;
      // 다른 자리에서 교환(품목·합계 바꿈)한 뒤 지운다.
      await pool.query("UPDATE provision_items SET quantity = 5 WHERE provision_id = $1", [id]);
      await pool.query("UPDATE provisions SET total = 5 WHERE id = $1", [id]);
      await pool.query("DELETE FROM provisions WHERE id = $1", [id]);
      const q = (await c.query<{ quantity: number }>("SELECT quantity FROM provision_items WHERE provision_id = $1", [id])).rows;
      return { total: Number(t), quantities: q.map((r) => r.quantity) };
    });
    assert.deepEqual(seen, { total: 2, quantities: [2] });
  });

  it("목록의 합계와 품목은 한 시점에서 읽는다", async () => {
    const a = await customer("가나다");
    await prov(a, "2026-12-01T01:00:00Z", [["쌀", 1, 2], ["김", 3, 1]], { visit: false });
    const r = await as(manager).get("/api/stats/provisions", { from: "2026-12-01", to: "2026-12-31" });
    const p = r.body.provisions[0];
    assert.equal(p.total, p.items.reduce((s: number, it: { price: number; quantity: number }) => s + it.price * it.quantity, 0));
  });

  it("내려받기는 쪽을 나누지 않고 같은 조건·정렬로", async () => {
    const a = await customer("가나다");
    for (let i = 0; i < 25; i++) await prov(a, `2026-12-${String(i + 1).padStart(2, "0")}T01:00:00Z`, [["쌀", 1, 1]], { visit: false });
    const r = await as(staff).get("/api/stats/provisions/export", { from: "2026-12-01", to: "2026-12-31", dir: "desc", q: "가나" });
    assert.equal(r.body.provisions.length, 25);
    assert.equal(r.body.provisions[0].providedAt, "2026-12-25T01:00:00.000Z");
  });
});

describe("제공 한 건", () => {
  it("번호로 한 건을 보고, 담당자에게 지원 중이 아닌 고객의 제공은 없는 것처럼", async () => {
    const a = await customer("가나다", { gender: "여" });
    const s = await customer("사아자", { status: "중단" });
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 2, 3]]);
    const hidden = await prov(s, "2026-12-10T01:00:00Z");
    const r = await as(staff).get(`/api/stats/provisions/${id}`);
    assert.equal(r.status, 200);
    const list = await as(staff).get("/api/stats/provisions", { from: "2026-12-10", to: "2026-12-10" });
    assert.deepEqual(r.body.provision, list.body.provisions[0]);
    // 판에 보일 지금 고객의 성별·전화번호. 숨기는 칸(이용자구분 등)은 없다.
    assert.deepEqual(r.body.customer, { id: a, gender: "여", phone: null });
    for (const path of [`/api/stats/provisions/${hidden}`, `/api/stats/provisions/${hidden}/candidates?q=가`, "/api/stats/provisions/99999"]) {
      const no = await as(staff).get(path);
      assert.equal(no.status, 404, path);
      assert.equal(no.body.error, "PROVISION_NOT_FOUND");
    }
    assert.equal((await as(manager).get(`/api/stats/provisions/${hidden}`)).status, 200);
    assert.equal((await as(manager).get("/api/stats/provisions/abc")).status, 400);
  });

  it("옮겨 줄 고객 찾기는 지원 고객만, 이 제공의 달에 이미 받은 고객은 그 날짜와 함께", async () => {
    const a = await customer("한여름");
    const got = await customer("한여름달");
    const free = await customer("한여울");
    await customer("한여진", { status: "중단" });
    await customer("박여름");
    const id = await prov(a, "2026-11-10T01:00:00Z");
    await prov(got, "2026-11-20T01:00:00Z");
    await prov(free, "2026-12-01T01:00:00Z"); // 다른 달은 괜찮다
    const r = await as(staff).get(`/api/stats/provisions/${id}/candidates`, { q: "한 여" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.customers.map((c: { id: number; receivedOn: string | null }) => [c.id, c.receivedOn]), [
      [got, "2026-11-20"],
      [free, null],
    ]);
    assert.deepEqual(Object.keys(r.body.customers[0]).sort(), ["birth", "gender", "id", "name", "phone", "receivedOn", "swaps"]);
  });
});

describe("방문 일자", () => {
  it("고른 기간의 고객별 방문 일자, 지워진 고객은 이름 없이(책임자만)", async () => {
    const a = await customer("가나다");
    const s = await customer("사아자", { status: "중단" });
    const gone = await customer("지울고객");
    await prov(a, "2026-03-03T01:00:00Z");
    await prov(a, "2026-12-01T01:00:00Z");
    await prov(a, "2026-02-27T01:00:00Z"); // 기간 밖
    await prov(s, "2026-04-01T01:00:00Z");
    await prov(gone, "2026-05-01T01:00:00Z");
    await deleteCustomer(pool, gone);
    const st = await as(staff).get("/api/stats/visits", { from: "2026-03-01", to: "2026-12-16" });
    assert.equal(st.status, 200);
    assert.deepEqual(st.body.visits, [{ key: `c${a}`, customerId: a, name: "가나다", birth: "1950-01-02", dates: ["2026-03-03", "2026-12-01"] }]);
    const mg = await as(manager).get("/api/stats/visits", { from: "2026-03-01", to: "2026-12-16" });
    assert.equal(mg.body.total, 3);
    assert.equal(mg.body.visits.at(-1).name, null, "지워진 고객은 맨 뒤");
    // 방문일 검색
    const d = await as(manager).get("/api/stats/visits", { from: "2026-03-01", to: "2026-12-16", field: "dates", fq: "2026.12.01", exact: "1" });
    assert.deepEqual(d.body.visits.map((v: { customerId: number }) => v.customerId), [a]);
  });

  it("기간의 첫날·끝날을 넣어 세고, 해를 넘겨도 그 기간의 날짜만 돌려준다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const out = await customer("사아자");
    for (const d of ["2025-10-31", "2025-11-01", "2025-12-04", "2026-01-31", "2026-02-01"]) await prov(a, `${d}T03:00:00Z`);
    await prov(b, "2026-01-30T15:00:00Z"); // KST 01-31 00:00
    await prov(out, "2026-02-05T03:00:00Z");
    const q = { from: "2025-11-01", to: "2026-01-31" };
    const r = await as(staff).get("/api/stats/visits", q);
    assert.equal(r.body.total, 2);
    assert.deepEqual(r.body.visits.map((v: { name: string; dates: string[] }) => [v.name, v.dates]), [
      ["가나다", ["2025-11-01", "2025-12-04", "2026-01-31"]],
      ["라마바", ["2026-01-31"]],
    ]);
    const ex = await as(staff).get("/api/stats/visits/export", q);
    assert.deepEqual(ex.body.visits, r.body.visits);
    // 하루만도 된다.
    assert.equal((await as(staff).get("/api/stats/visits", { from: "2025-12-04", to: "2025-12-04" })).body.total, 1);
  });

  it("거꾸로 된 기간과 오늘 뒤는 받지 않는다. 오늘은 한국 시간으로 본다", async () => {
    for (const path of ["/api/stats/visits", "/api/stats/visits/export"]) {
      assert.equal((await as(staff).get(path, { from: "2026-12-10", to: "2026-12-09" })).status, 400);
      assert.equal((await as(staff).get(path, { from: "2026-12-10" })).status, 400);
      const future = await as(staff).get(path, { from: "2026-12-01", to: "2026-12-17" });
      assert.equal(future.status, 400);
      assert.equal(future.body.error, "FUTURE_DAY");
      assert.equal((await as(staff).get(path, { from: "2026-12-01", to: "2026-12-16" })).status, 200);
    }
    clock = new Date("2026-12-16T15:00:00Z"); // KST 12-17 00:00
    assert.equal((await as(staff).get("/api/stats/visits", { from: "2026-12-01", to: "2026-12-17" })).status, 200);
  });
});

describe("방문한 날 받은 것", () => {
  const dayOf = (u: { cookie: string }, customerId: number, day: string) => as(u).get("/api/stats/visits/day", { customerId, day });

  it("그날 제공을 시각 순으로 모두, 없으면 빈 목록", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const late = await prov(a, "2026-12-10T06:42:00Z", [["쌀", 6, 1], ["두유", 1.5, 2]], { lifelove: true, handledBy: "이수아" });
    const early = await prov(a, "2026-12-09T15:00:00Z"); // KST 12-10 00:00
    await prov(a, "2026-12-10T15:00:00Z"); // KST 12-11 00:00
    await prov(b, "2026-12-10T03:00:00Z");
    await pool.query("UPDATE provisions SET note = '문 앞까지 들어 드림' WHERE id = $1", [late]);
    const two = await dayOf(staff, a, "2026-12-10");
    assert.equal(two.status, 200);
    assert.deepEqual(two.body.provisions.map((p: { id: number }) => p.id), [early, late]);
    const p = two.body.provisions[1];
    assert.deepEqual([p.handledBy, p.lifelove, p.note, p.total, p.providedAt], ["이수아", true, "문 앞까지 들어 드림", 9, "2026-12-10T06:42:00.000Z"]);
    assert.deepEqual(p.items, [
      { name: "쌀", category: "", price: 6, quantity: 1 },
      { name: "두유", category: "", price: 1.5, quantity: 2 },
    ]);
    assert.equal((await dayOf(staff, a, "2026-12-11")).body.provisions.length, 1);
    assert.deepEqual((await dayOf(staff, a, "2026-12-12")).body, { provisions: [] });
    assert.equal((await dayOf(staff, a, "2026-02-30")).status, 400);
  });

  it("담당자에게 지원 중이 아닌 고객은 없는 고객과 똑같이 보인다", async () => {
    const s = await customer("사아자", { status: "중단" });
    await prov(s, "2026-12-10T03:00:00Z");
    const hidden = await dayOf(staff, s, "2026-12-10");
    const none = await dayOf(staff, 99999, "2026-12-10");
    assert.deepEqual([hidden.status, hidden.body], [none.status, none.body]);
    assert.deepEqual(hidden.body, { provisions: [] });
    assert.equal((await dayOf(manager, s, "2026-12-10")).body.provisions.length, 1);
  });
});

describe("지워진 고객의 방문", () => {
  it("같은 고객의 방문은 지운 뒤에도 한 줄, 서로 다른 고객은 섞이지 않는다", async () => {
    const a = await customer("하나");
    const b = await customer("둘");
    await prov(a, "2026-04-01T01:00:00Z");
    await prov(a, "2026-05-06T01:00:00Z");
    await prov(b, "2026-04-02T01:00:00Z");
    await deleteCustomer(pool, a);
    await deleteCustomer(pool, b);
    const mg = await as(manager).get("/api/stats/visits", { from: "2026-03-01", to: "2026-12-16", sort: "dates" });
    assert.equal(mg.body.total, 2);
    const dates = mg.body.visits.map((v: { dates: string[] }) => v.dates).sort((x: string[], y: string[]) => x.length - y.length);
    assert.deepEqual(dates, [["2026-04-02"], ["2026-04-01", "2026-05-06"]]);
    assert.ok(mg.body.visits.every((v: { name: string | null; customerId: number | null }) => v.name === null && v.customerId === null));
    const ex = await as(manager).get("/api/stats/visits/export", { from: "2026-03-01", to: "2026-12-16" });
    assert.equal(ex.body.visits.length, 2);
  });
});

describe("생명사랑", () => {
  it("분기의 생명사랑 제공. 이용자구분·분류는 책임자만", async () => {
    const a = await customer("가나다", { gender: "여", userType: "기초", category: "독거" });
    const b = await customer("라마바");
    const p1 = await prov(a, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    await prov(b, "2026-11-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: false });
    await prov(b, "2026-09-30T01:00:00Z", [["쌀", 1, 1]], { lifelove: true }); // 3분기
    const st = await as(staff).get("/api/stats/lifelove", { quarter: "2026-Q4" });
    assert.deepEqual(st.body.lifelove, [{ id: p1, customerId: a, providedAt: "2026-10-05T01:00:00.000Z", name: "가나다", birth: "1950-01-02", gender: "여", version: 0 }]);
    const mg = await as(manager).get("/api/stats/lifelove", { quarter: "2026-Q4" });
    assert.equal(mg.body.lifelove[0].userType, "기초");
    assert.equal(mg.body.lifelove[0].category, "독거");
    // 담당자는 숨긴 칸으로 찾을 수 없다
    assert.equal((await as(staff).get("/api/stats/lifelove", { quarter: "2026-Q4", field: "category", fq: "독거" })).body.total, 1);
    assert.equal((await as(staff).get("/api/stats/lifelove", { quarter: "2026-Q4", q: "독거" })).body.total, 0);
    assert.equal((await as(manager).get("/api/stats/lifelove", { quarter: "2026-Q4", q: "독거" })).body.total, 1);
  });

  it("제공일로도 찾는다: 화면에 보이는 모양의 날짜·시각, 날짜만으로 정확히", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p1 = await prov(a, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true }); // 10:00 KST
    const p2 = await prov(b, "2026-10-05T15:30:00Z", [["쌀", 1, 1]], { lifelove: true }); // 10월 6일 00:30 KST
    const ids = async (q: object) => (await as(staff).get("/api/stats/lifelove", { quarter: "2026-Q4", ...q })).body.lifelove.map((r: { id: number }) => r.id);
    assert.deepEqual(await ids({ field: "date", fq: "2026. 10. 5." }), [p1]);
    assert.deepEqual(await ids({ field: "date", fq: "2026. 10. 6. 00:30" }), [p2]);
    assert.deepEqual(await ids({ field: "date", fq: "2026. 10. 6.", exact: "1" }), [p2]);
    assert.deepEqual(await ids({ field: "date", fq: "10. 5.", exact: "1" }), []);
    assert.deepEqual(await ids({ q: "10. 5." }), [p1]);
  });

  it("담당자의 내려받기에도 지원 고객만, 숨긴 칸 없이", async () => {
    const a = await customer("가나다", { userType: "기초", category: "독거" });
    const s2 = await customer("사아자", { status: "중단" });
    await prov(a, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    await prov(s2, "2026-10-06T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const life = await as(staff).get("/api/stats/lifelove/export", { quarter: "2026-Q4" });
    assert.deepEqual(life.body.lifelove.map((r: { customerId: number }) => r.customerId), [a]);
    assert.ok(!("userType" in life.body.lifelove[0]) && !("category" in life.body.lifelove[0]));
    const visits = await as(staff).get("/api/stats/visits/export", { from: "2026-03-01", to: "2026-12-16" });
    assert.deepEqual(visits.body.visits.map((r: { customerId: number }) => r.customerId), [a]);
    assert.equal((await as(manager).get("/api/stats/lifelove/export", { quarter: "2026-Q4" })).body.lifelove.length, 2);
    const provisions = await as(staff).get("/api/stats/provisions/export", { from: "2026-12-01", to: "2026-12-16", q: "가나" });
    // 엑셀로 내려받은 것은 누가 무엇을 몇 건 받았는지 남긴다. 찾은 말은 이름일 수 있어 적지 않는다.
    const log = await pool.query(`SELECT type, actor, ${AUDIT_DATA} FROM audit_logs WHERE type LIKE '%_export' ORDER BY id`);
    assert.deepEqual(log.rows, [
      { type: "lifelove_export", actor: staff.login, data: { quarter: "2026-Q4", count: life.body.lifelove.length } },
      { type: "visit_export", actor: staff.login, data: { from: "2026-03-01", to: "2026-12-16", count: visits.body.visits.length } },
      { type: "lifelove_export", actor: manager.login, data: { quarter: "2026-Q4", count: 2 } },
      { type: "provision_export", actor: staff.login, data: { from: "2026-12-01", to: "2026-12-16", count: provisions.body.provisions.length } },
    ]);
  });
});

describe("제공 고치기", () => {
  it("책임자가 고객을 바꾸면 당시 이름·생년월일과 방문 기록이 옮겨 간다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바", { birth: "1970-07-07" });
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const r = await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b, handledBy: "  " });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { provision: { id, version: 1 } });
    const p = (await pool.query("SELECT customer_id, customer_name, customer_birth::text AS birth, handled_by, updated_by FROM provisions WHERE id = $1", [id])).rows[0];
    assert.deepEqual(p, { customer_id: b, customer_name: "라마바", birth: "1970-07-07", handled_by: "staff@example.com", updated_by: "manager@example.com" });
    assert.deepEqual(await visitDays(a), []);
    assert.deepEqual(await visitDays(b), ["2026-12-10"]);
    const log = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'provision_update'`)).rows[0].data;
    assert.deepEqual(log, { provisionId: id, version: 1, fromCustomerId: a, toCustomerId: b });
    // 같은 버전으로 다시 하면 막는다
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, handledBy: "x" })).body.error, "STALE");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 1 })).body.error, "NO_CHANGES");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 1, customerId: b, handledBy: "staff@example.com" })).body.error, "NO_CHANGES");
  });

  it("처리자는 지금 쓰는 직원 명단에서만 고른다. 명단에 없는 옛 처리자는 그대로 남는다", async () => {
    await addUser("kim@example.com", "김하나");
    await addUser("main-pc:77", "가온");
    await addUser("left@example.com", "나간이", { status: "disabled" });
    const list = [
      { login: "main-pc:77", name: "가온" },
      { login: "kim@example.com", name: "김하나" },
    ];
    for (const u of [staff, manager]) {
      const r = await as(u).get("/api/stats/handlers");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.handlers.filter((h: { name: string }) => h.name !== "Test"), list);
    }
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z", undefined, { handledBy: "old@example.com" });
    for (const login of ["left@example.com", "wait@example.com", "office@example.com", "김하나"]) {
      for (const u of [staff, manager]) assert.equal((await as(u).patch(`/api/provisions/${id}`, { version: 0, handledBy: login })).body.error, "HANDLER_NOT_FOUND");
    }
    // 화면이 지금 처리자를 그대로 보내도(고객만 바꿀 때) 막지 않고 그대로 둔다
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b, handledBy: "old@example.com" })).status, 200);
    const row = async () => (await as(staff).get(`/api/stats/provisions/${id}`)).body.provision;
    assert.deepEqual([(await row()).handledBy, (await row()).handlerName], ["old@example.com", null]);
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 1, handledBy: "main-pc:77" })).status, 200);
    assert.deepEqual([(await row()).handledBy, (await row()).handlerName], ["main-pc:77", "가온"]);
  });

  it("그날 같은 고객의 다른 제공이 있으면 방문 기록을 남긴다(예전 앱의 버그)", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    await prov(a, "2026-12-10T05:00:00Z");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b })).status, 200);
    assert.deepEqual(await visitDays(a), ["2026-12-10"]);
    assert.deepEqual(await visitDays(b), ["2026-12-10"]);
  });

  it("지원 중이 아닌 고객으로는 바꿀 수 없다. 담당자에게는 없는 고객처럼", async () => {
    const a = await customer("가나다");
    const s = await customer("사아자", { status: "중단" });
    const id = await prov(a, "2026-12-10T01:00:00Z");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: s })).body.error, "CUSTOMER_NOT_SUPPORTED");
    assert.equal((await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: s })).body.error, "CUSTOMER_NOT_FOUND");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: 9999 })).status, 404);
    // 지원 중이 아닌 고객의 기록은 담당자에게 없는 것처럼
    const sid = await prov(s, "2026-12-10T01:00:00Z");
    assert.equal((await as(staff).patch(`/api/provisions/${sid}`, { version: 0, handledBy: "x" })).body.error, "PROVISION_NOT_FOUND");
    assert.equal((await as(staff).post(`/api/provisions/${sid}/delete`, { version: 0 })).body.error, "PROVISION_NOT_FOUND");
  });

  it("요청 뒤 바꿀 처리자를 중지하거나 삭제했으면 승인하지 않고, 거부해 달라고 알린다", async () => {
    const id = await prov(await customer("가나다"), "2026-12-10T01:00:00Z");
    await addUser("new@example.com", "새직원");
    const ask = await as(staff).patch(`/api/provisions/${id}`, { version: 0, handledBy: "new@example.com" });
    assert.equal(ask.status, 202);
    const approve = () => as(manager).post(`/api/admin/approvals/${ask.body.approval.id}/approve`);
    for (const status of ["disabled", "deleted"]) {
      await pool.query("UPDATE users SET status = $1 WHERE tailscale_login = 'new@example.com'", [status]);
      const r = await approve();
      assert.deepEqual([r.status, r.body.error, r.body.message], [409, "HANDLER_GONE", "바꿀 처리자가 그사이 삭제하거나 중지한 직원이에요. 거부하고 다시 요청받아 주세요."], status);
      assert.deepEqual((await pool.query("SELECT handled_by, version FROM provisions WHERE id = $1", [id])).rows[0], { handled_by: "staff@example.com", version: 0 });
    }
    // 다시 쓰게 한 직원이면 승인된다.
    await pool.query("UPDATE users SET status = 'active' WHERE tailscale_login = 'new@example.com'");
    assert.equal((await approve()).status, 200);
    assert.equal((await pool.query("SELECT handled_by FROM provisions WHERE id = $1", [id])).rows[0].handled_by, "new@example.com");
  });

  it("담당자는 승인 요청을 남기고, 책임자가 승인하면 반영된다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    await addUser("new@example.com", "새처리자");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const r = await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: b, handledBy: "new@example.com" });
    assert.equal(r.status, 202);
    assert.equal(await version(id), 0, "요청만으로는 바뀌지 않는다");
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0];
    assert.equal(mine.type, "provision_update");
    assert.equal(mine.targetId, id);
    assert.deepEqual(mine.changes, { customerId: { from: a, to: b }, handledBy: { from: "staff@example.com", to: "new@example.com" } });
    assert.deepEqual([mine.payload.summary.handlerName, mine.payload.summary.newHandlerName], ["Test", "새처리자"]);
    assert.equal(mine.payload.summary.customerName, "가나다");
    assert.equal(mine.payload.summary.newCustomerName, "라마바");
    const req = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'approval_requested'`)).rows[0].data;
    assert.equal(req.provisionId, id);
    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(ok.status, 200);
    const p = (await pool.query("SELECT customer_id, handled_by, updated_by, version FROM provisions WHERE id = $1", [id])).rows[0];
    assert.deepEqual(p, { customer_id: b, handled_by: "new@example.com", updated_by: "manager@example.com", version: 1 });
    assert.deepEqual(await visitDays(b), ["2026-12-10"]);
  });

  it("요청 뒤 제공이 바뀌었거나 새 고객이 지원 중이 아니게 되면 승인해도 반영하지 않는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const r1 = await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: b });
    await pool.query("UPDATE customers SET status = '중단' WHERE id = $1", [b]);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r1.body.approval.id}/approve`)).body.error, "CUSTOMER_NOT_SUPPORTED");
    await pool.query("UPDATE customers SET status = '지원' WHERE id = $1", [b]);
    // 한 제공에는 요청이 하나만 기다리므로 다른 제공으로 본다.
    const id2 = await prov(a, "2026-12-11T01:00:00Z");
    const r2 = await as(staff).post(`/api/provisions/${id2}/delete`, { version: 0 });
    assert.equal((await as(manager).patch(`/api/provisions/${id2}`, { version: 0, handledBy: "manager@example.com" })).status, 200);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r2.body.approval.id}/approve`)).body.error, "STALE");
    assert.equal(await version(id2), 1);
    await pool.query("DELETE FROM provisions WHERE id = $1", [id]);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r1.body.approval.id}/approve`)).body.error, "TARGET_GONE");
  });
});

describe("제공 고객을 바꿀 때 새 고객의 한도(기능 추가 13)", () => {
  const approvalCount = async () => (await pool.query("SELECT count(*)::int AS n FROM approvals")).rows[0].n as number;

  it("새 고객이 이 제공의 달에 이미 받아 갔으면 막는다(책임자도, 담당자 요청도). 다른 달은 괜찮다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const c2 = await customer("사아자");
    const id = await prov(a, "2026-10-05T01:00:00Z");
    await prov(b, "2026-10-20T01:00:00Z");
    // 지금 달(시계)이 아니라 제공의 달(10월)로 본다
    const m = await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b });
    assert.equal(m.status, 409);
    assert.equal(m.body.error, "MONTHLY_LIMIT");
    assert.equal(m.body.details.visitDate, "2026-10-20");
    assert.match(m.body.message, /10월 20일/);
    const s1 = await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: b });
    assert.equal(s1.body.error, "MONTHLY_LIMIT");
    assert.equal(await approvalCount(), 0, "막힌 요청은 남기지 않는다");
    assert.equal(await version(id), 0);
    assert.deepEqual(await visitDays(a), ["2026-10-05"]);

    // 제공 없이 방문만 남은 날(예전 앱에서 옮긴 방문 등)도 센다
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key, source) VALUES ($1, '2026-10-01', '26-27', 'legacy')", [c2]);
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: c2 })).body.error, "MONTHLY_LIMIT");

    // 다른 달에만 받은 고객으로는 옮길 수 있다
    const d = await customer("차카타");
    await prov(d, "2026-09-30T01:00:00Z");
    await prov(d, "2026-11-01T01:00:00Z");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: d })).status, 200);
    assert.deepEqual(await visitDays(d), ["2026-09-30", "2026-10-05", "2026-11-01"]);
  });

  it("달은 KST로 본다(UTC 9월 30일 밤은 10월 1일 제공)", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-09-30T15:30:00Z");
    const oct = await customer("라마바");
    await prov(oct, "2026-10-20T01:00:00Z");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: oct })).body.error, "MONTHLY_LIMIT");
    const sep = await customer("사아자");
    await prov(sep, "2026-09-15T01:00:00Z");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: sep })).status, 200);
    assert.deepEqual(await visitDays(sep), ["2026-09-15", "2026-10-01"]);
  });

  it("고객이 지워진 제공을 옮길 때도 새 고객의 한도를 본다", async () => {
    const gone = await customer("지운이");
    const id = await prov(gone, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    await deleteCustomer(pool, gone);
    const b = await customer("라마바");
    await prov(b, "2026-12-02T01:00:00Z");
    const v = (await pool.query<{ version: number }>("SELECT version FROM provisions WHERE id = $1", [id])).rows[0]!.version;
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: v, customerId: b })).body.error, "MONTHLY_LIMIT");
    const c2 = await customer("사아자");
    await prov(c2, "2026-11-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: v, customerId: c2 })).body.error, "CONFIRM_REQUIRED");
    assert.equal((await as(manager).patch(`/api/provisions/${id}`, { version: v, customerId: c2, confirm: { lifeloveRepeat: true } })).status, 200);
  });

  it("생명사랑 제공을 이 분기에 이미 생명사랑을 받은 고객으로 옮기면 확인을 받는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    await prov(b, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const r = await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b });
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "CONFIRM_REQUIRED");
    assert.deepEqual(r.body.details.lifeloveRepeat, { quarter: "2026-Q4" });
    assert.deepEqual(r.body.details.violations, []);
    assert.equal(await version(id), 0);
    const ok = await as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b, confirm: { lifeloveRepeat: true } });
    assert.equal(ok.status, 200);
    const log = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'provision_update'`)).rows[0].data;
    assert.deepEqual(log, { provisionId: id, version: 1, fromCustomerId: a, toCustomerId: b, lifeloveRepeat: true });
  });

  it("생명사랑이 아닌 제공, 다른 분기의 생명사랑은 묻지 않는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const plain = await prov(a, "2026-12-10T01:00:00Z");
    await prov(b, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    assert.equal((await as(manager).patch(`/api/provisions/${plain}`, { version: 0, customerId: b })).status, 200);
    const c2 = await customer("사아자");
    const life = await prov(c2, "2026-12-11T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const d = await customer("차카타");
    await prov(d, "2026-09-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true }); // 3분기
    assert.equal((await as(manager).patch(`/api/provisions/${life}`, { version: 0, customerId: d })).status, 200);
  });

  it("담당자는 요청할 때 확인하고, 확인한 것은 요청에 남아 승인 때 다시 묻지 않는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    await prov(b, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const ask = await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: b });
    assert.equal(ask.body.error, "CONFIRM_REQUIRED");
    assert.equal(await approvalCount(), 0);
    const r = await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: b, confirm: { lifeloveRepeat: true } });
    assert.equal(r.status, 202);
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0];
    assert.deepEqual(mine.payload.confirm, { lifeloveRepeat: true });
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).status, 200);
    assert.equal((await pool.query("SELECT customer_id FROM provisions WHERE id = $1", [id])).rows[0].customer_id, b);
    // 확인할 것이 없으면 요청에 남기지 않는다
    const c2 = await customer("사아자");
    const plain = await prov(c2, "2026-12-11T01:00:00Z");
    const d = await customer("차카타");
    const r2 = await as(staff).patch(`/api/provisions/${plain}`, { version: 0, customerId: d, confirm: { lifeloveRepeat: true } });
    assert.equal(r2.status, 202);
    const p2 = (await pool.query("SELECT payload FROM approvals WHERE id = $1", [r2.body.approval.id])).rows[0].payload;
    assert.equal(p2.confirm, undefined);
  });

  it("요청한 뒤 새 고객에게 그달 제공이나 분기 생명사랑이 생기면 승인해도 반영하지 않는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const r = await as(staff).patch(`/api/provisions/${id}`, { version: 0, customerId: b });
    assert.equal(r.status, 202);
    // 그사이 다른 분기 달(10월)에 생명사랑 → 승인할 때 막고 거절하게 한다
    const life = await prov(b, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const late = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "LIFELOVE_REPEAT");
    assert.match(late.body.message, /거부/);
    await pool.query("DELETE FROM provisions WHERE id = $1", [life]);
    // 그사이 같은 달에 제공 → 막는다
    await prov(b, "2026-12-01T01:00:00Z");
    const late2 = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(late2.body.error, "MONTHLY_LIMIT");
    assert.match(late2.body.message, /12월 1일.*거부/);
    assert.equal(await version(id), 0);
    assert.equal((await pool.query("SELECT status FROM approvals WHERE id = $1", [r.body.approval.id])).rows[0].status, "pending");
  });
});

describe("같은 달 두 제공의 고객 맞바꾸기(#21)", () => {
  const LIFE = { lifelove: true } as const;
  const row = async (id: number) =>
    (await pool.query("SELECT customer_id, customer_name, customer_birth::text AS birth, provided_at, handled_by, lifelove, version FROM provisions WHERE id = $1", [id])).rows[0];
  const items = async (id: number) => (await pool.query("SELECT name, quantity FROM provision_items WHERE provision_id = $1 ORDER BY id", [id])).rows;
  const approve = (id: number) => as(manager).post(`/api/admin/approvals/${id}/approve`);

  it("한 번에 맞바꾸고 제공일·품목·처리자는 그대로, 방문만 서로 옮긴다", async () => {
    const a = await customer("가나다", { birth: "1950-01-02" });
    const b = await customer("라마바", { birth: "1960-03-04" });
    const p = await prov(a, "2026-12-03T01:00:00Z", [["쌀", 1, 2]]);
    const q = await prov(b, "2026-12-10T01:00:00Z", [["라면", 1, 3]]);
    // 한쪽씩은 한 달 한 번에 걸린다.
    assert.equal((await as(manager).patch(`/api/provisions/${p}`, { version: 0, customerId: b })).body.error, "MONTHLY_LIMIT");
    const before = [await row(p), await row(q)];
    const r = await as(manager).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.provision, { id: p, version: 1 });
    assert.deepEqual(await row(p), { ...before[0], customer_id: b, customer_name: "라마바", birth: "1960-03-04", version: 1 });
    assert.deepEqual(await row(q), { ...before[1], customer_id: a, customer_name: "가나다", birth: "1950-01-02", version: 1 });
    assert.deepEqual([await items(p), await items(q)], [[{ name: "쌀", quantity: 2 }], [{ name: "라면", quantity: 3 }]]);
    assert.deepEqual([await visitDays(a), await visitDays(b)], [["2026-12-10"], ["2026-12-03"]]);
    const log = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'provision_update'`)).rows[0].data;
    assert.deepEqual(log, { provisionId: p, version: 1, fromCustomerId: a, toCustomerId: b, swappedProvisionId: q });
    // 감사 기록은 어느 고객으로 찾아도 나온다.
    for (const name of ["가나다", "라마바"]) {
      const found = (await as(manager).get("/api/admin/audit-logs", { q: name, who: "target" })).body.logs as { type: string }[];
      assert.equal(found.filter((l) => l.type === "provision_update").length, 1, name);
    }
    // 그 뒤에 제공이 지워져도 맞바꾼 고객으로 찾는다.
    await pool.query("DELETE FROM provisions WHERE id = $1", [q]);
    const later = (await as(manager).get("/api/admin/audit-logs", { q: "가나다", who: "target" })).body.logs as { type: string }[];
    assert.equal(later.filter((l) => l.type === "provision_update").length, 1);
    // 맞바꾼 뒤에도 두 고객 모두 그달에 받은 고객이라, 다른 제공을 옮겨 줄 수 없다.
    const c2 = await customer("사아자");
    const other = await prov(c2, "2026-12-15T01:00:00Z");
    for (const x of [a, b]) assert.equal((await as(manager).patch(`/api/provisions/${other}`, { version: 0, customerId: x })).body.error, "MONTHLY_LIMIT");
  });

  it("같은 날 두 제공도 맞바꾸고 방문은 둘 다 남는다. 처리자도 함께 고칠 수 있다(이 제공만)", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p = await prov(a, "2026-12-03T01:00:00Z");
    const q = await prov(b, "2026-12-03T02:00:00Z");
    assert.equal((await as(manager).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 }, handledBy: "manager@example.com" })).status, 200);
    assert.deepEqual([(await row(p)).customer_id, (await row(q)).customer_id], [b, a]);
    assert.deepEqual([(await row(p)).handled_by, (await row(q)).handled_by], ["manager@example.com", "staff@example.com"]);
    assert.deepEqual([await visitDays(a), await visitDays(b)], [["2026-12-03"], ["2026-12-03"]]);
  });

  it("맞바꿀 수 없는 것: 다른 달(KST), 지원이 아닌 고객, 지워진 고객, 달라진 제공, 두 가지 함께 보내기", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    // UTC로는 11월이지만 KST로는 12월 1일
    const p = await prov(a, "2026-11-30T15:30:00Z");
    const nov = await prov(b, "2026-11-20T01:00:00Z");
    const dec = await prov(b, "2026-12-20T01:00:00Z");
    const swap = (id: number, version = 0, who = manager) => as(who).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id, version } });
    assert.equal((await swap(nov)).body.error, "SWAP_NOT_POSSIBLE");
    assert.equal((await swap(dec, 5)).body.error, "SWAP_CHANGED");
    assert.equal((await swap(999999)).body.error, "SWAP_CHANGED");
    assert.equal((await swap(p)).body.error, "SWAP_CHANGED");
    assert.equal((await as(manager).patch(`/api/provisions/${p}`, { version: 0, customerId: b, swapWith: { id: dec, version: 0 } })).status, 400);
    await pool.query("UPDATE customers SET status = '중단' WHERE id = $1", [b]);
    assert.equal((await swap(dec)).body.error, "CUSTOMER_NOT_SUPPORTED");
    // 담당자에게는 있는지도 알리지 않는다.
    assert.equal((await swap(dec, 0, staff)).body.error, "SWAP_CHANGED");
    // 볼 수 없는 제공을 고치려 하면, 맞바꿀 제공이 있든 없든 없는 제공과 같은 답이다.
    for (const from of [dec, 999998]) {
      for (const id of [p, 999999]) {
        const r = await as(staff).patch(`/api/provisions/${from}`, { version: 0, swapWith: { id, version: 0 } });
        assert.deepEqual([r.status, r.body.error], [404, "PROVISION_NOT_FOUND"]);
      }
    }
    await pool.query("UPDATE customers SET status = '지원' WHERE id = $1", [b]);
    await deleteCustomer(pool, a);
    assert.equal((await as(manager).patch(`/api/provisions/${p}`, { version: await version(p), swapWith: { id: dec, version: 0 } })).body.error, "SWAP_NOT_POSSIBLE");
    assert.deepEqual([(await row(p)).customer_id, (await row(dec)).customer_id], [null, b]);
  });

  it("한쪽만 생명사랑이면, 새로 받을 고객이 그 분기에 받았을 때 확인을 받는다(어느 쪽에서 열어도)", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p = await prov(a, "2026-12-03T01:00:00Z", [["쌀", 1, 1]], LIFE);
    const q = await prov(b, "2026-12-10T01:00:00Z");
    await prov(b, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], LIFE);
    for (const [x, y] of [[p, q], [q, p]] as const) {
      const r = await as(manager).patch(`/api/provisions/${x}`, { version: 0, swapWith: { id: y, version: 0 } });
      assert.equal(r.body.error, "CONFIRM_REQUIRED");
      assert.deepEqual(r.body.details.lifeloveRepeat, { quarter: "2026-Q4", customerName: "라마바" });
    }
    const ok = await as(manager).patch(`/api/provisions/${q}`, { version: 0, swapWith: { id: p, version: 0 }, confirm: { lifeloveRepeat: true } });
    assert.equal(ok.status, 200);
    assert.equal((await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'provision_update'`)).rows[0].data.lifeloveRepeat, true);
    // 생명사랑 표시는 제공에 붙어 있다.
    assert.deepEqual([(await row(p)).lifelove, (await row(p)).customer_id], [true, b]);
  });

  it("둘 다 생명사랑이면 받은 횟수가 그대로라 묻지 않는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p = await prov(a, "2026-12-03T01:00:00Z", [["쌀", 1, 1]], LIFE);
    const q = await prov(b, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], LIFE);
    assert.equal((await as(manager).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 } })).status, 200);
  });

  it("담당자는 승인 요청으로. 두 제공 모두 다른 요청을 막고, 승인하면 함께 바뀐다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p = await prov(a, "2026-12-03T01:00:00Z", [["쌀", 1, 2]]);
    const q = await prov(b, "2026-12-10T01:00:00Z", [["라면", 2, 3]]);
    const r = await as(staff).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 } });
    assert.equal(r.status, 202);
    assert.deepEqual([await version(p), await version(q)], [0, 0]);
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0];
    assert.deepEqual(mine.changes, { customerId: { from: a, to: b } });
    assert.deepEqual([mine.payload.summary.customerName, mine.payload.summary.newCustomerName], ["가나다", "라마바"]);
    assert.deepEqual(mine.payload.swap, { id: q, version: 0, providedAt: "2026-12-10T01:00:00.000Z", lifelove: false, total: 6, items: [{ name: "라면", quantity: 3 }] });
    // 상대 제공을 열어도 기다리는 요청이 보이고, 새 요청은 막힌다.
    assert.match((await as(staff).get(`/api/stats/provisions/${q}`)).body.waiting, /기다리고/);
    assert.equal((await as(staff).post(`/api/provisions/${q}/delete`, { version: 0 })).body.error, "ALREADY_REQUESTED");
    const c2 = await customer("사아자");
    const s2 = await prov(c2, "2026-12-15T01:00:00Z");
    const busy = await as(staff).patch(`/api/provisions/${s2}`, { version: 0, swapWith: { id: q, version: 0 } });
    assert.equal(busy.body.error, "ALREADY_REQUESTED");
    assert.match(busy.body.message, /맞바꿀 제공/);
    assert.equal((await approve(r.body.approval.id)).status, 200);
    assert.deepEqual([(await row(p)).customer_id, (await row(q)).customer_id], [b, a]);
    assert.deepEqual([await visitDays(a), await visitDays(b)], [["2026-12-10"], ["2026-12-03"]]);
  });

  it("요청한 뒤 상대 제공이 바뀌었거나 지워졌으면 승인해도 반영하지 않고, 지워진 것은 목록에서 알린다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p = await prov(a, "2026-12-03T01:00:00Z");
    const q = await prov(b, "2026-12-10T01:00:00Z");
    const r = await as(staff).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 } });
    const gone = async () => (await as(manager).get("/api/admin/approvals")).body.approvals[0].targetGone === true;
    assert.equal(await gone(), false);
    assert.equal((await as(manager).patch(`/api/provisions/${q}`, { version: 0, handledBy: "manager@example.com" })).status, 200);
    const late = await approve(r.body.approval.id);
    assert.equal(late.body.error, "SWAP_CHANGED");
    assert.match(late.body.message, /거부/);
    assert.equal((await as(manager).post(`/api/provisions/${q}/delete`, { version: 1 })).status, 200);
    assert.equal((await approve(r.body.approval.id)).body.error, "SWAP_CHANGED");
    assert.equal(await gone(), true);
    assert.equal((await row(p)).customer_id, a);
    // 요청한 제공의 고객이 지워져도 거부하라고 알린다.
    const q2 = await prov(b, "2026-12-11T01:00:00Z");
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/reject`, {})).status, 200);
    const r2 = await as(staff).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q2, version: 0 } });
    assert.equal(r2.status, 202);
    await deleteCustomer(pool, a);
    const none = await approve(r2.body.approval.id);
    assert.deepEqual([none.status, none.body.error], [409, "SWAP_NOT_POSSIBLE"]);
    assert.match(none.body.message, /거부/);
  });

  it("두 자리에서 서로 반대로 동시에 맞바꿔도 멈추지 않고 한 번만 된다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const p = await prov(a, "2026-12-03T01:00:00Z");
    const q = await prov(b, "2026-12-10T01:00:00Z");
    const rs = await Promise.all([
      as(manager).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 } }),
      as(manager).patch(`/api/provisions/${q}`, { version: 0, swapWith: { id: p, version: 0 } }),
    ]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
    assert.deepEqual([(await row(p)).customer_id, (await row(q)).customer_id], [b, a]);
  });

  it("잠그는 사이 상대 제공만 바뀌었으면 이 제공이 아니라 상대 제공이 바뀌었다고 알린다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const c2 = await customer("사아자");
    const p = await prov(a, "2026-12-03T01:00:00Z");
    const q = await prov(b, "2026-12-10T01:00:00Z");
    const other = await pool.connect();
    try {
      await other.query("BEGIN");
      await other.query("SELECT 1 FROM customers WHERE id = $1 FOR UPDATE", [b]);
      // then을 불러야 요청이 나간다.
      const waiting = as(manager).patch(`/api/provisions/${p}`, { version: 0, swapWith: { id: q, version: 0 } }).then((r) => r);
      // 맞바꾸기가 고객 줄을 기다릴 때까지
      for (let i = 0; i < 200; i++) {
        const { rowCount } = await pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if (rowCount) break;
        await new Promise((r) => setTimeout(r, 10));
      }
      await other.query("UPDATE provisions SET customer_id = $2, version = version + 1 WHERE id = $1", [q, c2]);
      await other.query("COMMIT");
      assert.equal((await waiting).body.error, "SWAP_CHANGED");
    } finally {
      other.release();
    }
    assert.equal((await row(p)).customer_id, a);
  });

  it("고객 찾기에 맞바꿀 수 있는 그달 제공을 함께 준다. 방문만 있거나 이 고객이 지원이 아니면 비운다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const c2 = await customer("라바사");
    const d = await customer("라차카");
    const p = await prov(a, "2026-12-03T01:00:00Z");
    const q = await prov(b, "2026-12-10T01:00:00Z", [["라면", 2, 3]]);
    await prov(b, "2026-11-10T01:00:00Z");
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key, source) VALUES ($1, '2026-12-01', '26-27', 'legacy')", [c2]);
    const find = async () => {
      const list = (await as(staff).get(`/api/stats/provisions/${p}/candidates?q=${encodeURIComponent("라")}`)).body.customers as { id: number; swaps: { id: number }[] }[];
      return new Map(list.map((x) => [x.id, x.swaps]));
    };
    const m = await find();
    assert.deepEqual(m.get(b), [{ id: q, version: 0, providedAt: "2026-12-10T01:00:00.000Z", lifelove: false, total: 6, items: [{ name: "라면", quantity: 3 }] }]);
    assert.deepEqual([m.get(c2), m.get(d)], [[], []]);
    await pool.query("UPDATE customers SET status = '중단' WHERE id = $1", [a]);
    const seen = (await as(manager).get(`/api/stats/provisions/${p}/candidates?q=${encodeURIComponent("라")}`)).body.customers as { id: number; swaps: unknown[] }[];
    assert.deepEqual(seen.find((x) => x.id === b)!.swaps, []);
  });
});

describe("제공 지우기·생명사랑 취소", () => {
  it("책임자가 지우면 품목도 지우고, 그날 마지막 제공이었을 때만 방문을 지운다", async () => {
    const a = await customer("가나다");
    const p1 = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 2]]);
    const p2 = await prov(a, "2026-12-10T03:00:00Z");
    assert.equal((await as(manager).post(`/api/provisions/${p1}/delete`, { version: 0 })).status, 200);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM provision_items WHERE provision_id = $1", [p1])).rows[0].n, 0);
    assert.deepEqual(await visitDays(a), ["2026-12-10"]);
    assert.equal((await as(manager).post(`/api/provisions/${p2}/delete`, { version: 0 })).status, 200);
    assert.deepEqual(await visitDays(a), []);
    assert.equal((await as(manager).post(`/api/provisions/${p2}/delete`, { version: 0 })).status, 404);
    const log = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'provision_delete' ORDER BY id LIMIT 1`)).rows[0].data;
    assert.deepEqual(log, { provisionId: p1, customerId: a, total: 2 });
  });

  it("담당자에게 지원 중이 아닌 고객의 제공은 없는 것처럼", async () => {
    const s2 = await customer("사아자", { status: "중단" });
    const id = await prov(s2, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    assert.equal((await as(staff).post(`/api/provisions/${id}/delete`, { version: 0 })).status, 404);
    assert.equal((await as(staff).post(`/api/provisions/${id}/lifelove-cancel`, { version: 0 })).status, 404);
    assert.equal((await as(staff).patch(`/api/provisions/${id}`, { version: 0, handledBy: "누군가" })).status, 404);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM approvals")).rows[0].n, 0);
  });

  it("담당자의 지우기는 승인 요청", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const r = await as(staff).post(`/api/provisions/${id}/delete`, { version: 0 });
    assert.equal(r.status, 202);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).status, 200);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM provisions")).rows[0].n, 0);
    assert.deepEqual(await visitDays(a), []);
  });

  it("생명사랑 표시만 떼고 기록은 남긴다. 담당자는 승인 요청", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const plain = await prov(a, "2026-12-11T01:00:00Z");
    assert.equal((await as(manager).post(`/api/provisions/${plain}/lifelove-cancel`, { version: 0 })).body.error, "NOT_LIFELOVE");
    const r = await as(staff).post(`/api/provisions/${id}/lifelove-cancel`, { version: 0 });
    assert.equal(r.status, 202);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).status, 200);
    const p = (await pool.query("SELECT lifelove, version FROM provisions WHERE id = $1", [id])).rows[0];
    assert.deepEqual(p, { lifelove: false, version: 1 });
    assert.equal((await as(manager).get("/api/stats/lifelove", { quarter: "2026-Q4" })).body.total, 0);
  });

  it("담당자의 요청은 한 제공에 하나만 기다린다. 종류가 달라도, 동시에 와도. 거부·취소하면 다시 요청할 수 있다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const other = await prov(b, "2026-12-10T02:00:00Z");
    const send = {
      edit: () => as(staff).patch(`/api/provisions/${id}`, { version: 0, handledBy: "manager@example.com" }),
      del: () => as(staff).post(`/api/provisions/${id}/delete`, { version: 0 }),
      life: () => as(staff).post(`/api/provisions/${id}/lifelove-cancel`, { version: 0 }),
    };
    const waiting = async (who = staff, of = id) => (await as(who).get(`/api/stats/provisions/${of}`)).body.waiting;
    assert.equal(await waiting(), null);

    const said = { edit: "이 제공을 고치는", del: "이 제공을 지우는", life: "이 제공의 생명사랑 표시를 지우는" };
    for (const first of ["edit", "del", "life"] as const) {
      const r = await send[first]();
      assert.equal(r.status, 202, first);
      const message = `${said[first]} 승인 요청이 이미 기다리고 있어요.`;
      for (const second of ["edit", "del", "life"] as const) {
        const again = await send[second]();
        assert.deepEqual([again.status, again.body.error, again.body.message], [409, "ALREADY_REQUESTED", message], `${first} 뒤 ${second}`);
      }
      // 판을 열면 미리 안다. 바로 고치는 책임자와 다른 제공에는 말하지 않는다
      assert.equal(await waiting(), message);
      assert.equal(await waiting(manager), null);
      assert.equal(await waiting(staff, other), null);
      if (first === "del") await as(staff).post(`/api/me/approvals/${r.body.approval.id}/cancel`);
      else await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/reject`, {});
      assert.equal(await waiting(), null);
    }

    const both = await Promise.all([send.del(), send.del(), send.life(), send.edit()]);
    assert.deepEqual(both.map((r) => r.status).sort(), [202, 409, 409, 409]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM approvals WHERE status = 'pending'")).rows[0].n, 1);
    // 다른 제공은 상관없다
    assert.equal((await as(staff).post(`/api/provisions/${other}/delete`, { version: 0 })).status, 202);
  });

  it("담당자가 생명사랑 표시를 요청해 두면 같은 제공의 다른 요청은 막고, 제공이 바뀌었으면 승인하지 않는다", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const add = () => as(staff).post(`/api/provisions/${id}/lifelove-add`, { version: 0 });
    // 두 번 눌러 동시에 와도 하나만
    const both = await Promise.all([add(), add()]);
    assert.deepEqual(both.map((r) => r.status).sort(), [202, 409]);
    const approval = both.find((r) => r.status === 202)!.body.approval.id as number;
    const message = "이 제공에 생명사랑을 표시하는 승인 요청이 이미 기다리고 있어요.";
    assert.equal((await as(staff).get(`/api/stats/provisions/${id}`)).body.waiting, message);
    assert.equal((await as(staff).post(`/api/provisions/${id}/delete`, { version: 0 })).body.message, message);
    await as(manager).patch(`/api/provisions/${id}`, { version: 0, handledBy: "manager@example.com" });
    assert.equal((await as(manager).post(`/api/admin/approvals/${approval}/approve`)).body.error, "STALE");
    await as(manager).post(`/api/provisions/${id}/delete`, { version: 1 });
    assert.equal((await as(manager).post(`/api/admin/approvals/${approval}/approve`)).body.error, "TARGET_GONE");
    const seen = (await as(manager).get(`/api/admin/approvals/${approval}`)).body.approval;
    assert.equal(seen.targetGone, true);
    assert.equal((await as(staff).post(`/api/me/approvals/${approval}/cancel`)).status, 200);
  });

  it("같은 제공을 두 자리에서 동시에 고치면 하나만 된다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const c = await customer("사아자");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const [r1, r2, r3] = await Promise.all([
      as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b }),
      as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: c }),
      as(manager).post(`/api/provisions/${id}/delete`, { version: 0 }),
    ]);
    const ok = [r1, r2, r3].filter((r) => r.status === 200);
    assert.equal(ok.length, 1);
    for (const r of [r1, r2, r3]) if (r.status !== 200) assert.ok(["STALE", "PROVISION_NOT_FOUND"].includes(r.body.error), r.body.error);
    const visits = (await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM visits")).rows[0]!.n;
    assert.equal(visits, r3.status === 200 ? 0 : 1);
  });

  it("고객을 지우는 동안 그 고객의 제공을 고쳐도 멈추지 않는다", async () => {
    const a = await customer("가나다");
    const b = await customer("라마바");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const [del, edit] = await Promise.all([
      as(manager).post(`/api/customers/${a}/delete`, { version: (await pool.query("SELECT updated_at::text AS v FROM customers WHERE id = $1", [a])).rows[0].v }),
      as(manager).patch(`/api/provisions/${id}`, { version: 0, customerId: b }),
    ]);
    assert.ok([200, 204].includes(del.status) || del.status === 409, `${del.status} ${JSON.stringify(del.body)}`);
    assert.ok([200, 409].includes(edit.status), `${edit.status} ${JSON.stringify(edit.body)}`);
  });
});

describe("빠뜨린 생명사랑 표시 붙이기(#110)", () => {
  const row = async (id: number) => (await pool.query("SELECT * FROM provisions WHERE id = $1", [id])).rows[0];
  const add = (who: { cookie: string }, id: number, body: object = {}) => as(who).post(`/api/provisions/${id}/lifelove-add`, { version: 0, ...body });
  const lifeIds = async (quarter: string) => ((await as(staff).get("/api/stats/lifelove", { quarter })).body.lifelove as { id: number }[]).map((x) => x.id);
  const approve = (id: number) => as(manager).post(`/api/admin/approvals/${id}/approve`);
  const logs = async (type: string) => (await pool.query(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = $1`, [type])).rows;

  it("책임자는 바로 붙인다. 표시만 바뀌고, 명단과 창구에 바로 보이고, 감사 기록이 남는다", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-10T01:00:00Z", [["쌀", 1, 2]], { handledBy: "old@example.com" });
    const before = await row(id);
    const status = async () => (await as(staff).get(`/api/customers/${a}/provision-status`)).body.lifeloveThisQuarter;
    assert.equal(await status(), false);
    const r = await add(manager, id);
    assert.deepEqual([r.status, r.body], [200, { provision: { id, version: 1 } }]);
    const { lifelove, version: v, updated_at, updated_by, ...rest } = await row(id);
    assert.deepEqual([lifelove, v, updated_by], [true, 1, "manager@example.com"]);
    assert.deepEqual(updated_at, clock);
    const { lifelove: _l, version: _v, updated_at: _a, updated_by: _b, ...was } = before;
    assert.deepEqual(rest, was, "제공일시·처리자·합계·고객은 그대로");
    assert.deepEqual(await visitDays(a), ["2026-12-10"]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM provision_items WHERE provision_id = $1", [id])).rows[0].n, 1);
    assert.deepEqual(await lifeIds("2026-Q4"), [id]);
    assert.equal(await status(), true);
    assert.deepEqual(await logs("lifelove_add"), [{ actor: "manager@example.com", data: { provisionId: id, customerId: a, quarter: "2026-Q4", version: 1 } }]);
    const found = (await as(manager).get("/api/admin/audit-logs", { group: "provisions" })).body.logs as { type: string; subject: string }[];
    assert.equal(found.find((l) => l.type === "lifelove_add")?.subject, "가나다");
    // 다시 누르면 판이 달라졌고, 새 판으로 와도 이미 표시했다
    assert.equal((await add(manager, id)).body.error, "STALE");
    assert.equal((await add(manager, id, { version: 1 })).body.error, "ALREADY_LIFELOVE");
    assert.equal((await add(staff, id, { version: 1 })).body.error, "ALREADY_LIFELOVE");
  });

  it("분기는 붙이는 날이 아니라 제공한 날(한국 시간)로 정한다", async () => {
    clock = new Date("2027-01-05T01:00:00Z");
    const a = await customer("가나다");
    // 한국 시간으로 12월 31일 23:30과 1월 1일 0:30
    const last = await prov(a, "2026-12-31T14:30:00Z");
    const first = await prov(a, "2026-12-31T15:30:00Z");
    assert.equal((await add(manager, last)).status, 200);
    assert.equal((await add(manager, first)).status, 200, "다른 분기라 묻지 않는다");
    assert.deepEqual(await lifeIds("2026-Q4"), [last]);
    assert.deepEqual(await lifeIds("2027-Q1"), [first]);
  });

  it("옮겨 온 옛 기록에도 붙인다. 고객이 지워진 기록은 책임자만", async () => {
    const a = await customer("가나다");
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO provisions(customer_id, legacy_customer_id, customer_name, total, provided_at, legacy_id) VALUES ($1, 'old-1', '가나다', 3, '2026-08-03T01:00:00Z', 'p-1') RETURNING id`,
      [a],
    );
    const id = rows[0]!.id;
    assert.equal((await add(manager, id)).status, 200);
    assert.deepEqual([(await row(id)).quarter_key, (await row(id)).legacy_id], ["2026-Q3", "p-1"]);
    const b = await customer("라마바");
    const gone = await prov(b, "2026-12-10T01:00:00Z");
    await deleteCustomer(pool, b);
    assert.equal((await add(staff, gone)).status, 404);
    assert.equal((await add(manager, gone)).status, 200);
    const stopped = await prov(await customer("사아자", { status: "중단" }), "2026-12-10T01:00:00Z");
    assert.equal((await add(staff, stopped)).status, 404);
  });

  it("그 분기에 이미 받은 고객이면 한 번 더 묻고, 확인하면 붙이고 기록에 남긴다", async () => {
    const a = await customer("가나다");
    await prov(a, "2026-10-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const ask = await add(manager, id);
    assert.deepEqual([ask.status, ask.body.error, ask.body.details], [409, "CONFIRM_REQUIRED", { violations: [], lifeloveRepeat: { quarter: "2026-Q4" } }]);
    assert.equal((await row(id)).lifelove, false);
    assert.equal((await add(manager, id, { confirm: { lifeloveRepeat: true } })).status, 200);
    assert.equal((await logs("lifelove_add"))[0].data.lifeloveRepeat, true);
  });

  it("같은 고객의 두 제공에 동시에 붙여도 하나는 묻는다", async () => {
    const a = await customer("가나다");
    const p = await prov(a, "2026-11-10T01:00:00Z");
    const q = await prov(a, "2026-12-10T01:00:00Z");
    const both = await Promise.all([add(manager, p), add(manager, q)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  });

  it("창구에서 같은 고객의 생명사랑을 동시에 기록해도 한쪽은 묻는다", async () => {
    for (let i = 0; i < 6; i++) {
      const a = await customer(`가나다${i}`);
      const id = await prov(a, "2026-11-10T01:00:00Z");
      const product = (await pool.query<{ id: number }>("INSERT INTO products(name, category, price) VALUES ($1, '곡류', 1) RETURNING id", [`쌀${i}`])).rows[0]!.id;
      const counter = () => as(staff).post("/api/provisions", { requestId: randomUUID(), customerId: a, items: [{ productId: product, quantity: 1 }], lifelove: true });
      const both = await Promise.all(i % 2 ? [counter(), add(manager, id)] : [add(manager, id), counter()]);
      assert.equal(both.filter((r) => r.body.error === "CONFIRM_REQUIRED").length, 1, JSON.stringify(both.map((r) => [r.status, r.body])));
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM provisions WHERE customer_id = $1 AND lifelove", [a])).rows[0].n, 1);
    }
  });

  it("담당자는 승인 요청이 되고, 승인하면 붙는다", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const r = await add(staff, id);
    assert.equal(r.status, 202);
    assert.equal((await row(id)).lifelove, false);
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0];
    assert.equal(mine.type, "lifelove_add");
    assert.deepEqual(mine.payload, { version: 0, summary: { customerName: "가나다", providedAt: "2026-12-10T01:00:00.000Z" } });
    const notice = (await pool.query("SELECT detail FROM notifications WHERE kind = 'pending_approval'")).rows[0].detail;
    assert.deepEqual(notice, { approvalId: r.body.approval.id, type: "lifelove_add" });
    const seen = (await as(manager).get(`/api/admin/approvals/${r.body.approval.id}`)).body.approval;
    assert.equal(seen.provision.total, 1);
    assert.equal((await approve(r.body.approval.id)).status, 200);
    assert.deepEqual(await lifeIds("2026-Q4"), [id]);
    assert.deepEqual((await logs("approval_approved"))[0].data, { approvalId: r.body.approval.id, type: "lifelove_add", provisionId: id, customerId: a, quarter: "2026-Q4", version: 1 });
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM notifications WHERE kind = 'request_approved'")).rows[0].n, 1);
  });

  it("담당자에게도 요청할 때 묻고, 요청한 뒤에 겹친 것은 승인할 때 막는다", async () => {
    const a = await customer("가나다");
    const id = await prov(a, "2026-12-10T01:00:00Z");
    const r = await add(staff, id);
    const late = await prov(a, "2026-11-05T01:00:00Z", [["쌀", 1, 1]], { lifelove: true });
    const no = await approve(r.body.approval.id);
    assert.deepEqual([no.status, no.body.error], [409, "LIFELOVE_REPEAT"]);
    assert.match(no.body.message, /이 고객이 이 제공의 분기\(2026-Q4\)에 이미 생명사랑을 받았어요\. 거부/);
    assert.equal((await row(id)).lifelove, false);
    await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/reject`, {});
    assert.equal((await add(staff, id)).body.error, "CONFIRM_REQUIRED");
    const again = await add(staff, id, { confirm: { lifeloveRepeat: true } });
    assert.equal(again.status, 202);
    assert.deepEqual((await as(staff).get("/api/me/approvals")).body.approvals[0].payload.confirm, { lifeloveRepeat: true });
    assert.equal((await approve(again.body.approval.id)).status, 200);
    assert.deepEqual((await lifeIds("2026-Q4")).sort(), [id, late].sort());
  });
});
