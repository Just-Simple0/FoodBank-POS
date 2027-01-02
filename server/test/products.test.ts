import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { MAX_PRODUCT_IMPORT_ROWS, normalizeProductRow, type ProductImportRow } from "../src/product-import.js";
import { isEan13 } from "../src/points.js";
import { randomStoreBarcode, storeBarcodeMaker, withCheckDigit } from "../src/store-barcode.js";
import { AUDIT_DATA, createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 상품·계정은 모두 가짜다(지어낸 상품, 200으로 시작하는 바코드, example.com, 100.64.0.0/10).
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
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
    `TRUNCATE approvals, notifications, audit_logs, devices, login_events, users, provision_exchanges, provision_items, provisions, visits,
              customers, products, category_policies RESTART IDENTITY CASCADE`,
  );
  const clock = new Date("2026-12-16T01:00:00Z");
  app = createApp({ pool, origin: "local", logError: () => undefined, now: () => clock });
  staff = await makeUser("staff@example.com", "staff");
  manager = await makeUser("boss@example.com", "manager");
});

function as(who: { cookie: string }) {
  const agent = request(app);
  const wrap = (r: request.Test) => r.set("Cookie", who.cookie);
  return {
    get: (p: string) => wrap(agent.get(p)),
    post: (p: string, body?: object) => wrap(agent.post(p)).send(body ?? {}),
    patch: (p: string, body?: object) => wrap(agent.patch(p)).send(body ?? {}),
    put: (p: string, body?: object) => wrap(agent.put(p)).send(body ?? {}),
  };
}

async function makeUser(login: string, role: "staff" | "manager") {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, 'Test', $2, 'active', now())", [login, role]);
  const cookie = await signIn(pool, login);
  const me = await as({ cookie }).get("/api/me");
  assert.equal(me.body.state, "ok");
  return { cookie, login };
}

/** 앞 12자리에 EAN-13 확인 숫자를 붙인다. */
function ean(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return first12 + String((10 - (sum % 10)) % 10);
}
const B1 = ean("200000000001");
const B2 = ean("200000000002");
const B3 = ean("200000000003");

async function product(name: string, price: number, category = "", barcode: string | null = null) {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO products(name, price, category, barcode) VALUES ($1, $2, $3, $4) RETURNING id",
    [name, price, category, barcode],
  );
  return rows[0]!.id;
}

async function versionOf(id: number): Promise<string> {
  const { rows } = await pool.query<{ v: string }>("SELECT updated_at::text AS v FROM products WHERE id = $1", [id]);
  return rows[0]!.v;
}

async function count(sql: string, params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(sql, params);
  return rows[0]!.n;
}

const row = (over: Partial<ProductImportRow> & { row: number }): ProductImportRow => ({
  name: "",
  category: "",
  price: "",
  barcode: "",
  broken: [],
  ...over,
});

describe("창구가 미리 받아 두는 상품 전체", () => {
  it("만든 차례로 모두 주고, 그대로면 목록 없이 답한다. 넣거나 고치거나 지우면 지문이 달라져 새로 준다", async () => {
    const a = await product("쌀", 5, "곡류", B1);
    await product("옛 쌀", 4, "곡류", B1);
    const get = async (tag?: string) => (await as(staff).get(`/api/products/catalog${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`)).body;
    const first = await get();
    assert.deepEqual(first.products.map((p: { id: number; name: string; barcode: string }) => [p.id, p.name, p.barcode]), [[a, "쌀", B1], [a + 1, "옛 쌀", B1]]);
    assert.deepEqual(Object.keys(first.products[0]).sort(), ["barcode", "category", "id", "name", "price"]);
    assert.deepEqual(await get(first.tag), { tag: first.tag });
    // 창구를 볼 때마다 함께 오는 지문과 같다
    const counter = async () => (await as(manager).get("/api/counter")).body.products;
    assert.equal(await counter(), first.tag);

    const tags = [first.tag];
    // 고친 시각(updated_at)을 적지 않는 쪽에서 바꿔도 놓치지 않는다
    for (const sql of ["UPDATE products SET price = 6 WHERE id = 1", "DELETE FROM products WHERE id = 2", "INSERT INTO products(name, price) VALUES ('새 상품', 1)"]) {
      await pool.query(sql);
      const now = await get(tags.at(-1));
      assert.ok(now.products, sql);
      assert.equal(await counter(), now.tag);
      tags.push(now.tag);
    }
    assert.equal(new Set(tags).size, 4);
    assert.deepEqual((await get()).products.map((p: { name: string; price: number }) => [p.name, p.price]), [["쌀", 6], ["새 상품", 1]]);
  });

  it("상품이 없으면 빈 목록이고, 목록은 줄여 보낸다. 받는 쪽이 못 풀면 그대로 보낸다", async () => {
    assert.deepEqual((await as(staff).get("/api/products/catalog")).body.products, []);
    await pool.query("INSERT INTO products(name, category, price) SELECT '가짜 상품 ' || g, '곡류', 1 FROM generate_series(1, 500) g");
    const ask = (how: string) => as(staff).get("/api/products/catalog").set("Accept-Encoding", how);
    const plain = await ask("identity");
    assert.equal(plain.headers["content-encoding"], undefined);
    for (const how of ["br", "gzip"]) {
      const r = await ask(how);
      assert.equal(r.headers["content-encoding"], how);
      assert.match(r.headers["content-type"] ?? "", /application\/json/);
      assert.match(r.headers.vary ?? "", /Accept-Encoding/i);
      assert.equal(r.headers["cache-control"], "no-store");
      assert.ok(Number(r.headers["content-length"]) < plain.text.length / 5);
      assert.deepEqual(r.body, plain.body);
    }
  });

  it("비밀값이 오가는 길(관리, PIN, 내 상태)의 답은 크더라도 줄이지 않는다", async () => {
    for (let i = 0; i < 40; i++) await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, pin_hash) VALUES ($1, $2, 'staff', 'active', 'fake')", [`u${i}@example.com`, `가짜 직원 ${i}`]);
    for (const p of ["/api/admin/users", "/api/pin/staff"]) {
      const r = await as(manager).get(p).set("Accept-Encoding", "br, gzip");
      assert.equal(r.status, 200);
      assert.ok(r.text.length > 1400, p);
      assert.equal(r.headers["content-encoding"], undefined, p);
    }
  });
});

