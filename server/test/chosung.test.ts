import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { chosungPattern } from "../src/chosung.js";
import type { Pool } from "../src/db.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 초성 찾기(#104). 고객·상품·직원은 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let cookie: string;

const CUSTOMERS = ["홍길동", "홍가다", "한기대", "황 가-도", "김감사", "값진이", "까치내", "가치내", "이홍구다"];
const PRODUCTS = ["신 라면", "쌀라면", "소라맛", "상추무침"];

before(async () => {
  db = await createTestDb();
  pool = db.pool;
  app = createApp({ pool, origin: "local", logError: () => undefined, now: () => new Date("2026-12-16T01:00:00Z") });
  await pool.query(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('boss@example.com', '나책임', 'manager', 'active', now()), ('staff@example.com', '담당하나', 'staff', 'active', now())",
  );
  cookie = await signIn(pool, "boss@example.com");
  for (const name of CUSTOMERS) await pool.query("INSERT INTO customers(name, status, birth) VALUES ($1, '지원', '1950-01-02')", [name]);
  // 주소·비고에만 든 것은 초성으로 찾지 않는다.
  await pool.query("INSERT INTO customers(name, status, birth, region1, address, note) VALUES ('나머지', '지원', '1950-01-02', '홍길동', '홍길동 12', '홍길동 이웃')");
  for (const name of PRODUCTS) await pool.query("INSERT INTO products(name, category, price, barcode) VALUES ($1, '상라면', 1, '8801234567890')", [name]);
});
after(() => db.drop());

const get = async (path: string, q: Record<string, string | number>) => {
  const res = await request(app).get(path).set("Cookie", cookie).query(q);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
};
const names = (rows: { name: string }[]) => rows.map((r) => r.name).sort();

describe("초성을 정규식으로", () => {
  const hits = (q: string, list = CUSTOMERS) => list.filter((n) => new RegExp(chosungPattern(q)!).test(n.replace(/[\s-]/g, "")));

  it("홀로 쓴 자음은 그 자음으로 시작하는 글자 하나, 글자와 섞어도 된다", () => {
    assert.deepEqual(hits("ㅎㄱㄷ"), ["홍길동", "홍가다", "한기대", "황 가-도", "이홍구다"]);
    assert.deepEqual(hits("홍ㄱㄷ"), ["홍길동", "홍가다", "이홍구다"]);
    assert.deepEqual(hits("ㅎ길ㄷ"), ["홍길동"]);
  });
  it("쌍자음은 따로, 하나로 합쳐 들어온 자음 둘은 나눠 읽는다", () => {
    assert.deepEqual(hits("ㄲㅊ"), ["까치내"]);
    assert.deepEqual(hits("ㄱㅊ"), ["가치내"]);
    assert.equal(chosungPattern("ㄳ"), chosungPattern("ㄱㅅ"));
    assert.equal(chosungPattern("김ㄳ"), chosungPattern("김ㄱㅅ"));
    for (const [pair, two] of Object.entries({ ㄵ: "ㄴㅈ", ㄶ: "ㄴㅎ", ㄺ: "ㄹㄱ", ㄻ: "ㄹㅁ", ㄼ: "ㄹㅂ", ㄽ: "ㄹㅅ", ㄾ: "ㄹㅌ", ㄿ: "ㄹㅍ", ㅀ: "ㄹㅎ", ㅄ: "ㅂㅅ" }))
      assert.equal(chosungPattern(pair), chosungPattern(two), pair);
  });
  it("한 글자뿐이거나 자음이 없으면 초성 찾기가 아니다", () => {
    for (const q of ["", "ㅎ", " ㅎ ", "ㅏ", "ㅎ-", "홍길동", "1234", "ㅏㅏ"]) assert.equal(chosungPattern(q), null, q);
    assert.notEqual(chosungPattern("홍ㄱ"), null);
  });
  it("첫소리마다 그 첫소리로 시작하는 글자만 맞는다", () => {
    const starts = [..."가까나다따라마바빠사싸아자짜차카타파하"];
    const jamo = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"];
    jamo.forEach((j, i) => assert.deepEqual(starts.filter((s) => new RegExp(`^${chosungPattern(`${j}a`)}$`).test(`${s}a`)), [starts[i]], j));
    assert.match("힣a", new RegExp(chosungPattern("ㅎa")!));
  });
  it("정규식에서 뜻이 있는 글자도 글자 그대로 찾는다", () => {
    assert.match("(가).*[", new RegExp(chosungPattern("(ㄱ).*[")!));
    assert.doesNotMatch("가나다", new RegExp(chosungPattern("ㄱ.*")!));
  });
});

