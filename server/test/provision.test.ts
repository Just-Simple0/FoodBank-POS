import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { dayKey, kstDate, monthRange, periodKey, quarterKey } from "../src/kst.js";
import { categoryViolations, isEan13 } from "../src/points.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet, PEER_HEADER, peerFromHeader } from "./helpers/fake.js";

// 고객·상품·계정은 모두 가짜다(이름은 지어낸 것, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;
let clock: Date;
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
    `TRUNCATE notifications, audit_logs, devices, login_events, users, provision_exchanges, provision_items, provisions, visits,
              customers, products, category_policies RESTART IDENTITY CASCADE`,
  );
  net = new FakeTailnet();
  // 2026-12-16 10:00 KST
  clock = new Date("2026-12-16T01:00:00Z");
  app = createApp({ pool, whois: net, remoteAddressOf: peerFromHeader, maxDevicesPerUser: 3, logError: () => undefined, now: () => clock });
  staff = await makeUser("staff@example.com", "staff");
});

function as(ip: string) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set(PEER_HEADER, ip);
  return {
    get: (p: string) => wrap(agent.get(p)),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
  };
}
const api = () => as(staff.ip);

async function makeUser(login: string, role: "staff" | "manager") {
  await pool.query(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Test', $2, 'active', now())",
    [login, role],
  );
  const ip = net.addDevice(login);
  const me = await as(ip).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { ip, login };
}

async function customer(name: string, status = "지원", birth: string | null = "1950-01-02", phone: string | null = "01000000000") {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO customers(name, status, birth, phone_primary) VALUES ($1, $2, $3, $4) RETURNING id",
    [name, status, birth, phone],
  );
  return rows[0]!.id;
}

async function product(name: string, price: number, category = "", barcode: string | null = null) {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO products(name, price, category, barcode) VALUES ($1, $2, $3, $4) RETURNING id",
    [name, price, category, barcode],
  );
  return rows[0]!.id;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0]!.n;
}

function provide(customerId: number, items: { productId: number; quantity: number }[], extra: object = {}) {
  return api().post("/api/provisions", { requestId: randomUUID(), customerId, items, ...extra });
}

describe("날짜·점수 계산", () => {
  it("KST로 날짜·월·분기·회계연도를 정한다", () => {
    // UTC 12-31 16:00 = KST 2027-01-01 01:00
    const d = kstDate(new Date("2026-12-31T16:00:00Z"));
    assert.equal(dayKey(d), "2027-01-01");
    assert.deepEqual(monthRange(d), { start: "2027-01-01", end: "2027-02-01" });
    assert.equal(quarterKey(d), "2027-Q1");
    assert.equal(periodKey(d), "26-27");
    assert.equal(periodKey(kstDate(new Date("2027-02-28T15:30:00Z"))), "27-28");
    assert.deepEqual(monthRange(kstDate(new Date("2026-12-05T00:00:00Z"))), { start: "2026-12-01", end: "2027-01-01" });
  });

  it("분류 정책: 분류 모드는 합계, 가격 모드는 단가별, 꺼진 정책은 무시", () => {
    const items = [
      { category: "라면", priceTenths: 10, quantity: 2 },
      { category: " 라면", priceTenths: 10, quantity: 1 },
      { category: "과자", priceTenths: 5, quantity: 3 },
      { category: "과자", priceTenths: 10, quantity: 3 },
      { category: "음료", priceTenths: 10, quantity: 9 },
    ];
    const v = categoryViolations(items, [
      { category: "라면", mode: "category", limit: 2, active: true },
      { category: "과자", mode: "price", limit: 2, active: true },
      { category: "음료", mode: "category", limit: 1, active: false },
    ]);
    assert.deepEqual(v, [
      { category: "라면", mode: "category", limit: 2, quantity: 3 },
      { category: "과자", mode: "price", limit: 2, price: 0.5, quantity: 3 },
      { category: "과자", mode: "price", limit: 2, price: 1, quantity: 3 },
    ]);
  });

  it("EAN-13 검사", () => {
    assert.equal(isEan13("2000000099026"), true);
    assert.equal(isEan13("2000000099027"), false);
    assert.equal(isEan13("400638133393"), false);
    assert.equal(isEan13("400638133393a"), false);
  });
});