describe("상품 목록", () => {
  it("이름·분류·바코드로 찾고, 분류·미분류·겹친 바코드로 거르고, 정렬하고, 쪽을 나눈다", async () => {
    await product("매운 라면", 1, "라면", B1);
    await product("라면사리", 0.5, "라면");
    await product("두유", 1.5, "음료", B2);
    await product("옛 두유", 1.5, "음료", B2);
    await product("휴지", 2, "");

    const all = await as(staff).get("/api/products");
    assert.equal(all.status, 200);
    assert.equal(all.body.total, 5);
    assert.equal(all.body.duplicateBarcodes, 2);
    assert.equal(all.body.duplicateBarcodeCodes, 1);
    assert.equal(all.body.missingBarcodes, 2);
    assert.deepEqual(all.body.products.map((p: { name: string }) => p.name), ["두유", "라면사리", "매운 라면", "옛 두유", "휴지"]);
    assert.equal(typeof all.body.products[0].version, "string");

    const q = await as(staff).get("/api/products").query({ q: "라면", sort: "name", dir: "asc" });
    assert.deepEqual(q.body.products.map((p: { name: string }) => p.name), ["라면사리", "매운 라면"]);
    const two = await as(staff).get("/api/products").query({ q: "매운 라면" });
    assert.deepEqual(two.body.products.map((p: { name: string }) => p.name), ["매운 라면"]);
    const bc = await as(staff).get("/api/products").query({ q: B1.slice(8) });
    assert.deepEqual(bc.body.products.map((p: { name: string }) => p.name), ["매운 라면"]);
    const cat = await as(staff).get("/api/products").query({ category: "음료" });
    assert.equal(cat.body.total, 2);
    const none = await as(staff).get("/api/products").query({ uncategorized: "1" });
    assert.deepEqual(none.body.products.map((p: { name: string }) => p.name), ["휴지"]);
    const dup = await as(staff).get("/api/products").query({ dup: "1", sort: "name", dir: "asc" });
    assert.deepEqual(dup.body.products.map((p: { name: string; duplicateBarcode: boolean }) => [p.name, p.duplicateBarcode]), [
      ["두유", true],
      ["옛 두유", true],
    ]);
    const nobc = await as(staff).get("/api/products").query({ nobc: "1", sort: "name", dir: "asc" });
    assert.deepEqual(nobc.body.products.map((p: { name: string }) => p.name), ["라면사리", "휴지"]);
    assert.equal((await as(staff).get("/api/products/export").query({ nobc: "1" })).body.products.length, 2);
    // 처음 순서는 이름순: 숫자, 영문, 한글 ㄱㄴㄷ. 방금 추가한 것은 first=로 맨 앞에
    const ids = new Map<string, number>();
    for (const name of ["혼합 견과", "3분 카레", "Milk 1L", "가래떡"]) {
      const { rows } = await pool.query("INSERT INTO products(name, category, price) VALUES ($1, '순서', 1) RETURNING id", [name]);
      ids.set(name, rows[0]!.id);
    }
    const names = async (q: Record<string, string>) => (await as(staff).get("/api/products").query({ category: "순서", ...q })).body.products.map((p: { name: string }) => p.name);
    assert.deepEqual(await names({}), ["3분 카레", "Milk 1L", "가래떡", "혼합 견과"]);
    assert.deepEqual(await names({ dir: "desc" }), ["혼합 견과", "가래떡", "Milk 1L", "3분 카레"]);
    assert.deepEqual(await names({ first: String(ids.get("혼합 견과")) }), ["혼합 견과", "3분 카레", "Milk 1L", "가래떡"]);
    // 여럿이면 이름순이 아니라 적힌 차례 그대로
    assert.deepEqual(await names({ first: ["혼합 견과", "Milk 1L", "3분 카레"].map((n) => ids.get(n)).join(",") }), ["혼합 견과", "Milk 1L", "3분 카레", "가래떡"]);
    assert.equal((await as(staff).get("/api/products").query({ first: "1;2" })).status, 400);
    await pool.query("DELETE FROM products WHERE category = '순서'");
    const byPrice = await as(staff).get("/api/products").query({ sort: "price", dir: "asc" });
    assert.equal(byPrice.body.products[0].name, "라면사리");
    // 글자 그대로 찾는다(LIKE 특수 문자)
    assert.equal((await as(staff).get("/api/products").query({ q: "%" })).body.total, 0);
    assert.equal((await as(staff).get("/api/products").query({ sort: "nope" })).status, 400);
  });

  it("지난 쪽을 보면 전체 수를 따로 센다", async () => {
    for (let i = 0; i < 3; i++) await product(`상품${i}`, 1);
    const r = await as(staff).get("/api/products").query({ page: 2 });
    assert.equal(r.body.total, 3);
    assert.deepEqual(r.body.products, []);
  });

  it("내보내기는 같은 조건으로 전체를 준다", async () => {
    await product("매운 라면", 1, "라면", B1);
    await product("두유", 1.5, "음료");
    const r = await as(staff).get("/api/products/export").query({ category: "라면" });
    assert.deepEqual(r.body.products, [{ id: 1, name: "매운 라면", category: "라면", price: 1, barcode: B1 }]);
  });
});

