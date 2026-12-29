import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { inspect } from "node:util";
import request from "supertest";
import { createApp } from "../src/app.js";
import { safeError, type Pool } from "../src/db.js";
import { createTestDb } from "./helpers/db.js";
import { FakeTailnet, PEER_HEADER, peerFromHeader } from "./helpers/fake.js";

// 지나치게 큰 요청과 한꺼번에 몰린 요청. 이름과 자료는 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let net: FakeTailnet;
let app: ReturnType<typeof createApp>;
let ip: string;
const make = (logError: (e: unknown) => void) => createApp({ pool, whois: net, remoteAddressOf: peerFromHeader, maxDevicesPerUser: 3, logError });
/** 책임자의 기기. */
const boss = {
  get: (p: string) => request(app).get(p).set(PEER_HEADER, ip),
  post: (p: string, body: object = {}) => request(app).post(p).set(PEER_HEADER, ip).send(body),
  patch: (p: string, body: object = {}) => request(app).patch(p).set(PEER_HEADER, ip).send(body),
  put: (p: string, body: object = {}) => request(app).put(p).set(PEER_HEADER, ip).send(body),
};

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});
beforeEach(async () => {
  await pool.query("TRUNCATE notifications, audit_logs, approvals, pin_sessions, devices, users, customers, products RESTART IDENTITY CASCADE");
  net = new FakeTailnet();
  app = make(() => undefined);
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('boss@example.com', '박책임', 'manager', 'active', now())");
  ip = net.addDevice("boss@example.com");
  assert.equal((await boss.get("/api/me")).body.state, "ok");
});
const refused = (r: request.Response) => [r.status, r.body.error];

it("DB에 넣을 수 없는 글자와 풀리지 않는 주소는 400이다", async () => {
  const add = (name: string) => boss.post("/api/customers", { customer: { name, birth: "1948-03-12", status: "지원" } });
  for (const bad of ["가\0나", "가\ud800"]) assert.deepEqual(refused(await add(bad)), [400, "BAD_REQUEST"]);
  assert.equal((await add("가😀")).status, 201);
  for (const p of ["/api/customers/%E0%A4%A", "/api/products/barcode/%ED%A0%80"]) assert.deepEqual(refused(await boss.get(p)), [400, "BAD_REQUEST"]);
});

describe("큰 배열", () => {
  const many = (n: number) => Array.from({ length: n }, () => 0);
  const huge: [string, "post" | "put", string, object][] = [
    ["고객 엑셀 미리 보기", "post", "/api/customers/import/preview", { mode: "file", rows: many(2_000_000) }],
    ["고객 엑셀 반영", "post", "/api/customers/import", { mode: "file", rows: many(2_000_000) }],
    ["상품 엑셀 미리 보기", "post", "/api/products/import/preview", { rows: many(1_500_000) }],
    ["고객 여러 명", "post", "/api/customers/batch", { requestId: randomUUID(), customers: [{}], seen: many(400_000) }],
    ["제공", "post", "/api/provisions", { requestId: randomUUID(), customerId: 1, items: many(400_000) }],
    ["제공의 확인", "post", "/api/provisions", { requestId: randomUUID(), customerId: 1, items: [{ productId: 1, quantity: 1 }], confirm: { categoryLimits: many(400_000) } }],
    ["분류 정책", "put", "/api/category-policies", { version: "x", policies: many(400_000) }],
    ["기록 정리", "post", "/api/admin/cleanup/records", { cutoff: "2023-12-16", confirm: "DELETE-DATA", customers: many(400_000) }],
    ["오늘 설정", "put", "/api/me/today", { extras: many(400_000) }],
    ["고친 칸", "post", "/api/customers/batch/check", { customers: many(400_000) }],
  ];
  it("길이가 넘으면 줄을 하나씩 보지 않고 바로 거절한다", async () => {
    for (const [what, method, path, body] of huge) {
      const r = await boss[method](path, body);
      assert.deepEqual(refused(r), [400, "BAD_REQUEST"], what);
      assert.ok(r.body.issues.length <= 2, `${what}: ${r.body.issues.length}`);
    }
  });

  it("틀린 칸이 많아도 앞의 몇 개만 알려 준다", async () => {
    const r = await boss.post("/api/customers/import/preview", { mode: "file", rows: many(5000) });
    assert.deepEqual(refused(r), [400, "BAD_REQUEST"]);
    assert.deepEqual(r.body.issues, Array.from({ length: 20 }, (_, i) => `rows.${i}`));
  });
});