describe("고객 찾기", () => {
  it("지원 중인 고객만 이름 앞부분(공백·하이픈·대소문자 무시)으로 찾는다", async () => {
    await customer("김 가 나");
    await customer("김가다");
    await customer("김가라", "중단");
    await customer("이가나");
    await customer("Kim-Ann");
    const r = await api().get("/api/customers/search").query({ q: "김가" });
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.body.customers.map((c: { name: string }) => c.name),
      ["김 가 나", "김가다"],
    );
    assert.equal(r.body.customers[0].birth, "1950-01-02");
    const en = await api().get("/api/customers/search").query({ q: "kima" });
    assert.deepEqual(en.body.customers.map((c: { name: string }) => c.name), ["Kim-Ann"]);
    // LIKE 특수 문자는 글자 그대로
    const pct = await api().get("/api/customers/search").query({ q: "%" });
    assert.deepEqual(pct.body.customers, []);
  });

  it("승인 안 된 사람은 찾을 수 없다", async () => {
    const ip = net.addDevice("new@example.com");
    const r = await as(ip).get("/api/customers/search").query({ q: "김" });
    assert.equal(r.status, 403);
  });

  it("제공 상태: 이번 달 방문과 이번 분기 생명사랑", async () => {
    const c = await customer("박가나");
    const p = await product("쌀", 5);
    let s = await api().get(`/api/customers/${c}/provision-status`);
    assert.equal(s.status, 200);
    assert.equal(s.body.visitedThisMonth, null);
    assert.equal(s.body.lifeloveThisQuarter, false);
    assert.equal(s.body.quarter, "2026-Q4");
    // 창구 고객 찾기의 미리보기(주소·최근 방문). 방문은 방문표에만 있는 옛 기록도 본다.
    assert.equal(s.body.customer.address, "");
    assert.equal(s.body.lastVisit, null);
    assert.equal((await provide(c, [{ productId: p, quantity: 1 }], { lifelove: true })).status, 201);
    s = await api().get(`/api/customers/${c}/provision-status`);
    assert.equal(s.body.visitedThisMonth, "2026-12-16");
    assert.equal(s.body.lifeloveThisQuarter, true);
    assert.equal(s.body.lastProvision.total, 5);
    assert.equal(s.body.lastVisit, "2026-12-16");
    assert.equal((await api().get("/api/customers/9999/provision-status")).status, 404);
    assert.equal("category" in s.body.customer, false);
    // 담당자에게 지원 중이 아닌 고객은 없는 것과 같다. 책임자는 본다.
    const stopped = await customer("박중단", "중단");
    assert.equal((await api().get(`/api/customers/${stopped}/provision-status`)).status, 404);
    const mgr = await makeUser("mgr@example.com", "manager");
    const m = await as(mgr.ip).get(`/api/customers/${stopped}/provision-status`);
    assert.equal(m.status, 200);
    assert.equal(m.body.customer.status, "중단");
  });
});

describe("상품", () => {
  it("이름·바코드로 찾고 바코드로 하나를 고른다", async () => {
    await product("매운 라면", 1, "라면", "2000000099019");
    await product("라면사리", 0.5, "라면");
    await product("두유", 1.5, "음료");
    const r = await api().get("/api/products/search").query({ q: "라면" });
    assert.deepEqual(r.body.products.map((p: { name: string }) => p.name), ["라면사리", "매운 라면"]);
    const b = await api().get("/api/products/search").query({ q: "2000000099" });
    assert.deepEqual(b.body.products.map((p: { name: string }) => p.name), ["매운 라면"]);
    // total은 같은 말로 상품 탭에서 찾을 때의 수(탭은 분류와 바코드 가운데까지 찾는다)
    for (const q of ["라면", "음료", "0099", "2"]) {
      const total = (await api().get("/api/products").query({ q })).body.total;
      const found = (await api().get("/api/products/search").query({ q })).body;
      assert.equal(found.total, total, q);
      assert.ok(found.products.length <= total, q);
    }
    assert.equal((await api().get("/api/products/search").query({ q: "0099" })).body.total, 1);
    const one = await api().get("/api/products/barcode/2000000099019");
    assert.equal(one.body.product.price, 1);
    assert.equal((await api().get("/api/products/barcode/2000000099010")).status, 400);
    assert.equal((await api().get("/api/products/barcode/2000000099026")).status, 404);
    const cats = await api().get("/api/products/categories");
    assert.deepEqual(cats.body.categories, ["라면", "음료"]);
  });

  it("담당자도 상품을 바로 등록한다. 단가는 0.5점 단위, 바코드는 EAN-13, 중복 바코드는 409", async () => {
    const ok = await api().post("/api/products", { name: "참치캔", category: "통조림", price: 2.5, barcode: "2000000099026" });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.product.price, 2.5);
    assert.equal((await api().post("/api/products", { name: "x", price: 1.2 })).status, 400);
    assert.equal((await api().post("/api/products", { name: "x", price: 1, barcode: "2000000099027" })).status, 400);
    const dup = await api().post("/api/products", { name: "참치캔2", price: 1, barcode: "2000000099026" });
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error, "BARCODE_EXISTS");
    assert.equal(dup.body.details.product.name, "참치캔");
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'product_created'"), 1);
  });
});