describe("초성 찾기 API", () => {
  it("창구의 고객 찾기는 이름 앞부분을 초성으로도 찾는다", async () => {
    const find = async (q: string) => names((await get("/api/customers/search", { q })).customers);
    assert.deepEqual(await find("ㅎㄱㄷ"), ["한기대", "홍가다", "홍길동", "황 가-도"], "가운데가 맞는 이홍구다는 아니다");
    assert.deepEqual(await find("홍ㄱㄷ"), ["홍가다", "홍길동"]);
    assert.deepEqual(await find("김ㄳ"), ["김감사"]);
    assert.deepEqual(await find("ㅎ"), [], "한 글자 초성으로는 찾지 않는다");
    assert.deepEqual(await find("ㅎ%"), []);
    assert.deepEqual(await find("ㅎ.*"), []);
    assert.deepEqual(await find("ㅎ("), [], "괄호를 넣어도 오류가 아니다");
  });

  it("고객 목록과 내보내기는 chosung=1일 때만, 이름에서만 초성으로 찾는다", async () => {
    const all = ["이홍구다", "한기대", "홍가다", "홍길동", "황 가-도"];
    const list = await get("/api/customers", { q: "ㅎㄱㄷ", chosung: 1 });
    assert.deepEqual(names(list.customers), all);
    assert.equal(list.total, all.length);
    assert.deepEqual(names((await get("/api/customers/export", { q: "ㅎㄱㄷ", chosung: 1 })).customers), all);
    // 낱말마다 본다: 초성과 생년월일.
    assert.deepEqual(names((await get("/api/customers", { q: "ㅎㄱㄷ 1950", chosung: 1 })).customers), all);
    assert.deepEqual(names((await get("/api/customers", { q: "ㅎ", chosung: 1 })).customers), []);
    // 전체 찾기(표시 없음)는 전과 같다.
    assert.equal((await get("/api/customers", { q: "ㅎㄱㄷ" })).total, 0);
    assert.equal((await get("/api/customers/export", { q: "ㅎㄱㄷ" })).customers.length, 0);
  });

  it("쪽을 넘겨도 초성으로 찾은 것만 이어진다", async () => {
    await pool.query("INSERT INTO customers(name, status, birth) SELECT '파' || chr(44032 + g) || '나', '지원', '1950-01-02' FROM generate_series(0, 59) g");
    const one = await get("/api/customers", { q: "ㅍㄱㄴ", chosung: 1 });
    const two = await get("/api/customers", { q: "ㅍㄱㄴ", chosung: 1, page: 2 });
    assert.deepEqual([one.total, one.customers.length, two.total, two.customers.length], [60, 50, 60, 10]);
    assert.equal(new Set([...one.customers, ...two.customers].map((c: { id: number }) => c.id)).size, 60);
    assert.equal((await get("/api/customers", { q: "ㅍㄱㄴ", chosung: 1, page: 9 })).total, 60);
    await pool.query("DELETE FROM customers WHERE name LIKE '파%'");
  });

  it("상품도 chosung=1일 때만, 이름에서만", async () => {
    assert.deepEqual(names((await get("/api/products", { q: "ㅅㄹㅁ", chosung: 1 })).products), ["소라맛", "신 라면"]);
    assert.deepEqual(names((await get("/api/products", { q: "ㅅㄻ", chosung: 1 })).products), ["소라맛", "신 라면"]);
    assert.deepEqual(names((await get("/api/products/export", { q: "ㅆㄹ", chosung: 1 })).products), ["쌀라면"]);
    assert.equal((await get("/api/products", { q: "ㅅㄹㅁ" })).total, 0);
    const found = await get("/api/products/search", { q: "ㄹㅁ", chosung: 1 });
    assert.deepEqual([names(found.products), found.total], [["소라맛", "신 라면", "쌀라면"], 3]);
    assert.deepEqual(await get("/api/products/search", { q: "ㄹㅁ" }), { products: [], total: 0 });
    // 띄어 적어도 이름 찾기에 나온 상품과 상품 탭의 수가 같다.
    for (const q of ["ㅅㄹ ㅁ", "ㅅ ㄹㅁ", "신 ㄹㅁ", "신 라"]) {
      const some = await get("/api/products/search", { q, chosung: 1 });
      assert.ok(some.total > 0, q);
      assert.deepEqual([names(some.products), some.total], [names((await get("/api/products", { q, chosung: 1 })).products), some.products.length], q);
    }
  });

  it("기록의 세 표는 고객·품목·처리자 이름에서. 정확히 일치면 이름 전체가 맞을 때만", async () => {
    const id = async (name: string) => (await pool.query<{ id: number }>("SELECT id FROM customers WHERE name = $1", [name])).rows[0]!.id;
    for (const [name, by, item] of [["홍길동", "boss@example.com", "신 라면"], ["이홍구다", "staff@example.com", "상추무침"]] as const) {
      const { rows } = await pool.query<{ id: number }>(
        "INSERT INTO provisions(customer_id, customer_name, customer_birth, total, provided_at, handled_by, lifelove, quarter_key) VALUES ($1, $2, '1950-01-02', 1, '2026-12-15T01:00:00Z', $3, true, '2026-Q4') RETURNING id",
        [await id(name), name, by],
      );
      await pool.query("INSERT INTO provision_items(provision_id, name, price, quantity) VALUES ($1, $2, 1, 1)", [rows[0]!.id, item]);
      await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-12-15', '26-27')", [await id(name)]);
    }
    const range = { from: "2026-12-01", to: "2026-12-16" };
    const provisions = async (q: object) => (await get("/api/stats/provisions", { ...range, ...q })).provisions.map((p: { customerName: string }) => p.customerName).sort();
    assert.deepEqual(await provisions({ q: "ㅎㄱㄷ" }), ["이홍구다", "홍길동"]);
    assert.deepEqual(await provisions({ q: "ㅎㄱㄷ", exact: 1 }), ["홍길동"]);
    assert.deepEqual(await provisions({ field: "name", fq: "홍ㄱㄷ", exact: 1 }), ["홍길동"]);
    assert.deepEqual(await provisions({ q: "ㅅㄹㅁ" }), ["홍길동"], "받은 것");
    assert.deepEqual(await provisions({ q: "ㄷㄷㅎ" }), ["이홍구다"], "처리자");
    assert.deepEqual(await provisions({ field: "birth", fq: "ㅎㄱㄷ" }), [], "이름이 아닌 칸");
    // 날짜로 읽을 때와 이름으로 읽을 때의 정리가 다른 말도 오류가 아니다.
    assert.equal((await get("/api/stats/visits", { ...range, q: "ㅎㄱ:" })).total, 0);
    assert.deepEqual(names((await get("/api/stats/visits", { ...range, q: "홍ㄱㄷ" })).visits), ["이홍구다", "홍길동"]);
    assert.equal((await get("/api/stats/visits/export", { ...range, q: "ㅇㅎ" })).visits.length, 1);
    assert.deepEqual(names((await get("/api/stats/lifelove", { quarter: "2026-Q4", q: "ㅇㅎㄱㄷ" })).lifelove), ["이홍구다"]);
    assert.deepEqual(names((await get("/api/stats/lifelove", { quarter: "2026-Q4", q: "ㅎ" })).lifelove), []);
  });

  it("감사 기록은 직원·고객·상품 이름에서. 로그인과 PC 이름은 그대로 든 것만", async () => {
    const { rows } = await pool.query<{ id: number }>("SELECT id FROM customers WHERE name = '홍길동'");
    const { rows: pc } = await pool.query<{ id: number }>("UPDATE devices SET name = '하가다 PC' RETURNING id");
    await pool.query("TRUNCATE audit_logs");
    await pool.query("INSERT INTO audit_logs(type, actor, data) VALUES ('device_renamed', NULL, $1)", [JSON.stringify({ device_id: pc[0]!.id })]);
    await pool.query("INSERT INTO audit_logs(type, actor, data) VALUES ('customer_update', 'staff@example.com', $1), ('product_deleted', 'boss@example.com', $2)", [
      JSON.stringify({ customerId: rows[0]!.id }),
      JSON.stringify({ name: "신 라면" }),
    ]);
    const types = async (q: string, who = "all") => (await get("/api/admin/audit-logs", { q, who })).logs.map((l: { type: string }) => l.type);
    assert.deepEqual(await types("ㅎㄱㄷ"), ["customer_update"]);
    assert.deepEqual(await types("하가다"), ["device_renamed"]);
    assert.deepEqual(await types("ㅅㄹㅁ"), ["product_deleted"]);
    assert.deepEqual(await types("ㄴㅊㅇ", "actor"), ["product_deleted"]);
    assert.deepEqual(await types("ㄷㄷㅎㄴ"), ["customer_update"]);
    assert.deepEqual(await types("ㅎ"), []);
  });
});