describe("너무 큰 번호", () => {
  const big = ["9007199254740992", "9223372036854775808", "1e21", "1e400"];
  it("주소의 번호가 넘치면 서버 오류가 아니라 400", async () => {
    const paths: ["get" | "post" | "patch", string][] = [
      ["get", "/api/customers/#"],
      ["get", "/api/customers/#/provision-status"],
      ["patch", "/api/customers/#"],
      ["get", "/api/admin/approvals/#"],
      ["post", "/api/admin/approvals/#/reject"],
      ["get", "/api/me/approvals/#"],
      ["post", "/api/admin/notifications/#/resolve"],
      ["post", "/api/admin/users/#/pin/unlock"],
      ["get", "/api/stats/provisions/#"],
      ["get", "/api/stats/visits/day?customerId=#&day=2026-12-16"],
      ["get", "/api/provisions/exchangeable?customerId=#"],
    ];
    for (const [method, path] of paths) {
      for (const id of big) assert.deepEqual(refused(await boss[method](path.replace("#", id))), [400, "BAD_REQUEST"], `${method} ${path} ${id}`);
    }
  });

  it("본문의 번호도 마찬가지", async () => {
    const id = 1e21;
    const sent: [string, object][] = [
      ["/api/provisions", { requestId: randomUUID(), customerId: id, items: [{ productId: 1, quantity: 1 }] }],
      ["/api/provisions", { requestId: randomUUID(), customerId: 1, items: [{ productId: id, quantity: 1 }] }],
    ];
    for (const [path, body] of sent) assert.deepEqual(refused(await boss.post(path, body)), [400, "BAD_REQUEST"], path);
  });
});

describe("기록(로그)에 남기는 오류", () => {
  it("DB 오류에 고객의 값이 들어가지 않는다. 무엇이 잘못됐는지는 남는다", async () => {
    const logged: unknown[] = [];
    app = make((e) => logged.push(e));
    await pool.query("ALTER TABLE customers ADD CONSTRAINT for_test CHECK (note <> '넣지 못할 비고')");
    try {
      const r = await boss.post("/api/customers", { customer: { name: "김하늘", birth: "1948-03-12", status: "지원", address: "별빛로 1", note: "넣지 못할 비고" } });
      assert.deepEqual(refused(r), [500, "SERVER_ERROR"], JSON.stringify(r.body));
    } finally {
      await pool.query("ALTER TABLE customers DROP CONSTRAINT for_test");
    }
    const text = inspect(logged[0], { depth: 9, showHidden: true });
    assert.equal(logged.length, 1);
    assert.doesNotMatch(text, /김하늘|1948|별빛로|넣지 못할/);
    assert.match(text, /23514/);
    assert.match(text, /customers/);
    assert.match(text, /for_test/);
    assert.match(text, /customer-store\.ts/, "어디서 났는지도");
  });

  it("DB가 메시지에 값을 적는 오류도 값을 빼고, 다른 오류는 그대로 둔다", async () => {
    for (const sql of ["SELECT $1::text::int", "SELECT $1::text::date", "SELECT $1::text::jsonb"]) {
      const err = await pool.query(sql, ["김하늘"]).catch((e: unknown) => e);
      assert.match(inspect(err), /김하늘/);
      const text = inspect(safeError(err), { depth: 9, showHidden: true });
      assert.doesNotMatch(text, /김하늘/, sql);
      assert.match(text, /DB 오류 22/);
    }
    const missing = safeError(await pool.query("SELECT 1 FROM no_such_table").catch((e: unknown) => e)) as Error;
    assert.match(missing.message, /42P01.*no_such_table/);
    const other = new Error("x");
    assert.equal(safeError(other), other);
  });
});