describe("물품 제공", () => {
  it("제공하면 품목 스냅샷·방문·감사 기록이 한 번에 남는다", async () => {
    const c = await customer("최가나");
    const a = await product("쌀", 5, "곡류");
    const b = await product("두유", 1.5, "음료");
    // 같은 상품이 두 줄로 와도 하나로 합친다.
    const r = await provide(c, [
      { productId: a, quantity: 1 },
      { productId: b, quantity: 2 },
      { productId: b, quantity: 1 },
    ]);
    assert.equal(r.status, 201);
    assert.equal(r.body.provision.total, 9.5);
    assert.equal(r.body.provision.items.length, 2);
    assert.equal(r.body.provision.handledBy, "staff@example.com");
    assert.equal(r.body.provision.quarter, "2026-Q4");
    const v = await pool.query("SELECT visit_date, period_key, source FROM visits");
    assert.deepEqual(v.rows, [{ visit_date: "2026-12-16", period_key: "26-27", source: "app" }]);
    const log = await pool.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE type = 'provision_created'");
    assert.equal(log.rows.length, 1);
    assert.equal(JSON.stringify(log.rows[0]!.data).includes("최가나"), false);
    // 상품 단가가 나중에 바뀌어도 기록은 그대로
    await pool.query("UPDATE products SET price = 9 WHERE id = $1", [a]);
    const items = await pool.query("SELECT name, price FROM provision_items ORDER BY id");
    assert.deepEqual(items.rows, [
      { name: "쌀", price: "5.0" },
      { name: "두유", price: "1.5" },
    ]);
  });

  it("30점까지는 되고 넘으면 막는다", async () => {
    const c1 = await customer("가");
    const c2 = await customer("나");
    const p = await product("세트", 7.5);
    assert.equal((await provide(c1, [{ productId: p, quantity: 4 }])).status, 201);
    const over = await provide(c2, [
      { productId: p, quantity: 4 },
      { productId: await product("사탕", 0.5), quantity: 1 },
    ]);
    assert.equal(over.status, 409);
    assert.equal(over.body.error, "POINTS_OVER");
    assert.equal(over.body.details.total, 30.5);
  });

  it("한 달(KST 달력 월)에 한 번만. 다음 달 1일 0시(KST)부터 다시 된다", async () => {
    const c = await customer("다");
    const p = await product("쌀", 5);
    assert.equal((await provide(c, [{ productId: p, quantity: 1 }])).status, 201);
    clock = new Date("2026-12-31T14:59:00Z"); // KST 12-31 23:59
    const again = await provide(c, [{ productId: p, quantity: 1 }]);
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "MONTHLY_LIMIT");
    assert.equal(again.body.details.visitDate, "2026-12-16");
    clock = new Date("2026-12-31T15:00:00Z"); // KST 2027-01-01 00:00
    assert.equal((await provide(c, [{ productId: p, quantity: 1 }])).status, 201);
  });

  it("옛 기록이 방문표에만 있어도 월 제한에 걸린다", async () => {
    const c = await customer("라");
    const p = await product("쌀", 5);
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key, source) VALUES ($1, '2026-12-02', '26-27', 'legacy_visits')", [c]);
    const r = await provide(c, [{ productId: p, quantity: 1 }]);
    assert.equal(r.body.error, "MONTHLY_LIMIT");
  });

  it("지원 중이 아닌 고객, 없는 상품은 막는다", async () => {
    const stopped = await customer("마", "중단");
    const p = await product("쌀", 5);
    // 담당자에게는 지원 중이 아닌 고객이 있는지도, 상태도 알리지 않는다.
    const r = await provide(stopped, [{ productId: 9999, quantity: 1 }]);
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "CUSTOMER_NOT_FOUND");
    assert.doesNotMatch(r.body.message, /중단/);
    const mgr = await makeUser("boss@example.com", "manager");
    const m = await as(mgr.ip).post("/api/provisions", { requestId: randomUUID(), customerId: stopped, items: [{ productId: p, quantity: 1 }] });
    assert.equal(m.body.error, "CUSTOMER_NOT_SUPPORTED");
    const c = await customer("바");
    const gone = await provide(c, [{ productId: 9999, quantity: 1 }]);
    assert.equal(gone.body.error, "PRODUCT_GONE");
    assert.deepEqual(gone.body.details.productIds, [9999]);
    assert.equal(await count("SELECT count(*) AS n FROM provisions"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM visits"), 0);
  });

  it("분류 한도를 넘으면 확인을 받고, 확인하면 저장한다", async () => {
    const c = await customer("사");
    await pool.query("INSERT INTO category_policies(category, mode, limit_qty) VALUES ('라면', 'category', 2)");
    const p = await product("라면", 1, "라면");
    const first = await provide(c, [{ productId: p, quantity: 3 }]);
    assert.equal(first.status, 409);
    assert.equal(first.body.error, "CONFIRM_REQUIRED");
    assert.deepEqual(first.body.details.violations, [{ category: "라면", mode: "category", limit: 2, quantity: 3 }]);
    assert.equal(first.body.details.lifeloveRepeat, null);
    // 예전처럼 true만 보내면 받지 않는다(본 경고를 보내야 한다)
    assert.equal((await provide(c, [{ productId: p, quantity: 3 }], { confirm: { categoryLimits: true } })).status, 400);
    // 확인창을 보는 사이 정책이 바뀌면, 본 적 없는 경고는 건너뛰지 않고 다시 묻는다
    await pool.query("UPDATE category_policies SET limit_qty = 1 WHERE category = '라면'");
    const again = await provide(c, [{ productId: p, quantity: 3 }], { confirm: { categoryLimits: first.body.details.violations } });
    assert.equal(again.body.error, "CONFIRM_REQUIRED");
    assert.deepEqual(again.body.details.violations, [{ category: "라면", mode: "category", limit: 1, quantity: 3 }]);
    assert.equal(await count("SELECT count(*) AS n FROM provisions"), 0);
    const ok = await provide(c, [{ productId: p, quantity: 3 }], { confirm: { categoryLimits: again.body.details.violations } });
    assert.equal(ok.status, 201);
  });

  it("한도 0은 1로 본다", async () => {
    const c = await customer("아");
    await pool.query("INSERT INTO category_policies(category, mode, limit_qty) VALUES ('라면', 'category', 0)");
    const p = await product("라면", 1, "라면");
    assert.equal((await provide(c, [{ productId: p, quantity: 1 }])).status, 201);
  });

  it("생명사랑은 분기에 한 번. 다시 하면 확인을 받는다", async () => {
    const c = await customer("자");
    const p = await product("쌀", 5);
    clock = new Date("2026-10-05T01:00:00Z");
    assert.equal((await provide(c, [{ productId: p, quantity: 1 }], { lifelove: true })).status, 201);
    clock = new Date("2026-12-16T01:00:00Z");
    const again = await provide(c, [{ productId: p, quantity: 1 }], { lifelove: true });
    assert.equal(again.body.error, "CONFIRM_REQUIRED");
    assert.deepEqual(again.body.details.lifeloveRepeat, { quarter: "2026-Q4" });
    // 생명사랑 없이는 그냥 된다
    const plain = await provide(c, [{ productId: p, quantity: 1 }]);
    assert.equal(plain.status, 201);
  });

  it("같은 요청이 두 번 오면 한 번만 기록한다", async () => {
    const c = await customer("차");
    const p = await product("쌀", 5);
    const body = { requestId: randomUUID(), customerId: c, items: [{ productId: p, quantity: 1 }] };
    const [x, y] = await Promise.all([api().post("/api/provisions", body), api().post("/api/provisions", body)]);
    assert.deepEqual([x.status, y.status].sort(), [200, 201]);
    assert.equal(x.body.provision.id, y.body.provision.id);
    assert.equal(await count("SELECT count(*) AS n FROM provisions"), 1);
    const other = await customer("카");
    const reused = await api().post("/api/provisions", { ...body, customerId: other });
    assert.equal(reused.body.error, "REQUEST_REUSED");
  });

  it("다시 보낸 요청이어도 지원 중이 아닌 고객의 기록은 담당자에게 돌려주지 않는다", async () => {
    const c = await customer("타");
    const p = await product("쌀", 5);
    const body = { requestId: randomUUID(), customerId: c, items: [{ productId: p, quantity: 1 }] };
    assert.equal((await api().post("/api/provisions", body)).status, 201);
    assert.equal((await api().post("/api/provisions", body)).status, 200);
    await pool.query("UPDATE customers SET status = '중단' WHERE id = $1", [c]);
    const again = await api().post("/api/provisions", body);
    assert.equal(again.status, 404);
    assert.equal(again.body.error, "CUSTOMER_NOT_FOUND");
    assert.equal(again.body.provision, undefined);
    // 책임자는 처음 기록을 그대로 받는다.
    const mgr = await makeUser("boss@example.com", "manager");
    const m = await as(mgr.ip).post("/api/provisions", body);
    assert.equal(m.status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM provisions"), 1);
  });

  it("두 자리에서 같은 고객을 동시에 제공하면 하나만 된다", async () => {
    const c = await customer("타");
    const p = await product("쌀", 5);
    const rs = await Promise.all([provide(c, [{ productId: p, quantity: 1 }]), provide(c, [{ productId: p, quantity: 1 }])]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
    assert.equal(await count("SELECT count(*) AS n FROM provisions"), 1);
  });

  it("요청 값이 잘못되면 400", async () => {
    const c = await customer("파");
    const p = await product("쌀", 5);
    assert.equal((await provide(c, [])).status, 400);
    assert.equal((await provide(c, [{ productId: p, quantity: 0 }])).status, 400);
    assert.equal((await provide(c, [{ productId: p, quantity: 1.5 }])).status, 400);
    // 줄을 나눠도 한 상품은 999개까지(0점 상품을 무한히 담지 못하게).
    const free = await product("전단지", 0);
    const split = await provide(c, [
      { productId: free, quantity: 999 },
      { productId: free, quantity: 1 },
    ]);
    assert.equal(split.status, 400);
    assert.equal(split.body.error, "QTY_OVER");
    assert.equal((await api().post("/api/provisions", { requestId: "x", customerId: c, items: [{ productId: p, quantity: 1 }] })).status, 400);
    // NUL 글자는 DB 오류(500) 대신 400
    assert.equal((await api().get("/api/customers/search").query({ q: "가\u0000" })).status, 400);
    assert.equal((await api().get("/api/products/search").query({ q: "쌀\u0000" })).status, 400);
    assert.equal((await api().post("/api/products", { name: "쌀\u0000", price: 1 })).status, 400);
  });

  it("같은 요청 번호가 다른 고객으로 동시에 오면 하나는 409(500이 아님)", async () => {
    const a = await customer("차");
    const b = await customer("카");
    const p = await product("쌀", 5);
    const requestId = randomUUID();
    const send = (customerId: number) => api().post("/api/provisions", { requestId, customerId, items: [{ productId: p, quantity: 1 }] });
    const rs = await Promise.all([send(a), send(b)]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409]);
    assert.equal(rs.find((r) => r.status === 409)!.body.error, "REQUEST_REUSED");
  });
});