describe("상품 고치기·지우기", () => {
  it("담당자도 고친다. 이름·분류의 공백을 정리하고 감사 기록에 바뀐 칸을 남긴다", async () => {
    const id = await product("두유", 1.5, "음료", B1);
    const v = await versionOf(id);
    const r = await as(staff).patch(`/api/products/${id}`, {
      version: v,
      product: { name: "  검은콩   두유 ", category: " 음료 ", price: 2, barcode: B1 },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.product, { id, name: "검은콩 두유", category: "음료", price: 2, barcode: B1 });
    const { rows } = await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'product_updated'`);
    assert.deepEqual(rows[0].data, {
      product_id: id,
      fields: ["name", "price"],
      before: { name: "두유", price: 1.5 },
      after: { name: "검은콩 두유", price: 2 },
    });
    // 같은 판으로 다시 고치면 막는다
    const again = await as(staff).patch(`/api/products/${id}`, { version: v, product: { name: "x", category: "", price: 1, barcode: null } });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "STALE");
  });

  it("바뀐 게 없거나 입력이 틀리면 400, 없는 상품은 404", async () => {
    const id = await product("두유", 1.5, "음료");
    const v = await versionOf(id);
    const same = await as(staff).patch(`/api/products/${id}`, { version: v, product: { name: "두유", category: "음료", price: 1.5, barcode: null } });
    assert.equal(same.body.error, "NO_CHANGES");
    const bad = await as(staff).patch(`/api/products/${id}`, { version: v, product: { name: "두유", price: 1.2 } });
    assert.equal(bad.status, 400);
    const badCode = await as(staff).patch(`/api/products/${id}`, { version: v, product: { name: "두유", price: 1, barcode: "2000000000010" } });
    assert.equal(badCode.status, 400);
    assert.equal((await as(staff).patch("/api/products/999", { version: v, product: { name: "두유", price: 1 } })).status, 404);
  });

  it("다른 상품이 쓰는 바코드로는 못 바꾸지만, 옛 데이터의 겹친 바코드는 그대로 두고 고칠 수 있다", async () => {
    const a = await product("두유", 1.5, "음료", B1);
    const b = await product("옛 두유", 1.5, "음료", B1);
    await product("라면", 1, "라면", B2);
    const keep = await as(staff).patch(`/api/products/${b}`, { version: await versionOf(b), product: { name: "옛 두유", category: "음료", price: 1, barcode: B1 } });
    assert.equal(keep.status, 200);
    const taken = await as(staff).patch(`/api/products/${a}`, { version: await versionOf(a), product: { name: "두유", category: "음료", price: 1.5, barcode: B2 } });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.error, "BARCODE_EXISTS");
    assert.equal(taken.body.details.product.name, "라면");
    assert.equal(typeof taken.body.details.product.createdAt, "string");
    const fresh = await as(staff).patch(`/api/products/${a}`, { version: await versionOf(a), product: { name: "두유", category: "음료", price: 1.5, barcode: B3 } });
    assert.equal(fresh.status, 200);
    const cleared = await as(staff).patch(`/api/products/${b}`, { version: await versionOf(b), product: { name: "옛 두유", category: "음료", price: 1, barcode: "" } });
    assert.equal(cleared.status, 400);
    assert.equal(cleared.body.error, "BARCODE_REQUIRED");
    assert.equal(await count("SELECT count(*) AS n FROM products WHERE id = $1 AND barcode = $2", [b, B1]), 1);
  });

  it("바코드는 꼭 있어야 한다: 비우고 추가하면 막고, 바코드 없는 옛 상품은 넣어야 고쳐진다", async () => {
    for (const barcode of [undefined, null, "", " - "]) {
      const r = await as(staff).post("/api/products", { name: "반찬 세트", category: "신선", price: 3, barcode });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, "BARCODE_REQUIRED");
      assert.equal(r.body.message, "바코드를 찍거나 바코드 만들기를 눌러 주세요.");
    }
    assert.equal(await count("SELECT count(*) AS n FROM products"), 0);
    const id = await product("반찬 세트", 3, "신선");
    const v = await versionOf(id);
    const no = await as(staff).patch(`/api/products/${id}`, { version: v, product: { name: "반찬 세트", category: "신선", price: 2, barcode: null } });
    assert.equal(no.body.error, "BARCODE_REQUIRED");
    const ok = await as(staff).patch(`/api/products/${id}`, { version: v, product: { name: "반찬 세트", category: "신선", price: 2, barcode: B1 } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.version, await versionOf(id), "이어서 고칠 수 있게 새 판을 준다");
    // 바코드 없는 옛 상품도 창구에서 이름으로 찾아 담을 수 있다
    await product("옛 떡", 1);
    assert.equal((await as(staff).get("/api/products/search").query({ q: "옛 떡" })).body.products.length, 1);
  });

  it("이름·분류를 그대로 두면 옛 데이터의 글자(겹친 띄어쓰기)도 그대로 둔다", async () => {
    const id = await product("옛  두유", 1, "음료  수", B1);
    const r = await as(staff).patch(`/api/products/${id}`, {
      version: await versionOf(id),
      product: { name: "옛  두유", category: "음료  수", price: 1.5, barcode: B1 },
    });
    assert.equal(r.status, 200);
    const { rows } = await pool.query("SELECT name, category, price::text AS price FROM products WHERE id = $1", [id]);
    assert.deepEqual(rows[0], { name: "옛  두유", category: "음료  수", price: "1.5" });
    // 바꾸면 새 규칙으로 정리한다
    const r2 = await as(staff).patch(`/api/products/${id}`, {
      version: await versionOf(id),
      product: { name: "옛  두유", category: " 음료 ", price: 1.5, barcode: B1 },
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.product.category, "음료");
    const long = await as(staff).patch(`/api/products/${id}`, {
      version: await versionOf(id),
      product: { name: "옛  두유", category: "가".repeat(31), price: 1.5, barcode: B1 },
    });
    assert.equal(long.status, 400);
  });

  it("책임자는 바로 지운다. 지난 제공 기록의 품목은 이름·점수로 남는다", async () => {
    const id = await product("두유", 1.5, "음료", B1);
    const { rows: pv } = await pool.query<{ id: number }>("INSERT INTO provisions(customer_name, total, provided_at) VALUES ('가짜', 1.5, now()) RETURNING id");
    await pool.query("INSERT INTO provision_items(provision_id, product_id, name, category, price, quantity) VALUES ($1, $2, '두유', '음료', 1.5, 1)", [pv[0]!.id, id]);
    const v = await versionOf(id);
    assert.equal((await as(manager).post(`/api/products/${id}/delete`, { version: "x" })).body.error, "STALE");
    const ok = await as(manager).post(`/api/products/${id}/delete`, { version: v });
    assert.equal(ok.status, 200);
    assert.equal(await count("SELECT count(*) AS n FROM products"), 0);
    const { rows } = await pool.query("SELECT product_id, name, price FROM provision_items");
    assert.deepEqual(rows[0], { product_id: null, name: "두유", price: "1.5" });
    const { rows: logs } = await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'product_deleted'`);
    assert.deepEqual(logs[0].data, { product_id: id, name: "두유", category: "음료", price: 1.5, barcode: B1 });
    assert.equal((await as(manager).post(`/api/products/${id}/delete`, { version: v })).status, 404);
  });

  it("담당자의 지우기는 승인 요청. 책임자가 승인하면 지워지고, 요청은 내 정보에서 보인다", async () => {
    const id = await product("두유", 1.5, "음료", B1);
    const v = await versionOf(id);
    assert.equal((await as(staff).post(`/api/products/${id}/delete`, { version: "x" })).body.error, "STALE");
    const r = await as(staff).post(`/api/products/${id}/delete`, { version: v });
    assert.equal(r.status, 202);
    assert.equal(await count("SELECT count(*) AS n FROM products"), 1, "요청만으로는 지우지 않는다");
    // 같은 상품의 요청이 기다리는 동안에는 또 보내지 않는다
    const again = await as(staff).post(`/api/products/${id}/delete`, { version: v });
    assert.equal(again.status, 409);
    assert.equal(again.body.error, "ALREADY_REQUESTED");
    assert.equal(await count("SELECT count(*) AS n FROM approvals"), 1);

    const mine = (await as(staff).get("/api/me/approvals")).body.approvals[0];
    assert.equal(mine.type, "product_delete");
    assert.equal(mine.targetId, id);
    assert.deepEqual(mine.payload, { version: v, name: "두유", category: "음료", price: 1.5, barcode: B1 });
    const req = (await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'approval_requested'`)).rows[0].data;
    assert.deepEqual(req, { approvalId: r.body.approval.id, type: "product_delete", productId: id });
    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 1);

    const ok = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body.approval.result, { productId: id });
    assert.equal(await count("SELECT count(*) AS n FROM products"), 0);
    const { rows: logs } = await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'product_deleted'`);
    assert.deepEqual(logs[0].data, { product_id: id, name: "두유", category: "음료", price: 1.5, barcode: B1, approval_id: r.body.approval.id });
    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 0);
  });

  it("요청한 뒤 상품이 고쳐졌거나 지워졌으면 승인해도 반영하지 않는다", async () => {
    const id = await product("두유", 1.5, "음료");
    const r = await as(staff).post(`/api/products/${id}/delete`, { version: await versionOf(id) });
    assert.equal(r.status, 202);
    const edit = await as(staff).patch(`/api/products/${id}`, { version: await versionOf(id), product: { name: "두유 큰 것", category: "음료", price: 2, barcode: B1 } });
    assert.equal(edit.status, 200);
    const late = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`);
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "STALE");
    assert.equal(await count("SELECT count(*) AS n FROM products"), 1);
    assert.equal((await pool.query("SELECT status FROM approvals WHERE id = $1", [r.body.approval.id])).rows[0].status, "pending");
    // 그사이 상품이 지워졌으면 TARGET_GONE(직접 SQL로 지워 기다리는 요청이 남은 경우)
    await pool.query("DELETE FROM products WHERE id = $1", [id]);
    assert.equal((await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/approve`)).body.error, "TARGET_GONE");
    const rej = await as(manager).post(`/api/admin/approvals/${r.body.approval.id}/reject`, { note: "이미 지움" });
    assert.equal(rej.body.approval.status, "rejected");
    // 없는 상품은 요청도 404
    assert.equal((await as(staff).post(`/api/products/${id}/delete`, { version: "x" })).status, 404);
  });

  it("책임자가 직접 지우면 그 상품의 기다리는 지우기 요청은 거절로 닫히고 알림도 닫힌다", async () => {
    const id = await product("두유", 1.5, "음료");
    const other = await product("라면", 1, "면류");
    const r = await as(staff).post(`/api/products/${id}/delete`, { version: await versionOf(id) });
    const keep = await as(staff).post(`/api/products/${other}/delete`, { version: await versionOf(other) });
    assert.equal((await as(manager).post(`/api/products/${id}/delete`, { version: await versionOf(id) })).status, 200);
    const a = (await pool.query("SELECT status, decided_by, decision_note FROM approvals WHERE id = $1", [r.body.approval.id])).rows[0];
    assert.deepEqual(a, { status: "rejected", decided_by: manager.login, decision_note: "책임자가 상품을 직접 지웠어요." });
    assert.equal((await pool.query("SELECT status FROM approvals WHERE id = $1", [keep.body.approval.id])).rows[0].status, "pending", "다른 상품 요청은 그대로");
    assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 1);
    const log = (await pool.query(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'approval_rejected'`)).rows[0];
    assert.deepEqual(log, { actor: manager.login, data: { approvalId: Number(r.body.approval.id), type: "product_delete", reason: "product_deleted" } });
    const mine = (await as(staff).get("/api/me/approvals")).body.approvals.find((x: { id: number }) => x.id === r.body.approval.id);
    assert.equal(mine.note, "책임자가 상품을 직접 지웠어요.");
  });

  it("같은 상품의 지우기 요청이 동시에 와도 하나만 남는다", async () => {
    const id = await product("두유", 1.5, "음료");
    const v = await versionOf(id);
    const results = await Promise.all([1, 2, 3].map(() => as(staff).post(`/api/products/${id}/delete`, { version: v })));
    assert.deepEqual(results.map((x) => x.status).sort(), [202, 409, 409]);
    assert.equal(await count("SELECT count(*) AS n FROM approvals WHERE type = 'product_delete' AND target_id = $1", [String(id)]), 1);
  });

  it("직접 지우기와 승인이 동시에 와도 오류 없이 한 가지 결과로 남는다", async () => {
    for (let i = 0; i < 5; i++) {
      const id = await product(`두유${i}`, 1.5, "음료");
      const v = await versionOf(id);
      const req = await as(staff).post(`/api/products/${id}/delete`, { version: v });
      const aid = req.body.approval.id;
      const [del, ok] = await Promise.all([
        as(manager).post(`/api/products/${id}/delete`, { version: v }),
        as(manager).post(`/api/admin/approvals/${aid}/approve`),
      ]);
      assert.ok([del.status, ok.status].every((s) => s < 500), `${del.status} ${ok.status}`);
      assert.equal(await count("SELECT count(*) AS n FROM products WHERE id = $1", [id]), 0);
      const a = (await pool.query<{ status: string }>("SELECT status FROM approvals WHERE id = $1", [aid])).rows[0]!;
      if (ok.status === 200) {
        // 승인이 먼저: 승인으로 지워졌고 직접 지우기는 없는 상품
        assert.equal(a.status, "approved");
        assert.equal(del.status, 404);
      } else {
        // 직접 지우기가 먼저: 요청은 거절로 닫혔고 승인은 '이미 처리됨'
        assert.equal(del.status, 200);
        assert.equal(a.status, "rejected");
        assert.equal(ok.body.error, "APPROVAL_DECIDED");
      }
      assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 0);
    }
  });

  it("요청과 직접 지우기가 동시에 와도 지운 상품에 기다리는 요청이 남지 않는다", async () => {
    for (let i = 0; i < 5; i++) {
      const id = await product(`라면${i}`, 1, "면류");
      const v = await versionOf(id);
      const [req, del] = await Promise.all([
        as(staff).post(`/api/products/${id}/delete`, { version: v }),
        as(manager).post(`/api/products/${id}/delete`, { version: v }),
      ]);
      assert.equal(del.status, 200);
      // 요청이 먼저면 202(그 뒤 지우기가 거절로 닫음), 지우기가 먼저면 404
      assert.ok(req.status === 202 || req.status === 404, String(req.status));
      assert.equal(await count("SELECT count(*) AS n FROM approvals WHERE target_id = $1 AND status = 'pending'", [String(id)]), 0);
      assert.equal(await count("SELECT count(*) AS n FROM notifications WHERE kind = 'pending_approval' AND resolved_at IS NULL"), 0);
    }
  });

  it("거절하거나 취소한 뒤에는 다시 요청할 수 있다", async () => {
    const id = await product("두유", 1.5, "음료");
    const v = await versionOf(id);
    const r1 = await as(staff).post(`/api/products/${id}/delete`, { version: v });
    await as(staff).post(`/api/me/approvals/${r1.body.approval.id}/cancel`);
    const r2 = await as(staff).post(`/api/products/${id}/delete`, { version: v });
    assert.equal(r2.status, 202);
    await as(manager).post(`/api/admin/approvals/${r2.body.approval.id}/reject`, {});
    assert.equal((await as(staff).post(`/api/products/${id}/delete`, { version: v })).status, 202);
  });

  it("한 개 보기는 판과 겹침 표시를 함께 준다", async () => {
    const id = await product("두유", 1.5, "음료", B1);
    const r = await as(staff).get(`/api/products/${id}`);
    assert.equal(r.body.product.version, await versionOf(id));
    assert.equal(r.body.product.duplicateBarcode, false);
    assert.equal((await as(staff).get("/api/products/999")).status, 404);
  });
});

describe("가게용 바코드", () => {
  it("2로 시작하는 13자리를 검사 숫자까지 맞춰 만든다(담당자도)", async () => {
    for (let i = 0; i < 200; i++) {
      const code = randomStoreBarcode();
      assert.match(code, /^2\d{12}$/);
      assert.ok(isEan13(code), code);
    }
    assert.equal(withCheckDigit("880123456789"), "8801234567893");
    const r = await as(staff).post("/api/products/store-barcode");
    assert.equal(r.status, 200);
    assert.ok(isEan13(r.body.barcode) && r.body.barcode.startsWith("2"));
    assert.equal(await count("SELECT count(*) AS n FROM products"), 0, "만들기만으로는 아무것도 저장하지 않는다");
  });

  it("등록된 바코드나 방금 만들어 준 번호와 겹치면 다시 고른다(동시에 눌러도)", async () => {
    await product("두유", 1.5, "음료", B1);
    const queue = [B1, B2, B2, B1, B3];
    const make = storeBarcodeMaker(() => queue.shift()!);
    assert.deepEqual((await Promise.all([make(pool), make(pool)])).sort(), [B2, B3].sort());
    // 고를 번호가 끝내 없으면 막는다
    await assert.rejects(storeBarcodeMaker(() => B1)(pool), /바코드를 만들지 못했어요/);
  });

  it("같은 바코드로 동시에 저장해도 한 상품에만 붙는다", async () => {
    const { barcode } = (await as(staff).post("/api/products/store-barcode")).body;
    const old = await product("반찬 세트", 3);
    const v = await versionOf(old);
    const rs = await Promise.all([
      as(staff).post("/api/products", { name: "김치 소분", price: 2, barcode }),
      as(manager).post("/api/products", { name: "깍두기 소분", price: 2, barcode }),
      as(staff).patch(`/api/products/${old}`, { version: v, product: { name: "반찬 세트", price: 3, barcode } }),
    ]);
    assert.equal(rs.filter((x) => x.status < 300).length, 1, JSON.stringify(rs.map((x) => x.status)));
    assert.ok(rs.filter((x) => x.status >= 300).every((x) => x.body.error === "BARCODE_EXISTS"));
    assert.equal(await count("SELECT count(*) AS n FROM products WHERE barcode = $1", [barcode]), 1);
  });

  it("인쇄 목록은 가게용 바코드가 붙은 상품만", async () => {
    await product("떡국떡", 2, "곡물", B2);
    await product("깍두기 소분", 2, "신선", B1);
    await product("두유", 0.5, "음료", ean("880000000212"));
    await product("바코드 없음", 1);
    await product("틀린 옛 번호", 1, "", "2000000000010");
    const r = await as(staff).get("/api/products/store-barcodes");
    assert.deepEqual(r.body.products.map((p: { name: string }) => p.name), ["깍두기 소분", "떡국떡"]);
    assert.equal(r.body.duplicates, 0);
  });

  it("같은 번호가 붙은 옛 상품은 모두 인쇄 목록에서 빼고 수를 알려 준다", async () => {
    await product("떡국떡", 2, "곡물", B2);
    await product("깍두기 소분", 2, "신선", B1);
    await product("깍두기 큰 것", 4, "신선", B1);
    const r = await as(staff).get("/api/products/store-barcodes");
    assert.deepEqual(r.body.products.map((p: { name: string }) => p.name), ["떡국떡"]);
    assert.equal(r.body.duplicates, 2);
  });
});

describe("상품 엑셀 올리기", () => {
  it("줄을 정리하고 오류를 알려 준다", () => {
    assert.deepEqual(normalizeProductRow(row({ row: 2, name: " 두유 ", category: null, price: "1.5", barcode: `${B1.slice(0, 3)}-${B1.slice(3)}` })), {
      row: 2,
      name: "두유",
      category: undefined,
      price: 1.5,
      barcode: B1,
      errors: [],
    });
    const bad = normalizeProductRow(row({ row: 3, price: "1.2", barcode: "2.00000000001E+12", broken: ["점수"] }));
    assert.equal(bad.errors.length, 4);
    assert.match(bad.errors[2]!, /텍스트로/);
    assert.deepEqual(normalizeProductRow(row({ row: 4, name: "식용유", price: "2" })).errors, ["바코드가 비어 있어요."]);
    assert.deepEqual(normalizeProductRow(row({ row: 5, name: "김 세트", price: "2", barcode: "88000000" })).errors, ["바코드는 13자리 숫자예요."]);
    assert.match(normalizeProductRow(row({ row: 6, name: "김 세트", price: "2", barcode: "2000000000010" })).errors[0]!, /검사 숫자/);
    // 점수는 사람이 적는 소수만. 1e2(100)나 0x10(16)으로 읽지 않는다
    for (const price of ["1e2", "0x10", "0b1", "가나", "-1"]) assert.match(normalizeProductRow(row({ row: 8, name: "김", price, barcode: B1 })).errors[0] ?? "", /0\.5점 단위로 적으세요/, price);
    assert.equal(normalizeProductRow(row({ row: 9, name: "김", price: ".5", barcode: B1 })).price, 0.5);
    // 엑셀 오류 값이 든 바코드 칸은 그 안내만
    assert.equal(normalizeProductRow(row({ row: 7, name: "김", price: "2", broken: ["바코드"] })).errors.length, 1);
  });

  it("바코드로 맞추고, 바코드 없는 줄은 같은 이름이 있어도 오류로 뺀다. 미리 본 그대로 반영한다", async () => {
    const tofu = await product("두부", 1, "반찬", B1);
    await product("휴지", 2, "생활");
    await product("라면", 1, "라면", B2);
    const rows = [
      row({ row: 2, name: "두부(큰 것)", category: "반찬", price: "1.5", barcode: B1 }),
      row({ row: 3, name: "  휴지 ", category: "생활", price: "2" }),
      row({ row: 4, name: "새 상품", category: "과자", price: "0.5", barcode: B3 }),
      row({ row: 5, name: "점수 없음", category: "", price: "", barcode: ean("200000000005") }),
      row({ row: 6, name: "라면 또", category: "라면", price: "1", barcode: B1 }),
      row({ row: 7, name: "라면", category: "라면", price: "", barcode: B2 }),
    ];
    const pv = await as(staff).post("/api/products/import/preview", { rows });
    assert.equal(pv.status, 200);
    assert.deepEqual(
      pv.body.rows.map((r: { row: number; action: string }) => [r.row, r.action]),
      [
        [2, "update"],
        [3, "error"],
        [4, "new"],
        [5, "error"],
        [6, "error"],
        [7, "same"],
      ],
    );
    assert.deepEqual(pv.body.rows[0].values, { name: "두부(큰 것)", price: 1.5 });
    assert.deepEqual(pv.body.rows[1].errors, ["바코드가 비어 있어요."]);
    assert.deepEqual(pv.body.rows[3].errors, ["새 상품은 점수를 적어야 해요."]);
    assert.match(pv.body.rows[4].errors[0], /2행/);
    assert.equal(pv.body.rows[0].version, undefined);
    const { summary } = pv.body;
    assert.deepEqual([summary.new, summary.update, summary.same, summary.error], [1, 1, 1, 3]);

    const ok = await as(staff).post("/api/products/import", { rows, expected: summary });
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body.result, { created: 1, updated: 1 });
    const { rows: t } = await pool.query("SELECT name, price FROM products WHERE id = $1", [tofu]);
    assert.deepEqual(t[0], { name: "두부(큰 것)", price: "1.5" });
    assert.equal(await count("SELECT count(*) AS n FROM products WHERE barcode = $1", [B3]), 1);
    const { rows: logs } = await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'product_import'`);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].data.created_ids.length, 1);
    assert.deepEqual(logs[0].data.changes, [{ product_id: tofu, before: { name: "두부", price: 1 }, after: { name: "두부(큰 것)", price: 1.5 } }]);

    // 다시 올리면 바뀐 게 없다
    const again = await as(staff).post("/api/products/import/preview", { rows: rows.slice(0, 3) });
    assert.deepEqual([again.body.summary.same, again.body.summary.error], [2, 1]);
    const nothing = await as(staff).post("/api/products/import", { rows: rows.slice(0, 3), expected: again.body.summary });
    assert.equal(nothing.body.error, "NOTHING_TO_IMPORT");
  });

  it("미리 본 뒤 상품이 바뀌면 다시 보게 하고, 분류 칸이 없으면 분류를 그대로 둔다", async () => {
    const id = await product("두부", 1, "반찬", B1);
    const rows = [row({ row: 2, name: "두부", category: null, price: "2", barcode: B1 })];
    const pv = await as(staff).post("/api/products/import/preview", { rows });
    assert.deepEqual(pv.body.rows[0].values, { price: 2 });
    await pool.query("UPDATE products SET updated_at = now() + interval '1 second' WHERE id = $1", [id]);
    const stale = await as(staff).post("/api/products/import", { rows, expected: pv.body.summary });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error, "PREVIEW_STALE");
    const ok = await as(staff).post("/api/products/import", { rows, expected: stale.body.details.summary });
    assert.equal(ok.status, 200);
    const { rows: t } = await pool.query("SELECT category, price FROM products WHERE id = $1", [id]);
    assert.deepEqual(t[0], { category: "반찬", price: "2.0" });
  });

  it("겹친 바코드나 이름이 같은 상품이 여럿이면 그 줄은 오류, 줄 수 제한도 있다", async () => {
    await product("두유", 1.5, "음료", B1);
    await product("옛 두유", 1.5, "음료", B1);
    await product("휴지", 2);
    await product("휴지", 2);
    const pv = await as(staff).post("/api/products/import/preview", {
      rows: [row({ row: 2, name: "두유", price: "1", barcode: B1 }), row({ row: 3, name: "휴지", price: "1", barcode: B3 })],
    });
    assert.deepEqual(pv.body.rows.map((r: { action: string }) => r.action), ["error", "error"]);
    const many = Array.from({ length: MAX_PRODUCT_IMPORT_ROWS + 1 }, (_, i) => row({ row: i + 2, name: `p${i}`, price: "1" }));
    assert.equal((await as(staff).post("/api/products/import/preview", { rows: many })).status, 400);
    // 1MB가 넘는 파일도 받는다(긴 이름은 줄마다 오류로).
    const big = Array.from({ length: 3000 }, (_, i) => row({ row: i + 2, name: `${"가".repeat(190)}${i}`, price: "1" }));
    const bigRes = await as(staff).post("/api/products/import/preview", { rows: big });
    assert.equal(bigRes.status, 200);
    assert.equal(bigRes.body.summary.error, 3000);
  });

  it("내보낸 파일에 바코드를 적어 올리면 같은 이름 상품에 붙이고, 한 상품을 두 줄이 고치면 오류, 공백만 다른 옛 분류는 그대로", async () => {
    const tissue = await product("휴지", 2, "생활");
    await product("라면", 1, "라면");
    const old = await product("김", 1, "반찬  ", B1);
    const rows = [
      row({ row: 2, name: "휴지", category: "생활", price: "2", barcode: B3 }),
      row({ row: 3, name: "라면", category: "라면", price: "1", barcode: ean("200000000006") }),
      row({ row: 4, name: "라면", category: "라면", price: "1.5", barcode: B2 }),
      row({ row: 5, name: "김", category: "반찬", price: "1", barcode: B1 }),
    ];
    const pv = await as(staff).post("/api/products/import/preview", { rows });
    assert.deepEqual(
      pv.body.rows.map((r: { action: string }) => r.action),
      ["update", "update", "error", "same"],
    );
    assert.deepEqual(pv.body.rows[0].values, { barcode: B3 });
    assert.deepEqual(pv.body.rows[0].before, { name: "휴지", barcode: null });
    assert.match(pv.body.rows[2].errors[0], /같은 상품을 또 고쳐요\(3행\)/);
    const ok = await as(staff).post("/api/products/import", { rows, expected: pv.body.summary });
    assert.deepEqual(ok.body.result, { created: 0, updated: 2 });
    const { rows: t } = await pool.query("SELECT id, barcode, category FROM products WHERE id = ANY($1) ORDER BY id", [[tissue, old]]);
    assert.deepEqual(t, [
      { id: tissue, barcode: B3, category: "생활" },
      { id: old, barcode: B1, category: "반찬  " },
    ]);
  });
});