describe("이번 제공 비고(#33)", () => {
  it("비고는 비워 둘 수 있고, 적으면 고객 비고와 따로 남는다", async () => {
    const c = await customer("박구름");
    const rice = await product("쌀", 5);
    const empty = await provide(c, [{ productId: rice, quantity: 1 }]);
    assert.equal(empty.status, 201);
    assert.equal(empty.body.provision.note, "");

    clock = new Date("2027-01-05T01:00:00Z");
    const r = await provide(c, [{ productId: rice, quantity: 1 }], { note: "  쌀은 다음 방문 때\n드리기로\u2028함  " });
    assert.equal(r.status, 201);
    // 앞뒤 빈칸은 지우고 줄바꿈(유니코드 줄 구분자 포함)은 빈칸으로 바꿔 한 줄로 둔다.
    assert.equal(r.body.provision.note, "쌀은 다음 방문 때 드리기로 함");
    assert.equal(await count("SELECT count(*)::int AS n FROM customers WHERE note <> ''"), 0);
    // 감사 기록에는 비고 내용을 남기지 않고 적었는지만.
    const { rows } = await pool.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE type = 'provision_created' ORDER BY id");
    assert.equal(rows[0]!.data.note, undefined);
    assert.equal(rows[1]!.data.note, true);
    assert.ok(!JSON.stringify(rows[1]!.data).includes("드리기로"));

    const list = await api().get("/api/stats/provisions").query({ from: "2026-12-01", to: "2027-01-31", sort: "date", dir: "desc" });
    assert.deepEqual(
      list.body.provisions.map((p: { note: string }) => p.note),
      ["쌀은 다음 방문 때 드리기로 함", ""],
    );
    const exp = await api().get("/api/stats/provisions/export").query({ from: "2026-12-01", to: "2027-01-31", sort: "date", dir: "desc" });
    assert.equal(exp.body.provisions[0].note, "쌀은 다음 방문 때 드리기로 함");
  });

  it("비고는 200자까지. 넘거나 주민등록번호가 있으면 400이고 기록하지 않는다", async () => {
    const c = await customer("박구름");
    const rice = await product("쌀", 5);
    const long = await provide(c, [{ productId: rice, quantity: 1 }], { note: "가".repeat(201) });
    assert.equal(long.status, 400);
    const rrn = await provide(c, [{ productId: rice, quantity: 1 }], { note: "500102-1234567 확인함" });
    assert.equal(rrn.status, 400);
    const bad = await provide(c, [{ productId: rice, quantity: 1 }], { note: 12 });
    assert.equal(bad.status, 400);
    assert.equal(await count("SELECT count(*)::int AS n FROM provisions"), 0);
    const max = await provide(c, [{ productId: rice, quantity: 1 }], { note: "가".repeat(200) });
    assert.equal(max.status, 201);
    assert.equal(max.body.provision.note.length, 200);
    // DB도 200자를 넘는 비고를 받지 않는다.
    await assert.rejects(pool.query("UPDATE provisions SET note = repeat('가', 201)"), /provisions_note_length/);
  });

  it("교환하면서 비고를 고치거나, 품목은 그대로 두고 비고만 고친다. 고친 기록은 감사 기록에 전후 값으로 남는다", async () => {
    const c = await customer("박구름");
    const rice = await product("쌀", 5);
    const milk = await product("두유", 1.5);
    const tofu = await product("두부", 2);
    const r = await provide(c, [{ productId: rice, quantity: 2 }, { productId: milk, quantity: 1 }], { note: "두유 하나 더 원하심" });
    const prov = r.body.provision as { id: number; version: number; items: { id: number }[] };
    const ex = (version: number, items: object[], extra: object = {}) =>
      api().post(`/api/provisions/${prov.id}/exchange`, { version, items, ...extra });
    const same = [{ productId: rice, quantity: 2 }, { productId: milk, quantity: 1 }];

    // 비고를 보내지 않으면 그대로, 같은 비고를 보내도 바뀐 게 없다.
    assert.equal((await ex(prov.version, same)).body.error, "NO_CHANGE");
    assert.equal((await ex(prov.version, same, { note: " 두유 하나 더 원하심 " })).body.error, "NO_CHANGE");
    assert.equal((await ex(prov.version, same, { note: "가".repeat(201) })).status, 400);

    // 비고만 고치기: 판은 오르고 교환 기록은 남지 않는다.
    const onlyNote = await ex(prov.version, same, { note: "두유 대신 두부로 바꿔 달라고 하심" });
    assert.equal(onlyNote.status, 200);
    assert.equal(onlyNote.body.provision.note, "두유 대신 두부로 바꿔 달라고 하심");
    assert.equal(onlyNote.body.provision.version, prov.version + 1);
    assert.equal(onlyNote.body.provision.exchanges, 0);
    assert.equal(onlyNote.body.provision.total, 11.5);
    assert.equal(await count("SELECT count(*)::int AS n FROM provision_exchanges"), 0);

    // 품목을 바꾸며 비고를 그대로 두면(보내지 않음) 비고는 남는다.
    const swap = await ex(onlyNote.body.provision.version, [{ productId: rice, quantity: 2 }, { productId: tofu, quantity: 1 }]);
    assert.equal(swap.status, 200);
    assert.equal(swap.body.provision.note, "두유 대신 두부로 바꿔 달라고 하심");
    assert.equal(swap.body.provision.exchanges, 1);

    // 품목과 비고를 함께 바꾸고, 빈 글자로 비고를 지운다.
    const both = await ex(swap.body.provision.version, [{ productId: rice, quantity: 3 }], { note: "" });
    assert.equal(both.status, 200);
    assert.equal(both.body.provision.note, "");
    assert.equal(both.body.provision.exchanges, 2);

    const { rows } = await pool.query<{ actor: string; created_at: Date; data: Record<string, unknown> }>(
      "SELECT actor, created_at, data FROM audit_logs WHERE type = 'provision_note_changed' ORDER BY id",
    );
    assert.deepEqual(
      rows.map((x) => ({ actor: x.actor, data: x.data })),
      [
        { actor: "staff@example.com", data: { provision_id: prov.id, from: "두유 하나 더 원하심", to: "두유 대신 두부로 바꿔 달라고 하심" } },
        { actor: "staff@example.com", data: { provision_id: prov.id, from: "두유 대신 두부로 바꿔 달라고 하심", to: "" } },
      ],
    );
    assert.ok(rows.every((x) => x.created_at instanceof Date));
    assert.equal(await count("SELECT count(*)::int AS n FROM audit_logs WHERE type = 'provision_exchanged'"), 2);

    // 감사 로그 화면의 '물품 제공' 묶음에 보인다.
    const mgr = await makeUser("boss@example.com", "manager");
    const logs = await as(mgr.ip).get("/api/admin/audit-logs").query({ group: "provisions" });
    assert.equal(logs.status, 200);
    assert.ok(logs.body.logs.some((l: { type: string }) => l.type === "provision_note_changed"));
  });

  it("기록 탭의 고치기는 비고를 바꾸지 않는다", async () => {
    const c = await customer("박구름");
    const rice = await product("쌀", 5);
    const r = await provide(c, [{ productId: rice, quantity: 1 }], { note: "처음 비고" });
    const mgr = await makeUser("boss@example.com", "manager");
    const res = await request(app)
      .patch(`/api/provisions/${r.body.provision.id}`)
      .set(PEER_HEADER, mgr.ip)
      .send({ version: 0, handledBy: "boss@example.com", note: "몰래 바꾸기" });
    assert.equal(res.status, 200);
    const { rows } = await pool.query<{ note: string }>("SELECT note FROM provisions");
    assert.equal(rows[0]!.note, "처음 비고");
  });
});