describe("분류 정책", () => {
  it("상품 분류와 정책을 함께 보여 주고, 한 번에 저장한다(담당자도)", async () => {
    await product("라면", 1, "라면");
    await product("사리", 0.5, "라면");
    await product("두유", 1, "음료");
    await pool.query("INSERT INTO category_policies(category, mode, limit_qty, active) VALUES ('라면', 'category', 0, true), ('옛 분류', 'price', 3, false)");
    const board = await as(staff).get("/api/category-policies/board");
    assert.deepEqual(board.body.categories, [
      { category: "라면", products: 2, policy: { mode: "category", limit: 1, active: true } },
      { category: "옛 분류", products: 0, policy: { mode: "price", limit: 3, active: false } },
      { category: "음료", products: 1, policy: null },
    ]);

    const saved = await as(staff).put("/api/category-policies", {
      version: board.body.version,
      policies: [
        { category: "라면", mode: "category", limit: 2, active: true },
        { category: " 음료 ", mode: "price", limit: 3, active: true },
      ],
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.categories, [
      { category: "라면", products: 2, policy: { mode: "category", limit: 2, active: true } },
      { category: "음료", products: 1, policy: { mode: "price", limit: 3, active: true } },
    ]);
    const { rows } = await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'category_policies_updated'`);
    assert.deepEqual(rows[0].data.removed, ["옛 분류"]);
    assert.equal(rows[0].data.changed.length, 2);
    // 제공 화면이 쓰는 정책에도 바로 반영
    const used = await as(staff).get("/api/category-policies");
    assert.deepEqual(used.body.policies.map((p: { category: string; limit: number }) => [p.category, p.limit]), [
      ["라면", 2],
      ["음료", 3],
    ]);

    // 옛 판으로 저장하면 막는다
    const stale = await as(staff).put("/api/category-policies", { version: board.body.version, policies: [] });
    assert.equal(stale.body.error, "STALE");
    const same = await as(staff).put("/api/category-policies", { version: saved.body.version, policies: saved.body.categories.map((c: { category: string; policy: object }) => ({ category: c.category, ...c.policy })) });
    assert.equal(same.body.error, "NO_CHANGES");
  });

  it("옛 분류 글자(겹친 띄어쓰기)는 그대로 두고, 새 분류만 정리한다", async () => {
    await product("김", 1, "반찬  류");
    const { body } = await as(staff).get("/api/category-policies/board");
    const saved = await as(staff).put("/api/category-policies", {
      version: body.version,
      policies: [
        { category: "반찬  류", mode: "category", limit: 1, active: true },
        { category: "  새   분류 ", mode: "price", limit: 2, active: true },
      ],
    });
    assert.equal(saved.status, 200);
    const { rows } = await pool.query("SELECT category FROM category_policies ORDER BY category");
    assert.deepEqual(rows.map((r: { category: string }) => r.category), ["반찬  류", "새 분류"]);
  });

  it("한도·분류·겹침을 검사한다", async () => {
    const { body } = await as(staff).get("/api/category-policies/board");
    const put = (policies: object[]) => as(staff).put("/api/category-policies", { version: body.version, policies });
    assert.equal((await put([{ category: "라면", mode: "category", limit: 0, active: true }])).status, 400);
    assert.equal((await put([{ category: "", mode: "category", limit: 1, active: true }])).status, 400);
    assert.equal((await put([{ category: "라면", mode: "both", limit: 1, active: true }])).status, 400);
    const dup = await put([
      { category: "라면", mode: "category", limit: 1, active: true },
      { category: "라면 ", mode: "price", limit: 1, active: true },
    ]);
    assert.equal(dup.status, 400);
  });
});

describe("분류 합치기·이름 바꾸기(#113)", () => {
  type Policy = { mode: "category" | "price"; limit: number; active: boolean } | null;
  type Board = { version: string; categories: { category: string; products: number; policy: Policy }[] };
  const policy = (category: string, limit: number, mode = "category", active = true) =>
    pool.query("INSERT INTO category_policies(category, mode, limit_qty, active) VALUES ($1, $2, $3, $4)", [category, mode, limit, active]);
  const boardNow = async (): Promise<Board> => (await as(staff).get("/api/category-policies/board")).body;
  /** 화면처럼, 본 판과 상품 수를 그대로 보낸다. policy를 주지 않으면 남길 분류의 것. */
  const body = (b: Board, from: string[], to: string, pick?: Policy) => {
    const rows = from.map((f) => b.categories.find((c) => c.category === f)!);
    return { version: b.version, from: rows.map((c) => ({ category: c.category, products: c.products })), to, policy: pick === undefined ? (rows.find((c) => c.category === to) ?? rows[0]!).policy : pick };
  };
  const merge = (b: object, who = manager) => as(who).post("/api/category-policies/merge", b);
  const categoriesOf = async () => (await pool.query<{ category: string }>("SELECT category FROM products ORDER BY id")).rows.map((x) => x.category);

  it("상품과 정책을 한 번에 옮기고, 판과 감사 기록을 남긴다. 담당자는 못 한다", async () => {
    const a = await product("매운 라면", 1, "라면");
    const b = await product("순한 라면", 1, "라면류");
    const c = await product("컵라면", 1, "라 면");
    const other = await product("두유", 1, "음료");
    await policy("라면", 2);
    await policy("라 면", 3, "price");
    const before = new Map(await Promise.all([a, b, c, other].map(async (id) => [id, await versionOf(id)] as const)));
    const board = await boardNow();
    const req = body(board, ["라면", "라면류", "라 면"], "라면");

    const denied = await merge(req, staff);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.error, "MANAGER_ONLY");
    assert.deepEqual(await categoriesOf(), ["라면", "라면류", "라 면", "음료"]);

    const r = await merge(req);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.categories, [
      { category: "라면", products: 3, policy: { mode: "category", limit: 2, active: true } },
      { category: "음료", products: 1, policy: null },
    ]);
    assert.notEqual(r.body.version, board.version);
    // 바뀐 상품만 판이 달라진다. 다른 PC에서 그 상품을 고치던 사람은 보통 때처럼 STALE
    assert.equal(await versionOf(a), before.get(a));
    assert.equal(await versionOf(other), before.get(other));
    assert.notEqual(await versionOf(b), before.get(b));
    const late = await as(staff).patch(`/api/products/${b}`, { version: before.get(b), product: { name: "순한 라면 큰 것", category: "라면류", price: 1, barcode: B1 } });
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "STALE");

    const { rows } = await pool.query(`SELECT actor, ${AUDIT_DATA} FROM audit_logs WHERE type = 'category_merged'`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].actor, manager.login);
    assert.deepEqual(rows[0].data, {
      from: [
        { category: "라 면", products: 1, policy: { mode: "price", limit: 3, active: true } },
        { category: "라면", products: 1, policy: { mode: "category", limit: 2, active: true } },
        { category: "라면류", products: 1, policy: null },
      ],
      to: "라면",
      policy: { mode: "category", limit: 2, active: true },
      products: 2,
      product_ids: [b, c],
    });
    const logs = (await as(manager).get("/api/admin/audit-logs?group=products")).body.logs as { type: string; group: string }[];
    assert.ok(logs.some((l) => l.type === "category_merged" && l.group === "products"), "변경 이력의 상품 묶음에 보인다");
  });

  it("이름 바꾸기는 정책째 옮기고 새 이름을 정리한다. 이미 있는 이름이면 그 분류까지 보고 보낸 것만 받는다", async () => {
    await product("김", 1, "반찬  류");
    await product("나물", 1, "신선");
    await policy("반찬  류", 4, "price", false);
    const board = await boardNow();
    const r = await merge(body(board, ["반찬  류"], "  반찬   류 "));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.categories, [
      { category: "반찬 류", products: 1, policy: { mode: "price", limit: 4, active: false } },
      { category: "신선", products: 1, policy: null },
    ]);
    const { rows } = await pool.query(`SELECT ${AUDIT_DATA} FROM audit_logs WHERE type = 'category_renamed'`);
    assert.equal(rows[0].data.to, "반찬 류");
    assert.equal(rows[0].data.products, 1);

    // 있는 이름으로 바꾸는 것은 합치기다. 화면이 그 분류를 못 보고 보냈으면 다시 보게 한다
    const blind = await merge(body(r.body, ["반찬 류"], "신선"));
    assert.equal(blind.status, 409);
    assert.equal(blind.body.error, "STALE");
    assert.deepEqual(await categoriesOf(), ["반찬 류", "신선"]);
    const seen = await merge(body(r.body, ["반찬 류", "신선"], "신선", null));
    assert.equal(seen.status, 200);
    assert.deepEqual(seen.body.categories, [{ category: "신선", products: 2, policy: null }]);
    assert.equal(await count("SELECT count(*) AS n FROM category_policies"), 0, "한도 없음을 고르면 정책도 없다");
  });

  it("상품 없는 분류의 정책을 살려 옮기고, 대소문자·띄어쓰기만 다른 이름도 합친다", async () => {
    await product("콩", 1, "abc");
    await product("팥", 1, "ABC");
    await policy("a bc", 5);
    const board = await boardNow();
    const r = await merge(body(board, ["abc", "ABC", "a bc"], "ABC", { mode: "category", limit: 5, active: true }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.categories, [{ category: "ABC", products: 2, policy: { mode: "category", limit: 5, active: true } }]);
  });

  it("본 뒤에 정책·상품 수가 바뀌었거나, 없는 분류거나, 고른 한도가 그 분류들의 것이 아니면 아무것도 바꾸지 않는다", async () => {
    await product("매운 라면", 1, "라면");
    await product("순한 라면", 1, "라면류");
    await policy("라면", 2);
    const board = await boardNow();
    const ok = body(board, ["라면", "라면류"], "라면");
    const unchanged = async (b: object, status: number, error?: string) => {
      const r = await merge(b);
      assert.equal(r.status, status, JSON.stringify(r.body));
      if (error) assert.equal(r.body.error, error);
      assert.equal(await count("SELECT count(*) AS n FROM products WHERE category = '라면류'"), 1);
    };
    await unchanged({ ...ok, version: "x" }, 409, "STALE");
    await unchanged({ ...ok, from: [{ category: "라면", products: 1 }, { category: "국수", products: 1 }] }, 409, "STALE");
    await unchanged({ ...ok, policy: { mode: "category", limit: 9, active: true } }, 409, "STALE");
    await unchanged({ ...ok, to: "  " }, 400);
    await unchanged({ ...ok, to: "가".repeat(31) }, 400);
    await unchanged({ ...ok, from: [] }, 400);
    await unchanged(body(board, ["라면류"], "라면류"), 400, "NO_CHANGES");
    // 화면을 연 뒤 다른 PC에서 그 분류의 상품을 더 넣었다
    await as(staff).post("/api/products", { name: "비빔 라면", category: "라면류", price: 1, barcode: B1 });
    const late = await merge(ok);
    assert.equal(late.body.error, "STALE");
    assert.equal(await count("SELECT count(*) AS n FROM products WHERE category = '라면류'"), 2);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type IN ('category_merged', 'category_renamed')"), 0);
  });

  it("두 PC가 같은 분류를 엇갈려 합치거나, 합치기와 정책 저장이 동시에 와도 하나만 된다(정책이 하나도 없어도)", async () => {
    for (let i = 0; i < 6; i++) {
      await pool.query("TRUNCATE products, category_policies CASCADE");
      await product("매운 라면", 1, "라면");
      await product("순한 라면", 1, "라면류");
      const board = await boardNow();
      const r = await Promise.all([
        merge(body(board, ["라면", "라면류"], "라면")),
        merge(body(board, ["라면류", "라면"], "라면류")),
        as(staff).put("/api/category-policies", { version: board.version, policies: [{ category: "라면류", mode: "category", limit: 1, active: true }] }),
      ]);
      assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409], r.map((x) => JSON.stringify(x.body)).join("\n"));
      const now = await boardNow();
      assert.equal(now.categories.length, r[2]!.status === 200 ? 2 : 1);
      assert.ok(now.categories.every((c) => c.products > 0), "없어진 분류에 정책만 남지 않는다");
    }
  });

  it("상품 200개가 넘어도 한 번에, 그사이 온 상품 추가·고치기·지우기와 겹쳐도 멈추지 않는다", async () => {
    await pool.query("INSERT INTO products(name, price, category) SELECT '상품' || i, 1, CASE WHEN i <= 30 THEN '통조림' ELSE '통조림류' END FROM generate_series(1, 260) i");
    const ids = (await pool.query<{ id: number }>("SELECT id FROM products WHERE category = '통조림류' ORDER BY id LIMIT 6")).rows.map((x) => x.id);
    const versions = await Promise.all(ids.map(versionOf));
    const board = await boardNow();
    const [r, ...rest] = await Promise.all([
      merge(body(board, ["통조림", "통조림류"], "통조림")),
      ...ids.slice(0, 3).map((id, i) => as(staff).patch(`/api/products/${id}`, { version: versions[i], product: { name: `고친 상품${i}`, category: "통조림류", price: 2, barcode: [B1, B2, B3][i] } })),
      ...ids.slice(3).map((id, i) => as(staff).post(`/api/products/${id}/delete`, { version: versions[i + 3] })),
    ]);
    assert.equal(r!.status, 200, JSON.stringify(r!.body));
    // 먼저 저장한 고치기는 남고(분류는 합쳐진다), 늦은 것은 STALE
    for (const x of rest) assert.ok([200, 202, 409].includes(x.status), JSON.stringify(x.body));
    assert.equal(await count("SELECT count(*) AS n FROM products WHERE category = '통조림'"), 260);
  });

  it("지난 제공 기록의 분류 이름은 그대로고, 담아 둔 물품은 새 분류로 보이며, 기다리는 삭제 요청은 승인해도 지우지 않는다", async () => {
    const noodle = await product("순한 라면", 1, "라면류", B1);
    const spicy = await product("매운 라면", 1, "라면", B2);
    await policy("라면", 2);
    const { rows: cs } = await pool.query<{ id: number }>("INSERT INTO customers(name, status, birth) VALUES ('가짜하나', '지원', '1950-01-02'), ('가짜둘', '지원', '1950-01-03') RETURNING id");
    const given = await as(staff).post("/api/provisions", { requestId: randomUUID(), customerId: cs[0]!.id, items: [{ productId: noodle, quantity: 2 }], lifelove: false, note: "", confirm: {} });
    assert.equal(given.status, 201, JSON.stringify(given.body));
    const op = (o: object) => as(staff).post("/api/counter/ops", { ops: [{ opId: randomUUID(), ...o }] });
    const visitorId = (await op({ type: "add_visitor", customerId: cs[1]!.id })).body.results[0].visitorId;
    await op({ type: "add_line", visitorId, productId: noodle, delta: 2 });
    await op({ type: "add_line", visitorId, productId: spicy, delta: 1 });
    const seen = (await as(staff).get("/api/counter")).body;
    const asked = await as(staff).post(`/api/products/${noodle}/delete`, { version: await versionOf(noodle) });
    assert.equal(asked.status, 202);

    assert.equal((await merge(body(await boardNow(), ["라면", "라면류"], "라면"))).status, 200);

    assert.deepEqual((await pool.query("SELECT name, category FROM provision_items")).rows, [{ name: "순한 라면", category: "라면류" }]);
    // 다른 PC의 창구: 지문이 달라져 목록과 담은 줄을 새로 받는다
    const now = (await as(staff).get(`/api/counter?seen=${seen.seen}`)).body;
    assert.notEqual(now.products, seen.products);
    assert.deepEqual(now.visitors[0].lines.map((l: { category: string }) => l.category), ["라면", "라면"]);
    // 합친 분류의 한도로 센다(라면 2 + 1 > 2)
    const items = [{ productId: noodle, quantity: 2 }, { productId: spicy, quantity: 1 }];
    const over = await as(staff).post("/api/provisions", { requestId: randomUUID(), customerId: cs[1]!.id, items, lifelove: false, note: "", confirm: {} });
    assert.equal(over.status, 409);
    assert.deepEqual(over.body.details.violations, [{ category: "라면", mode: "category", limit: 2, quantity: 3 }]);
    // 교환: 그대로 둔 물품은 받을 때의 분류로, 새로 넣은 물품은 지금 분류로 남는다
    const swap = await as(staff).post(`/api/provisions/${given.body.provision.id}/exchange`, { version: given.body.provision.version, items: [{ productId: noodle, quantity: 2 }, { productId: spicy, quantity: 1 }], confirm: {} });
    assert.equal(swap.status, 200, JSON.stringify(swap.body));
    assert.deepEqual((await pool.query("SELECT name, category FROM provision_items ORDER BY id")).rows, [
      { name: "순한 라면", category: "라면류" },
      { name: "매운 라면", category: "라면" },
    ]);
    const late = await as(manager).post(`/api/admin/approvals/${asked.body.approval.id}/approve`);
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "STALE");
    assert.equal(await count("SELECT count(*) AS n FROM products WHERE id = $1", [noodle]), 1);
    assert.equal((await as(manager).post(`/api/admin/approvals/${asked.body.approval.id}/reject`, { note: "분류가 바뀜" })).status, 200);
  });
});

describe("상품 여러 개 한 번에 추가(#38)", () => {
  const item = (name: string, barcode: string | null, over: Record<string, unknown> = {}) => ({ name, category: "신선", price: 1, barcode, ...over });

  it("담당자도 한 번에 넣고, 감사 기록은 상품마다 남긴다. 응답을 못 받아 다시 보내도 한 번만 들어간다", async () => {
    const body = { requestId: randomUUID(), products: [item("콩나물 소분", B2), item(" 깍두기  소분 ", B1, { category: "", price: 2.5 })] };
    const res = await as(staff).post("/api/products/batch", body);
    assert.equal(res.status, 201);
    const { rows } = await pool.query("SELECT id, name, category, price, barcode FROM products ORDER BY id");
    assert.deepEqual(rows.map((p) => [p.name, p.category, Number(p.price), p.barcode]), [["콩나물 소분", "신선", 1, B2], ["깍두기 소분", "", 2.5, B1]]);
    assert.deepEqual(res.body.ids, rows.map((p) => p.id));
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'product_created' AND actor = $1", [staff.login]), 2);
    const again = await as(staff).post("/api/products/batch", body);
    assert.equal(again.status, 201);
    assert.deepEqual(again.body.ids, res.body.ids);
    // 같은 요청이 동시에 와도
    const twin = { requestId: randomUUID(), products: [item("김", B3)] };
    const [a, b] = await Promise.all([as(staff).post("/api/products/batch", twin), as(staff).post("/api/products/batch", twin)]);
    assert.deepEqual([a.status, b.status], [201, 201]);
    assert.deepEqual(a.body.ids, b.body.ids);
    assert.equal(await count("SELECT count(*) AS n FROM products"), 3);
  });

  it("한 줄이라도 막히면 하나도 넣지 않고, 막힌 줄의 번호와 까닭을 모두 알려 준다", async () => {
    const id = await product("참치캔", 1.5, "통조림", B1);
    const res = await as(manager).post("/api/products/batch", {
      requestId: randomUUID(),
      products: [item("가", B2), item("나", B1), item("다", B2), item("라", null)],
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, "BATCH_BLOCKED");
    assert.deepEqual(res.body.details.rows, [
      { row: 2, code: "BARCODE_EXISTS", product: { id, name: "참치캔", category: "통조림", price: 1.5, barcode: B1 } },
      { row: 3, code: "BARCODE_REPEATED", sameAs: 1 },
      { row: 4, code: "BARCODE_REQUIRED" },
    ]);
    const bad = await as(manager).post("/api/products/batch", { requestId: randomUUID(), products: [item("가", B2), item("", "123", { price: 1.3 })] });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.body.details.rows, [{ row: 2, code: "BAD_INPUT", fields: ["name", "price", "barcode"] }]);
    assert.equal(await count("SELECT count(*) AS n FROM products"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'product_created'"), 0);
  });

  it("넣다가 DB 오류가 나도 앞줄까지 모두 되돌린다", async () => {
    await pool.query("ALTER TABLE products ADD CONSTRAINT test_no_x CHECK (name <> '막힘')");
    try {
      const res = await as(staff).post("/api/products/batch", { requestId: randomUUID(), products: [item("가", B1), item("막힘", B2)] });
      assert.equal(res.status, 500);
      assert.equal(await count("SELECT count(*) AS n FROM products"), 0);
    } finally {
      await pool.query("ALTER TABLE products DROP CONSTRAINT test_no_x");
    }
  });

  it("50개까지만 받고, 바코드가 엇갈린 두 묶음이 동시에 와도 멈추지 않고 하나만 들어간다", async () => {
    const many = Array.from({ length: 51 }, (_, i) => item(`상품${i}`, ean(`2000000001${String(i).padStart(2, "0")}`)));
    assert.equal((await as(staff).post("/api/products/batch", { requestId: randomUUID(), products: many })).status, 400);
    assert.equal((await as(staff).post("/api/products/batch", { requestId: randomUUID(), products: [] })).status, 400);
    const send = (codes: string[]) => as(staff).post("/api/products/batch", { requestId: randomUUID(), products: codes.map((c, i) => item(`상품${i}`, c)) });
    for (let i = 0; i < 5; i++) {
      await pool.query("DELETE FROM products");
      const [a, b] = await Promise.all([send([B1, B2, B3]), send([B3, B2, B1])]);
      assert.deepEqual([a.status, b.status].sort(), [201, 409]);
      assert.equal(await count("SELECT count(*) AS n FROM products"), 3);
    }
  });

  it("점검은 줄마다 그 바코드를 쓰는 상품과 이름이 같은 상품을 알려 준다(덜 적은 줄도)", async () => {
    const id = await product("참치캔 150g", 1.5, "통조림", B1);
    const res = await as(staff).post("/api/products/batch/check", {
      products: [{ name: "밀가루", barcode: `${B1.slice(0, 3)}-${B1.slice(3)}` }, { name: " 참치캔  150G", barcode: B2 }, { name: "", barcode: "" }],
    });
    assert.equal(res.status, 200);
    const tuna = { id, name: "참치캔 150g", category: "통조림", price: 1.5, barcode: B1 };
    assert.deepEqual(res.body.rows, [{ barcodeOwner: tuna, sameName: null }, { barcodeOwner: null, sameName: tuna }, { barcodeOwner: null, sameName: null }]);
  });
});