describe("지운 제공의 요청 번호", () => {
  it("지운 제공을 같은 요청 번호로 다시 보내도 되살리지 않는다(직접 지우기·승인 뒤 지우기)", async () => {
    const mgr = await makeUser("boss@example.com", "manager");
    const boss = as(mgr.ip);
    const p = await product("쌀", 5);
    for (const viaApproval of [false, true]) {
      const c = await customer(viaApproval ? "승인" : "직접");
      const body = { requestId: randomUUID(), customerId: c, items: [{ productId: p, quantity: 1 }] };
      const first = await api().post("/api/provisions", body);
      assert.equal(first.status, 201);
      const { id, version } = first.body.provision as { id: number; version: number };
      if (viaApproval) {
        const req = await api().post(`/api/provisions/${id}/delete`, { version });
        assert.equal(req.status, 202);
        assert.equal((await boss.post(`/api/admin/approvals/${req.body.approval.id}/approve`)).status, 200);
      } else {
        assert.equal((await boss.post(`/api/provisions/${id}/delete`, { version })).status, 200);
      }
      const retry = await api().post("/api/provisions", body);
      assert.equal(retry.status, 409, viaApproval ? "승인 뒤" : "직접");
      assert.equal(retry.body.error, "REQUEST_DELETED");
      assert.equal(await count("SELECT count(*)::int AS n FROM provisions WHERE customer_id = $1", [c]), 0);
      assert.equal(await count("SELECT count(*)::int AS n FROM visits WHERE customer_id = $1", [c]), 0);
    }
  });
});

describe("교환", () => {
  async function setup() {
    const c = await customer("하");
    const rice = await product("쌀", 5, "곡류");
    const milk = await product("두유", 1.5, "음료");
    const r = await provide(c, [
      { productId: rice, quantity: 2 },
      { productId: milk, quantity: 2 },
    ]);
    assert.equal(r.status, 201);
    return { c, rice, milk, prov: r.body.provision as { id: number; version: number; items: { id: number; productId: number }[] } };
  }

  it("교환 목록은 합계·버전과 품목을 한 시점에서 읽는다", async () => {
    const { c, rice, prov } = await setup();
    const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const orig = proto.query;
    let fired = false;
    // 목록을 읽은 뒤 품목을 읽기 직전에 다른 자리에서 교환이 끝난 것처럼 바꾼다.
    proto.query = function (this: unknown, ...args: unknown[]) {
      const text = typeof args[0] === "string" ? args[0] : "";
      if (!fired && text.startsWith("SELECT id, provision_id")) {
        fired = true;
        return (async () => {
          await pool.query("UPDATE provision_items SET quantity = 5 WHERE provision_id = $1 AND product_id = $2", [prov.id, rice]);
          await pool.query("UPDATE provisions SET version = version + 1, total = 28 WHERE id = $1", [prov.id]);
          return orig.apply(this, args);
        })();
      }
      return orig.apply(this, args);
    };
    let l;
    try {
      l = await api().get("/api/provisions/exchangeable").query({ customerId: c });
    } finally {
      proto.query = orig;
    }
    assert.ok(fired);
    const got = l.body.provisions[0] as { version: number; total: number; items: { productId: number; quantity: number }[] };
    assert.equal(got.version, prov.version);
    assert.equal(got.items.find((i) => i.productId === rice)!.quantity, 2);
  });

  it("최근 50일 제공만 목록에 나온다", async () => {
    const { c, prov } = await setup();
    let l = await api().get("/api/provisions/exchangeable").query({ customerId: c });
    assert.deepEqual(l.body.provisions.map((p: { id: number }) => p.id), [prov.id]);
    clock = new Date(clock.getTime() + 51 * 24 * 3600 * 1000);
    l = await api().get("/api/provisions/exchangeable").query({ customerId: c });
    assert.deepEqual(l.body.provisions, []);
  });

  it("원래 합계 이상 30점 이하로 바꾸면 덮어쓰고 교환 기록을 남긴다. 방문·시각·생명사랑은 그대로", async () => {
    const { rice, milk, prov } = await setup();
    const tuna = await product("참치", 3);
    clock = new Date(clock.getTime() + 3 * 24 * 3600 * 1000);
    const r = await api().post(`/api/provisions/${prov.id}/exchange`, {
      version: prov.version,
      items: [
        { productId: rice, quantity: 2 },
        { productId: milk, quantity: 1 },
        { productId: tuna, quantity: 1 },
      ],
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.provision.total, 14.5);
    assert.equal(r.body.provision.version, 1);
    assert.equal(r.body.provision.exchanges, 1);
    assert.equal(r.body.provision.providedAt, "2026-12-16T01:00:00.000Z");
    const ex = await pool.query("SELECT from_total, to_total, by FROM provision_exchanges");
    assert.deepEqual(ex.rows, [{ from_total: "13.0", to_total: "14.5", by: "staff@example.com" }]);
    assert.equal(await count("SELECT count(*) AS n FROM visits"), 1);
    // 같은 version으로 또 보내면 STALE
    const stale = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items: [{ productId: rice, quantity: 3 }] });
    assert.equal(stale.body.error, "STALE");
  });

  it("원래 합계보다 적거나, 30점을 넘거나, 바뀐 게 없거나, 50일이 지났으면 막는다", async () => {
    const { rice, milk, prov } = await setup();
    const ex = (items: object[]) => api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items });
    assert.equal((await ex([{ productId: rice, quantity: 2 }])).body.error, "BELOW_ORIGINAL");
    assert.equal((await ex([{ productId: rice, quantity: 7 }])).body.error, "POINTS_OVER");
    const free = await product("전단지", 0);
    const split = await ex([
      { productId: rice, quantity: 2 },
      { productId: milk, quantity: 2 },
      { productId: free, quantity: 999 },
      { productId: free, quantity: 1 },
    ]);
    assert.equal(split.status, 400);
    assert.equal(split.body.error, "QTY_OVER");
    assert.equal(
      (
        await ex([
          { productId: milk, quantity: 2 },
          { productId: rice, quantity: 2 },
        ])
      ).body.error,
      "NO_CHANGE",
    );
    clock = new Date(clock.getTime() + 51 * 24 * 3600 * 1000);
    assert.equal((await ex([{ productId: rice, quantity: 3 }])).body.error, "EXCHANGE_WINDOW");
    assert.equal(await count("SELECT count(*) AS n FROM provision_exchanges"), 0);
  });

  it("원래 품목은 그때 단가로 계산하고, 지워진 상품도 원래 품목 id로 남길 수 있다", async () => {
    const { rice, milk, prov } = await setup();
    await pool.query("UPDATE products SET price = 9 WHERE id = $1", [rice]);
    await pool.query("DELETE FROM products WHERE id = $1", [milk]);
    const milkItem = prov.items.find((i) => i.productId === milk)!;
    const over = await api().post(`/api/provisions/${prov.id}/exchange`, {
      version: prov.version,
      items: [
        { productId: rice, quantity: 2 },
        { originalItemId: milkItem.id, quantity: 3 },
      ],
    });
    // 지워진 상품은 원래 수량보다 늘릴 수 없다.
    assert.equal(over.body.error, "KEPT_OVER");
    const r = await api().post(`/api/provisions/${prov.id}/exchange`, {
      version: prov.version,
      items: [
        { productId: rice, quantity: 3 },
        { originalItemId: milkItem.id, quantity: 2 },
      ],
    });
    assert.equal(r.status, 200);
    // 쌀은 지금 9점이 아니라 그때 5점으로 계산한다.
    assert.equal(r.body.provision.total, 18);
    const kept = r.body.provision.items.find((i: { name: string }) => i.name === "두유");
    assert.equal(kept.productId, null);
    assert.equal(kept.price, 1.5);
  });

  it("50일째까지는 교환된다", async () => {
    const { rice, prov } = await setup();
    clock = new Date(clock.getTime() + 50 * 24 * 3600 * 1000);
    const r = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items: [{ productId: rice, quantity: 3 }] });
    assert.equal(r.status, 200);
  });

  it("두 자리에서 같은 버전으로 동시에 교환하면 하나만 된다", async () => {
    const { rice, milk, prov } = await setup();
    const send = (q: number) =>
      api().post(`/api/provisions/${prov.id}/exchange`, {
        version: prov.version,
        items: [
          { productId: rice, quantity: 2 },
          { productId: milk, quantity: q },
        ],
      });
    const rs = await Promise.all([send(3), send(4)]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409]);
    assert.equal(rs.find((r) => r.status === 409)!.body.error, "STALE");
    assert.equal(await count("SELECT count(*) AS n FROM provision_exchanges"), 1);
  });

  it("상품 지우기와 교환이 겹쳐도 교착 없이 교환이 PRODUCT_GONE으로 끝난다", async () => {
    const { rice, milk, prov } = await setup();
    // 상품 지우기가 먼저 상품 줄을 잠근 상태를 만든다(지우기 경로와 같은 순서).
    const del = await pool.connect();
    try {
      await del.query("BEGIN");
      await del.query("LOCK TABLE products IN ROW EXCLUSIVE MODE");
      await del.query("SELECT id FROM products WHERE id = $1 FOR UPDATE", [rice]);
      const ex = api()
        .post(`/api/provisions/${prov.id}/exchange`, {
          version: prov.version,
          items: [
            { productId: rice, quantity: 2 },
            { productId: milk, quantity: 3 },
          ],
        })
        .then((r) => r);
      // 교환이 상품 잠금을 기다릴 때까지 기다린다.
      for (let i = 0; ; i++) {
        const w = await count(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> $1",
          [(await del.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid],
        );
        if (w > 0) break;
        assert.ok(i < 200, "교환이 잠금을 기다리지 않았어요");
        await new Promise((res) => setTimeout(res, 10));
      }
      // 지우기가 품목을 바꿔도(ON DELETE SET NULL) 교환이 품목을 잡고 있지 않아 막히지 않는다.
      await del.query("DELETE FROM products WHERE id = $1", [rice]);
      await del.query("COMMIT");
      const r = await ex;
      assert.equal(r.status, 409);
      assert.equal(r.body.error, "PRODUCT_GONE");
      assert.deepEqual(r.body.details.productIds, [rice]);
    } finally {
      await del.query("ROLLBACK").catch(() => undefined);
      del.release();
    }
    assert.equal(await count("SELECT count(*) AS n FROM provision_exchanges"), 0);
    assert.equal(await count("SELECT count(*) AS n FROM provision_items WHERE provision_id = $1", [prov.id]), 2);
  });

  it("담당자는 지원 중이 아닌 고객의 제공을 보거나 교환할 수 없다(책임자는 된다)", async () => {
    const { c, rice, prov } = await setup();
    await pool.query("UPDATE customers SET status = '중단' WHERE id = $1", [c]);
    const list = await api().get("/api/provisions/exchangeable").query({ customerId: c });
    assert.equal(list.status, 404);
    const ex = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items: [{ productId: rice, quantity: 3 }] });
    assert.equal(ex.status, 404);
    // 고객 기록이 지워진 제공도 담당자는 못 건드린다.
    await pool.query("UPDATE provisions SET customer_id = NULL WHERE id = $1", [prov.id]);
    const orphan = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items: [{ productId: rice, quantity: 3 }] });
    assert.equal(orphan.status, 404);
    const mgr = await makeUser("boss@example.com", "manager");
    const m = await as(mgr.ip).post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items: [{ productId: rice, quantity: 3 }] });
    assert.equal(m.status, 200);
  });

  it("분류 한도 초과는 확인을 받는다", async () => {
    const { rice, milk, prov } = await setup();
    await pool.query("INSERT INTO category_policies(category, mode, limit_qty) VALUES ('음료', 'category', 2)");
    const items = [
      { productId: rice, quantity: 2 },
      { productId: milk, quantity: 3 },
    ];
    const r = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items });
    assert.equal(r.body.error, "CONFIRM_REQUIRED");
    await pool.query("UPDATE category_policies SET mode = 'price' WHERE category = '음료'");
    const again = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items, confirm: { categoryLimits: r.body.details.violations } });
    assert.equal(again.body.error, "CONFIRM_REQUIRED");
    const ok = await api().post(`/api/provisions/${prov.id}/exchange`, { version: prov.version, items, confirm: { categoryLimits: again.body.details.violations } });
    assert.equal(ok.status, 200);
  });
});
