import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import type request from "supertest";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import { clearPastCounter } from "../src/counter-store.js";
import { cookieNames } from "../src/cookies.js";
import type { Pool } from "../src/db.js";
import { hashPin, newSessionToken, tokenHash } from "../src/pin.js";
import { Browser, PUBLIC_ORIGIN, PublicBrowser } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 창구 함께 보기(counter-store.ts). 고객·상품·직원은 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
/** 메인 PC가 여는 앱(로컬 포트)과 등록한 PC가 여는 앱(바깥 포트). 한 프로세스에서 함께 돈다. */
let local: ReturnType<typeof createApp>;
let outside: ReturnType<typeof createApp>;
let clock: Date;
let errors: unknown[];
type Pc = Browser;
/** 책임자는 메인 PC에서, 담당자 둘은 등록한 PC에서 쓴다. */
let kim: Pc;
let lee: Pc;
let boss: Pc;
let rice: number;
let milk: number;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

beforeEach(async () => {
  await pool.query(
    `TRUNCATE counter_days, counter_ops, counter_lines, counter_visitors, notifications, audit_logs, approvals, pin_sessions, device_invites, devices, login_events, users,
              provision_exchanges, provision_items, provisions, visits, customers, products, category_policies, deleted_provision_requests RESTART IDENTITY CASCADE`,
  );
  errors = [];
  // 2026-12-16 10:00 KST
  clock = new Date("2026-12-16T01:00:00Z");
  const now = () => clock;
  const shared = { pool, hub: new AccessHub(pool, { publicOrigin: PUBLIC_ORIGIN, now }), now, logError: (e: unknown) => errors.push(e) };
  local = createApp({ ...shared, origin: "local" });
  outside = createApp({ ...shared, origin: "public" });
  await addUser("boss@example.com", "박책임", "manager");
  boss = new Browser(local);
  boss.cookies.set(...((await signIn(pool, "boss@example.com")).split("=") as [string, string]));
  await addUser("kim@example.com", "김담당");
  await addUser("lee@example.com", "이담당");
  kim = await office("창구 1번 PC", "kim@example.com");
  lee = await office("창구 2번 PC", "lee@example.com");
  rice = await product("쌀", 5, "곡류");
  milk = await product("우유", 1.5, "음료");
});

/** 새 PC를 등록한다. login을 주면 그 직원이 PIN을 넣고 들어온 것까지. */
async function office(name: string, login?: string): Promise<Pc> {
  const made = await boss.post("/api/admin/device-invites", { kind: "shared", name });
  const pc = await PublicBrowser.open(outside);
  const r = await pc.register({ code: made.body.code });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  // 시계를 많이 돌리는 시험이 있다. 화면처럼, 기기 세션이 끝났으면 새로 받아 한 번 더 부른다.
  const renewing = <A extends unknown[]>(send: (...a: A) => Promise<request.Response>) => async (...a: A) => {
    const first = await send(...a);
    if (first.body?.error !== "DEVICE_SESSION") return first;
    assert.equal((await pc.renew()).status, 200);
    return send(...a);
  };
  pc.get = renewing(pc.get);
  pc.post = renewing(pc.post);
  if (login) {
    const token = newSessionToken();
    await pool.query("INSERT INTO pin_sessions(token_hash, user_id, device_id, last_active_at) SELECT $1, id, $2, '2100-01-01' FROM users WHERE tailscale_login = $3", [tokenHash(token), r.body.device.id, login]);
    pc.cookies.set(cookieNames.pin.public, token);
    assert.equal((await pc.get("/api/me")).body.state, "ok");
  }
  return pc;
}

async function addUser(login: string, name: string, role: "staff" | "manager" = "staff") {
  const { rows } = await pool.query<{ id: number }>(
    "INSERT INTO users(tailscale_login, display_name, role, status, approved_at, pin_hash) VALUES ($1, $2, $3, 'active', now(), 'fake') RETURNING id",
    [login, name, role],
  );
  return rows[0]!.id;
}
async function customer(name: string, status = "지원") {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO customers(name, status, birth, phone_primary) VALUES ($1, $2, '1950-01-02', '01000000000') RETURNING id", [name, status]);
  return rows[0]!.id;
}
async function product(name: string, price: number, category = "") {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO products(name, price, category) VALUES ($1, $2, $3) RETURNING id", [name, price, category]);
  return rows[0]!.id;
}
const count = async (table: string, where = "true") => (await pool.query<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)).rows[0]!.n;

type Op = { type: string; opId?: string; [k: string]: unknown };
async function ops(pc: Pc, ...list: Op[]) {
  const r = await pc.post("/api/counter/ops", { ops: list.map((o) => ({ opId: randomUUID(), ...o })) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}
const look = async (pc: Pc, query = "") => (await pc.get(`/api/counter${query}`)).body;
/** 대기에 넣고 대기 번호를 돌려준다. */
async function put(pc: Pc, customerId: number, ...lines: [number, number][]): Promise<number> {
  const id = (await ops(pc, { type: "add_visitor", customerId })).results[0].visitorId;
  if (lines.length) await ops(pc, ...lines.map(([productId, delta]) => ({ type: "add_line", visitorId: id, productId, delta })));
  return id;
}
const visitorOf = (state: { visitors: { id: number }[] }, id: number): any => state.visitors.find((v) => v.id === id);
const cart = (state: { visitors: { id: number }[] }, id: number) => visitorOf(state, id).lines.map((l: { name: string; quantity: number }) => [l.name, l.quantity]);

/** 화면처럼 지금 보이는 것 그대로 기록한다. */
async function record(pc: Pc, visitorId: number, extra: Record<string, unknown> = {}) {
  const v = visitorOf(await look(pc), visitorId);
  return pc.post("/api/provisions", recordBody(v, extra));
}
function recordBody(v: any, extra: Record<string, unknown> = {}) {
  return {
    requestId: randomUUID(),
    customerId: v.customerId,
    items: v.lines.map((l: { productId: number; quantity: number }) => ({ productId: l.productId, quantity: l.quantity })),
    lifelove: v.lifelove,
    note: v.note,
    counter: { visitorId: v.id, version: v.version },
    ...extra,
  };
}

describe("창구 함께 보기: 보기", () => {
  it("한 PC에서 넣고 담으면 다른 직원, 다른 PC, 책임자에게 똑같이 보인다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 2], [milk, 1]);
    await ops(kim, { type: "set_lifelove", visitorId: id, value: true }, { type: "set_note", visitorId: id, note: " 문 앞에\n둠 ", from: "" });
    const kim2 = await office("상담실 PC", "kim@example.com");
    const seen = await look(lee);
    assert.equal(seen.day, "2026-12-16");
    const v = visitorOf(seen, id);
    assert.deepEqual(v.lines, [
      { key: `p${rice}`, productId: rice, name: "쌀", category: "곡류", price: 5, quantity: 2 },
      { key: `p${milk}`, productId: milk, name: "우유", category: "음료", price: 1.5, quantity: 1 },
    ]);
    assert.equal(v.note, "문 앞에 둠");
    assert.equal(v.lifelove, true);
    assert.equal(v.customerId, c);
    assert.equal(v.addedBy.name, "김담당");
    assert.equal(v.addedAt, clock.toISOString());
    // 고객 정보는 창구가 지금 쓰는 것과 같은 모양
    assert.deepEqual(v.info, (await lee.get(`/api/customers/${c}/provision-status`)).body);
    for (const pc of [kim, kim2, boss]) assert.deepEqual((await look(pc)).visitors, seen.visitors);
  });

  it("그대로면 목록 없이 답하고, 창구 밖에서 고친 고객·상품도 달라진 것으로 본다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 1]);
    const first = await look(lee);
    const again = await look(lee, `?seen=${first.seen}`);
    assert.deepEqual(Object.keys(again).sort(), ["day", "presence", "products", "rev", "seen"]);
    assert.equal(again.rev, first.rev);
    // 상품 점수를 고치면 담은 줄도 지금 점수로 보인다
    await pool.query("UPDATE products SET price = 6, name = '햅쌀' WHERE id = $1", [rice]);
    const priced = await look(lee, `?seen=${first.seen}`);
    assert.equal(priced.rev, first.rev);
    assert.deepEqual([visitorOf(priced, id).lines[0].name, visitorOf(priced, id).lines[0].price], ["햅쌀", 6]);
    await pool.query("UPDATE customers SET note = '귀가 어두움' WHERE id = $1", [c]);
    assert.equal(visitorOf(await look(lee, `?seen=${priced.seen}`), id).info.customer.note, "귀가 어두움");
  });

  it("담당자는 그사이 지원이 멈춘 고객의 정보·물품·비고를 못 보고, 빼기만 할 수 있다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 1]);
    await ops(kim, { type: "set_note", visitorId: id, note: "메모", from: "" });
    await pool.query("UPDATE customers SET status = '중단' WHERE id = $1", [c]);
    await look(lee, `?on=${id}`);
    const mine = await look(kim);
    const v = visitorOf(mine, id);
    assert.deepEqual([v.info, v.lines, v.categories, v.note], [null, [], [], ""]);
    assert.deepEqual(mine.presence, []);
    assert.equal(visitorOf(await look(boss), id).info.customer.status, "중단");
    assert.deepEqual(cart(await look(boss), id), [["쌀", 1]]);
    const r = await ops(kim, { type: "add_line", visitorId: id, productId: rice, delta: 1 }, { type: "set_note", visitorId: id, note: "x", from: "" }, { type: "remove_visitor", visitorId: id });
    assert.deepEqual(r.results.map((x: any) => x.code ?? x.status), ["CUSTOMER_NOT_FOUND", "CUSTOMER_NOT_FOUND", "applied"]);
    assert.ok(!JSON.stringify(r).includes("중단"));
  });

  it("누가 어느 고객을 열었는지 10초 동안 보인다. 같은 직원의 다른 PC는 따로, 내 PC는 빼고", async () => {
    const id = await put(kim, await customer("박구름"));
    const other = await put(kim, await customer("한바다"));
    const kim2 = await office("상담실 PC", "kim@example.com");
    await look(kim, `?on=${id}`);
    await look(kim2, `?on=${other}`);
    const seen = (await look(lee, `?on=${id}`)).presence;
    assert.deepEqual(seen.map((p: any) => [p.visitorId, p.user.name]), [[id, "김담당"], [other, "김담당"]]);
    assert.equal(seen[1].device.name, "상담실 PC");
    // 포트가 다른 메인 PC와도 서로 보인다
    assert.deepEqual((await look(boss, `?on=${id}`)).presence.map((p: any) => p.device.name).sort(), ["상담실 PC", "창구 1번 PC", "창구 2번 PC"]);
    assert.deepEqual((await look(kim2)).presence.map((p: any) => p.user.name).sort(), ["김담당", "박책임", "이담당"]);
    await look(boss);
    // 창구를 떠나면(on 없이 부르면) 바로, 답이 끊기면 10초 뒤에 사라진다
    assert.deepEqual((await look(lee)).presence.map((p: any) => p.visitorId), [id]);
    clock = new Date(clock.getTime() + 10_001);
    assert.deepEqual((await look(lee)).presence, []);
    // 대기에서 빠진 고객을 보고 있다는 표시는 남지 않는다
    await look(kim, `?on=${id}`);
    await ops(lee, { type: "remove_visitor", visitorId: id });
    assert.deepEqual((await look(lee)).presence, []);
  });
});

describe("창구 함께 보기: 바꾸기", () => {
  it("담던 직원을 삭제해도 대기 고객과 담은 물품은 남아 다른 직원이 이어서 담고 기록한다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 1]);
    const kimId = (await pool.query("SELECT id FROM users WHERE tailscale_login = 'kim@example.com'")).rows[0].id;
    const r = await boss.post(`/api/admin/users/${kimId}/delete`, {});
    assert.deepEqual([r.status, r.body.removed], [200, false]);
    assert.equal((await kim.get("/api/counter")).body.error, "PIN_REQUIRED");
    await ops(lee, { type: "add_line", visitorId: id, productId: rice, delta: 2 });
    const v = (await look(lee)).visitors[0];
    assert.deepEqual([v.id, v.addedBy.name, v.lines[0].quantity], [id, "김담당", 3]);
  });

  it("두 직원이 같은 고객에게 동시에 담으면 모두 더해진다", async () => {
    const id = await put(kim, await customer("박구름"));
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => ops(i % 2 ? kim : lee, { type: "add_line", visitorId: id, productId: i % 4 < 2 ? rice : milk, delta: 1 })),
    );
    const s = await look(boss);
    assert.deepEqual(new Map(cart(s, id)), new Map([["쌀", 10], ["우유", 10]]));
    assert.equal(visitorOf(s, id).version, 20);
    assert.equal(s.rev, 21);
  });

  it("같은 op를 두 번(차례로, 동시에, 한 묶음에) 보내도 한 번만 반영하고 처음 결과를 돌려준다", async () => {
    const id = await put(kim, await customer("박구름"));
    const op = { type: "add_line", visitorId: id, productId: rice, delta: 2, opId: randomUUID() };
    assert.deepEqual((await ops(kim, op)).results, [{ opId: op.opId, status: "applied", key: `p${rice}`, delta: 2 }]);
    const again = await ops(kim, { ...op, opId: op.opId.toUpperCase() });
    assert.deepEqual(again.results, [{ opId: op.opId, status: "duplicate", key: `p${rice}`, delta: 2 }]);
    const both = { ...op, opId: randomUUID() };
    const r = await Promise.all([ops(kim, both, both), ops(kim, both)]);
    assert.deepEqual(r.flatMap((x) => x.results.map((y: any) => y.status)).sort(), ["applied", "duplicate", "duplicate"]);
    assert.deepEqual(cart(await look(kim), id), [["쌀", 4]]);
  });

  it("같은 고객을 동시에 넣으면 대기는 하나고 모두 같은 번호를 받는다", async () => {
    const c = await customer("박구름");
    const r = await Promise.all([kim, lee, boss, kim, lee].map((pc) => ops(pc, { type: "add_visitor", customerId: c })));
    assert.equal(new Set(r.map((x) => x.results[0].visitorId)).size, 1);
    assert.equal(r.filter((x) => x.results[0].existed).length, 4);
    assert.equal(await count("counter_visitors"), 1);
  });

  it("넣을 수 없는 고객: 없음·지원 아님(담당자에게는 같은 답)·이번 달에 이미 받음", async () => {
    const stopped = await customer("중단된이", "중단");
    const got = await customer("받은이");
    await pool.query("INSERT INTO visits(customer_id, visit_date, period_key) VALUES ($1, '2026-12-03', '26-27')", [got]);
    const add = async (pc: Pc, customerId: number) => (await ops(pc, { type: "add_visitor", customerId })).results[0];
    const none = await add(kim, 9999);
    assert.equal(none.code, "CUSTOMER_NOT_FOUND");
    assert.deepEqual({ ...(await add(kim, stopped)), opId: 0 }, { ...none, opId: 0 });
    assert.equal((await add(boss, stopped)).code, "CUSTOMER_NOT_SUPPORTED");
    const month = await add(kim, got);
    assert.deepEqual([month.code, month.visitDate], ["MONTHLY_LIMIT", "2026-12-03"]);
    // 아무것도 바뀌지 않았으면 rev도 그대로
    assert.equal((await look(kim)).rev, 0);
  });

  it("수량을 늘리고 줄이고, 0 이하가 되면 빠진다. 실제로 바뀐 수량을 돌려준다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 3], [milk, 1]);
    const key = `p${rice}`;
    const r = await ops(kim, { type: "change_qty", visitorId: id, key, delta: 2 }, { type: "change_qty", visitorId: id, key, delta: -9 }, { type: "change_qty", visitorId: id, key, delta: -1 }, { type: "remove_line", visitorId: id, key });
    assert.deepEqual(r.results.map((x: any) => x.delta ?? x.code), [2, -5, "LINE_GONE", "LINE_GONE"]);
    assert.deepEqual(cart(r, id), [["우유", 1]]);
  });

  it("되돌리기는 내가 한 것만: 그사이 남이 담은 것은 그대로고, 뺀 줄은 제자리로 돌아온다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 2], [milk, 1]);
    const key = `p${rice}`;
    // 김이 1개 담고 이가 3개 담은 뒤, 김이 자기 것만 되돌린다
    await ops(kim, { type: "add_line", visitorId: id, productId: rice, delta: 1 });
    await ops(lee, { type: "add_line", visitorId: id, productId: rice, delta: 3 });
    assert.deepEqual(cart(await ops(kim, { type: "change_qty", visitorId: id, key, delta: -1 }), id), [["쌀", 5], ["우유", 1]]);
    // 김이 빼고, 이가 새로 2개 담은 뒤, 김이 되돌리면 둘 다 남는다
    const removed = (await ops(kim, { type: "remove_line", visitorId: id, key })).results[0].delta;
    assert.equal(removed, -5);
    assert.deepEqual(cart(await ops(kim, { type: "restore_line", visitorId: id, key, quantity: 5 }), id), [["쌀", 5], ["우유", 1]]);
    await ops(kim, { type: "remove_line", visitorId: id, key });
    await ops(lee, { type: "add_line", visitorId: id, productId: rice, delta: 2 });
    assert.deepEqual(cart(await ops(kim, { type: "restore_line", visitorId: id, key, quantity: 5 }), id), [["우유", 1], ["쌀", 7]]);
    // 둘이 동시에 같은 줄을 빼면 한 사람만 뺀 것이라, 되돌려도 두 배가 되지 않는다
    const both = await Promise.all([kim, lee].map((pc) => ops(pc, { type: "remove_line", visitorId: id, key })));
    assert.deepEqual(both.map((x) => x.results[0].delta ?? x.results[0].code).sort(), [-7, "LINE_GONE"].sort());
  });

  it("분류 색의 자리: 담은 차례대로 얻고, 빠진 분류의 자리는 다음 새 분류가 쓰며, 남은 분류는 그대로다. 모두에게 같다(#112)", async () => {
    const noodle = await product("라면 5개입", 2.5, "라면");
    const snack = await product("과자", 1, "간식");
    const id = await put(kim, await customer("박구름"), [rice, 1], [milk, 1], [noodle, 1]);
    const slots = async () => {
      const [a, b] = [visitorOf(await look(kim), id).categories, visitorOf(await look(boss), id).categories];
      assert.deepEqual(a, b);
      return a;
    };
    assert.deepEqual(await slots(), ["곡류", "음료", "라면"]);
    await ops(lee, { type: "remove_line", visitorId: id, key: `p${rice}` });
    assert.deepEqual(await slots(), ["", "음료", "라면"]);
    await ops(kim, { type: "add_line", visitorId: id, productId: snack, delta: 1 });
    assert.deepEqual(await slots(), ["간식", "음료", "라면"]);
    await ops(lee, { type: "restore_line", visitorId: id, key: `p${rice}`, quantity: 1 });
    assert.deepEqual(await slots(), ["간식", "음료", "라면", "곡류"]);
    // 담아 둔 사이 상품의 분류를 고치면 지금 분류로 본다.
    await pool.query("UPDATE products SET category = '유제품' WHERE id = $1", [milk]);
    assert.deepEqual(await slots(), ["간식", "유제품", "라면", "곡류"]);
    await ops(kim, { type: "add_line", visitorId: id, productId: noodle, delta: 1 });
    assert.deepEqual(await slots(), ["간식", "유제품", "라면", "곡류"]);
  });

  it("비고: 본 값과 다르면 덮지 않고 지금 값을 돌려준다", async () => {
    const id = await put(kim, await customer("박구름"));
    await ops(kim, { type: "set_note", visitorId: id, note: "김이 적음", from: "" });
    const r = await ops(lee, { type: "set_note", visitorId: id, note: "이가 적음", from: "" });
    assert.deepEqual([r.results[0].status, r.results[0].note], ["conflict", "김이 적음"]);
    assert.equal(visitorOf(r, id).note, "김이 적음");
    // 이미 그 값이면 충돌이 아니다. 판도 오르지 않는다
    const same = await ops(lee, { type: "set_note", visitorId: id, note: "김이 적음", from: "" });
    assert.equal(same.results[0].status, "applied");
    assert.equal(visitorOf(same, id).version, 1);
    // 주민등록번호 모양과 너무 긴 비고는 그 변경만 안 되고 나머지는 된다
    const bad = await ops(
      lee,
      { type: "set_note", visitorId: id, note: "900101-1234567", from: "김이 적음" },
      { type: "set_note", visitorId: id, note: "가".repeat(201), from: "김이 적음" },
      { type: "set_lifelove", visitorId: id, value: true },
    );
    assert.deepEqual(bad.results.map((x: any) => x.code ?? x.status), ["BAD_NOTE", "BAD_NOTE", "applied"]);
    assert.equal(await count("counter_visitors", "note LIKE '%1234567%'"), 0);
  });

  it("반영하지 못한 op는 번호를 남기지 않아, 다시 보내면 다시 본다", async () => {
    const id = await put(kim, await customer("박구름"));
    await ops(lee, { type: "set_note", visitorId: id, note: "나", from: "" });
    const op = { type: "set_note", visitorId: id, note: "가", from: "", opId: randomUUID() };
    assert.equal((await ops(kim, op)).results[0].status, "conflict");
    assert.equal((await ops(kim, op)).results[0].status, "conflict");
    assert.equal((await ops(kim, { ...op, from: "나" })).results[0].status, "applied");
  });

  it("뺀 고객에게 온 변경은 누가 언제 뺐는지 알려 주고, 같은 묶음의 다른 변경은 된다", async () => {
    const c = await customer("박구름");
    const a = await put(kim, c, [rice, 1]);
    const b = await put(kim, await customer("한바다"));
    await ops(lee, { type: "remove_visitor", visitorId: a });
    const r = await ops(kim, { type: "add_line", visitorId: a, productId: rice, delta: 1 }, { type: "add_line", visitorId: b, productId: rice, delta: 1 }, { type: "add_line", visitorId: 9999, productId: rice, delta: 1 });
    assert.deepEqual({ ...r.results[0], opId: 0, by: r.results[0].by.name }, { opId: 0, status: "gone", visitorId: a, reason: "removed", by: "이담당", at: clock.toISOString() });
    assert.equal(r.results[1].status, "applied");
    assert.deepEqual([r.results[2].status, r.results[2].reason], ["gone", "missing"]);
    assert.deepEqual(r.ended.map((e: any) => [e.visitorId, e.state, e.by.name, e.provisionId, e.total, e.count]), [[a, "removed", "이담당", null, null, null]]);
    // 끝난 고객의 물품과 비고는 남기지 않는다. 다시 넣으면 처음부터다
    assert.equal(await count("counter_lines", `visitor_id = ${a}`), 0);
    const again = await put(kim, c);
    assert.notEqual(again, a);
    assert.deepEqual(cart(await look(kim), again), []);
  });

  it("본 뒤에 남이 담았으면 빼지 않고 알린다(version을 보냈을 때)", async () => {
    const id = await put(kim, await customer("박구름"));
    await ops(lee, { type: "add_line", visitorId: id, productId: rice, delta: 1 });
    const r = await ops(kim, { type: "remove_visitor", visitorId: id, version: 0 });
    assert.deepEqual([r.results[0].status, r.results[0].version], ["conflict", 1]);
    assert.equal((await ops(kim, { type: "remove_visitor", visitorId: id, version: 1 })).results[0].status, "applied");
  });

  it("상품이 지워지면 그 줄은 이름만 남고 더 담거나 되돌릴 수 없다. 빼기는 된다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 2], [milk, 2]);
    await ops(kim, { type: "remove_line", visitorId: id, key: `p${milk}` });
    await pool.query("DELETE FROM products WHERE id = ANY($1)", [[rice, milk]]);
    const s = await look(lee);
    assert.deepEqual(visitorOf(s, id).lines, [{ key: `p${rice}`, productId: null, name: "쌀", category: "곡류", price: 5, quantity: 2 }]);
    const on = { visitorId: id, key: `p${rice}` };
    const r = await ops(
      kim,
      { type: "add_line", visitorId: id, productId: rice, delta: 1 },
      { type: "change_qty", ...on, delta: 1 },
      { type: "restore_line", visitorId: id, key: `p${milk}`, quantity: 2 },
      { type: "change_qty", ...on, delta: -1 },
      { type: "remove_line", ...on },
    );
    assert.deepEqual(r.results.map((x: any) => x.code ?? x.delta), ["PRODUCT_GONE", "PRODUCT_GONE", "PRODUCT_GONE", -1, -1]);
  });

  it("고객이 지워지면 대기도 함께 사라진다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 1]);
    const { body } = await boss.get(`/api/customers/${c}`);
    assert.equal((await boss.post(`/api/customers/${c}/delete`, { version: body.customer.version })).status, 200);
    const s = await look(kim);
    assert.deepEqual([s.visitors, s.ended], [[], []]);
    assert.equal((await ops(kim, { type: "add_line", visitorId: id, productId: rice, delta: 1 })).results[0].reason, "missing");
    assert.equal((await count("counter_visitors")) + (await count("counter_lines")), 0);
  });

  it("큰 입력과 틀린 입력: 한도를 넘는 것은 그 변경만, 모양이 틀리면 묶음 전체를 받지 않는다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 998]);
    const over = await ops(kim, { type: "add_line", visitorId: id, productId: rice, delta: 2 }, { type: "change_qty", visitorId: id, key: `p${rice}`, delta: 2 }, { type: "add_line", visitorId: id, productId: rice, delta: 1 });
    assert.deepEqual(over.results.map((x: any) => x.code ?? x.delta), ["QTY_OVER", "QTY_OVER", 1]);
    const { rows } = await pool.query<{ id: number }>("INSERT INTO products(name, price) SELECT '물품' || g, 0 FROM generate_series(1, 200) g RETURNING id");
    const many = await ops(kim, ...rows.map((p) => ({ type: "add_line", visitorId: id, productId: p.id, delta: 1 })));
    assert.equal(many.results.filter((x: any) => x.status === "applied").length, 199);
    assert.equal(many.results.at(-1).code, "LINES_OVER");
    // 200가지에서 하나를 빼고 다른 것을 담은 뒤에는 되돌릴 자리가 없다
    const swap = await ops(kim, { type: "remove_line", visitorId: id, key: `p${rice}` }, { type: "add_line", visitorId: id, productId: rows.at(-1)!.id, delta: 1 }, { type: "restore_line", visitorId: id, key: `p${rice}`, quantity: 1 });
    assert.deepEqual(swap.results.map((x: any) => x.code ?? x.delta), [-999, 1, "LINES_OVER"]);

    const before = (await look(kim)).rev;
    const good = { opId: randomUUID(), type: "set_lifelove", visitorId: id, value: true };
    for (const bad of [
      [],
      Array.from({ length: 501 }, () => ({ ...good, opId: randomUUID() })),
      [good, { opId: randomUUID(), type: "add_line", visitorId: id, productId: rice, delta: 1000 }],
      [good, { opId: randomUUID(), type: "add_line", visitorId: id, productId: rice, delta: 0 }],
      [good, { opId: randomUUID(), type: "change_qty", visitorId: id, key: "x", delta: 1 }],
      [good, { opId: "1", type: "set_lifelove", visitorId: id, value: true }],
      [good, { opId: randomUUID(), type: "nope" }],
      [good, { opId: randomUUID(), type: "set_note", visitorId: id, note: "가".repeat(2001), from: "" }],
    ]) {
      const r = await kim.post("/api/counter/ops", { ops: bad });
      assert.deepEqual([r.status, r.body.error], [400, "BAD_REQUEST"]);
    }
    assert.equal((await look(kim)).rev, before);
    assert.equal((await kim.get("/api/counter?on=x")).status, 400);
  });

  it("앞 직원이 못 보낸 변경이나 기록은, 그사이 들어온 다른 직원의 이름으로 반영하지 않는다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 1]);
    const { rows } = await pool.query<{ id: number }>("SELECT id FROM users WHERE tailscale_login IN ('kim@example.com', 'lee@example.com') ORDER BY tailscale_login");
    const [kimId, leeId] = rows.map((u) => u.id) as [number, number];
    const add = [{ opId: randomUUID(), type: "add_line", visitorId: id, productId: rice, delta: 1 }];
    const wrong = await lee.post("/api/counter/ops", { ops: add, by: kimId });
    assert.deepEqual([wrong.status, wrong.body.error], [409, "OTHER_STAFF"]);
    assert.deepEqual(cart(await look(lee), id), [["쌀", 1]]);
    assert.equal((await lee.post("/api/counter/ops", { ops: add, by: leeId })).body.results[0].status, "applied");
    const v = visitorOf(await look(lee), id);
    const late = await lee.post("/api/provisions", recordBody(v, { counter: { visitorId: id, version: v.version, by: kimId } }));
    assert.deepEqual([late.status, late.body.error], [409, "OTHER_STAFF"]);
    assert.equal(await count("provisions"), 0);
    assert.equal((await lee.post("/api/provisions", recordBody(v, { counter: { visitorId: id, version: v.version, by: leeId } }))).status, 201);
  });

  it("쉬지 않고 담는 동안에도 누가 열었는지 이어지게, 변경에 연 고객을 실어 보낸다", async () => {
    const id = await put(kim, await customer("박구름"));
    const send = (extra: object) => kim.post("/api/counter/ops", { ops: [{ opId: randomUUID(), type: "add_line", visitorId: id, productId: rice, delta: 1 }], ...extra });
    await send({ on: id });
    assert.deepEqual((await look(lee)).presence.map((p: any) => p.visitorId), [id]);
    // 싣지 않으면 그대로, null이면 바로 사라진다
    await send({});
    assert.equal((await look(lee)).presence.length, 1);
    await send({ on: null });
    assert.deepEqual((await look(lee)).presence, []);
  });

  it("한꺼번에 기다리는 고객은 200명까지", async () => {
    const { rows } = await pool.query<{ id: number }>("INSERT INTO customers(name, status) SELECT '고객' || g, '지원' FROM generate_series(1, 201) g RETURNING id");
    const r = await ops(kim, ...rows.map((c) => ({ type: "add_visitor", customerId: c.id })));
    assert.equal(r.visitors.length, 200);
    assert.equal(r.results.at(-1).code, "QUEUE_FULL");
  });
});

describe("창구 함께 보기: 기록", () => {
  it("본 그대로 기록하면 모두에게 누가 기록했는지 보인다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 2]);
    await ops(lee, { type: "set_note", visitorId: id, note: "봉투 둘", from: "" });
    const r = await record(lee, id, { note: "봉투 둘" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const s = await look(kim);
    assert.deepEqual(s.visitors, []);
    assert.deepEqual(s.ended.map((e: any) => [e.visitorId, e.state, e.by.name, e.provisionId, e.total, e.count]), [[id, "recorded", "이담당", r.body.provision.id, 10, 2]]);
    // 제공 기록으로 남았으니 대기에는 물품과 비고를 두지 않는다. 감사 기록은 제공 하나뿐
    assert.equal(await count("counter_lines"), 0);
    assert.equal(await count("counter_visitors", "note <> ''"), 0);
    assert.deepEqual((await pool.query("SELECT type FROM audit_logs WHERE type LIKE 'provision%' OR type LIKE 'counter%'")).rows, [{ type: "provision_created" }]);
    const late = await ops(kim, { type: "add_line", visitorId: id, productId: rice, delta: 1 });
    assert.deepEqual([late.results[0].reason, late.results[0].by.name], ["recorded", "이담당"]);
  });

  it("두 PC에서 동시에 기록하면 한 번만 되고, 다른 쪽은 누가 했는지 안다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 1]);
    const v = visitorOf(await look(kim), id);
    const r = await Promise.all([kim, lee, boss].map((pc) => pc.post("/api/provisions", recordBody(v))));
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409]);
    for (const x of r.filter((y) => y.status === 409)) {
      assert.equal(x.body.error, "ALREADY_HANDLED");
      assert.equal(x.body.details.reason, "recorded");
      assert.match(x.body.message, /님이 이미 기록했어요/);
    }
    assert.equal(await count("provisions"), 1);
    assert.equal(await count("visits"), 1);
  });

  it("답을 못 받아 같은 요청을 다시 보내면 처음 기록을 돌려준다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 1]);
    const body = recordBody(visitorOf(await look(kim), id));
    const a = await kim.post("/api/provisions", body);
    const b = await kim.post("/api/provisions", body);
    assert.deepEqual([a.status, b.status, b.body.provision.id], [201, 200, a.body.provision.id]);
  });

  it("본 뒤에 남이 담으면 CART_CHANGED와 지금 모습. 다시 보고 기록하면 된다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 1]);
    const v = visitorOf(await look(kim), id);
    await ops(lee, { type: "add_line", visitorId: id, productId: milk, delta: 2 });
    const r = await kim.post("/api/provisions", recordBody(v));
    assert.deepEqual([r.status, r.body.error, r.body.details.reason], [409, "CART_CHANGED", "version"]);
    const now = r.body.details.visitor;
    assert.deepEqual(now, { id, version: v.version + 1, lifelove: false, note: "", lines: visitorOf(await look(kim), id).lines });
    assert.equal(await count("provisions"), 0);
    assert.equal((await kim.post("/api/provisions", recordBody({ ...now, customerId: v.customerId }))).status, 201);
  });

  it("기록과 담기가 겹치면, 담은 것이 기록에 들어가거나 끝났다고 알려 준다. 사라지는 것은 없다", async () => {
    for (let i = 0; i < 12; i++) {
      const id = await put(kim, await customer(`고객${i}`), [rice, 1]);
      const v = visitorOf(await look(kim), id);
      const [rec, add] = await Promise.all([kim.post("/api/provisions", recordBody(v)), ops(lee, { type: "add_line", visitorId: id, productId: milk, delta: 1 })]);
      if (rec.status === 201) assert.equal(add.results[0].status, "gone");
      else {
        assert.equal(rec.body.error, "CART_CHANGED");
        assert.equal(add.results[0].status, "applied");
        assert.deepEqual(cart(await look(kim), id), [["쌀", 1], ["우유", 1]]);
      }
    }
    assert.deepEqual(errors, []);
  });

  it("아직 보내지 않은 것이 섞였거나 점수가 바뀌었으면 기록하지 않는다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 1]);
    const v = visitorOf(await look(kim), id);
    const items = await kim.post("/api/provisions", recordBody(v, { items: [{ productId: rice, quantity: 2 }] }));
    assert.deepEqual([items.body.error, items.body.details.reason], ["CART_CHANGED", "items"]);
    assert.equal((await kim.post("/api/provisions", recordBody(v, { lifelove: true }))).body.details.reason, "items");
    await pool.query("UPDATE products SET price = 5.5 WHERE id = $1", [rice]);
    const seen = { visitorId: id, version: v.version, total: 5 };
    const price = await kim.post("/api/provisions", recordBody(v, { counter: seen }));
    assert.deepEqual([price.body.error, price.body.details.reason, price.body.details.visitor.lines[0].price], ["CART_CHANGED", "price", 5.5]);
    const ok = await kim.post("/api/provisions", recordBody(v, { counter: { ...seen, total: 5.5 } }));
    assert.deepEqual([ok.status, ok.body.provision.total], [201, 5.5]);
  });

  it("30점·분기 생명사랑·지워진 상품 확인은 그대로고, 막히면 대기도 그대로 남는다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 7]);
    assert.equal((await record(kim, id)).body.error, "POINTS_OVER");
    await ops(kim, { type: "change_qty", visitorId: id, key: `p${rice}`, delta: -5 }, { type: "set_lifelove", visitorId: id, value: true });
    await pool.query("INSERT INTO provisions(customer_id, customer_name, total, provided_at, lifelove, quarter_key) VALUES ($1, '', 1, '2026-10-05T01:00:00Z', true, '2026-Q4')", [c]);
    assert.equal((await record(kim, id)).body.error, "CONFIRM_REQUIRED");
    const v = visitorOf(await look(kim), id);
    assert.equal(v.info.lifeloveThisQuarter, true);
    await pool.query("DELETE FROM products WHERE id = $1", [rice]);
    assert.equal((await kim.post("/api/provisions", recordBody(v))).body.error, "PRODUCT_GONE");
    assert.equal(visitorOf(await look(kim), id).version, v.version);
  });

  it("뺀 고객, 다른 고객, 없는 대기 번호로는 기록하지 않는다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 1]);
    const v = visitorOf(await look(kim), id);
    const other = await customer("한바다");
    assert.deepEqual([(await kim.post("/api/provisions", recordBody(v, { customerId: other }))).body.error], ["COUNTER_MISMATCH"]);
    await ops(lee, { type: "remove_visitor", visitorId: id });
    const r = await kim.post("/api/provisions", recordBody(v));
    assert.deepEqual([r.body.error, r.body.details.reason, r.body.details.by.name], ["ALREADY_HANDLED", "removed", "이담당"]);
    assert.equal((await kim.post("/api/provisions", recordBody({ ...v, id: 9999 }))).body.details.reason, "missing");
    assert.equal(await count("provisions"), 0);
  });

  it("counter 없이 기록하는 옛 화면: 같은 고객이 기다리고 있었으면 함께 끝난다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [milk, 3]);
    const body = { requestId: randomUUID(), customerId: c, items: [{ productId: rice, quantity: 1 }] };
    const r = await lee.post("/api/provisions", body);
    assert.equal(r.status, 201);
    assert.equal(r.body.provision.items.length, 1);
    assert.deepEqual((await look(kim)).ended.map((e: any) => [e.visitorId, e.state]), [[id, "recorded"]]);
    // 기다리지 않던 고객이면 창구는 건드리지 않는다
    const rev = (await look(kim)).rev;
    assert.equal((await lee.post("/api/provisions", { ...body, requestId: randomUUID(), customerId: await customer("한바다") })).status, 201);
    assert.equal((await look(kim)).rev, rev);
  });

  it("기록을 지우면 같은 날 다시 대기에 넣을 수 있다", async () => {
    const c = await customer("박구름");
    const id = await put(kim, c, [rice, 1]);
    const { provision } = (await record(kim, id)).body;
    assert.equal((await ops(kim, { type: "add_visitor", customerId: c })).results[0].code, "MONTHLY_LIMIT");
    assert.equal((await boss.post(`/api/provisions/${provision.id}/delete`, { version: provision.version })).status, 200);
    assert.equal((await look(kim)).ended[0].provisionId, null);
    assert.notEqual(await put(kim, c), id);
  });
});

describe("창구 함께 보기: 답을 기다리다 끊은 기록(화면은 10초쯤에서 끊는다)", () => {
  it("끊은 요청이 뒤에서 끝나는 사이 같은 번호로 다시 보내면 한 번만 기록되고 그 기록을 돌려준다. 담은 것을 바꿔 새 번호로 보낸 것은 막힌다", async () => {
    const id = await put(kim, await customer("박구름"), [rice, 1]);
    const body = recordBody(visitorOf(await look(kim), id));
    const server = local.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const slow = await pool.connect();
    try {
      // 고객 줄을 다른 일이 쥐고 있어 기록이 기다린다.
      await slow.query("BEGIN");
      await slow.query("SELECT 1 FROM customers WHERE id = $1 FOR UPDATE", [body.customerId]);
      const waiting = async (n: number) => {
        while ((await pool.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0]!.n < n) await new Promise((r) => setTimeout(r, 10));
      };
      const cut = new AbortController();
      const first = fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/provisions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: [...boss.cookies].map(([k, v]) => `${k}=${v}`).join("; ") },
        body: JSON.stringify(body),
        signal: cut.signal,
      }).then(() => "답", () => "끊음");
      await waiting(1);
      cut.abort();
      assert.equal(await first, "끊음");
      const again = boss.post("/api/provisions", body);
      const other = kim.post("/api/provisions", { ...body, requestId: randomUUID() });
      await waiting(3);
      await slow.query("COMMIT");
      assert.equal((await again).status, 200);
      assert.equal((await other).body.error, "ALREADY_HANDLED");
      assert.equal(await count("provisions"), 1);
      assert.equal(await count("visits"), 1);
    } finally {
      slow.release();
      server.close();
    }
  });
});

describe("창구 함께 보기: 날과 세션", () => {
  it("자정(한국 시간)을 넘기면 빈 대기로 시작하고, 어제 것은 첫 변경 때 지운다", async () => {
    clock = new Date("2026-12-16T14:59:30Z"); // 23:59:30 KST
    const a = await customer("박구름");
    const id = await put(kim, a, [rice, 1]);
    const gone = await put(kim, await customer("한바다"));
    await ops(kim, { type: "remove_visitor", visitorId: gone });
    const v = visitorOf(await look(kim), id);
    const last = await look(kim);

    clock = new Date("2026-12-16T15:00:10Z"); // 다음 날 00:00:10
    const s = await look(kim, `?seen=${last.seen}`);
    assert.deepEqual([s.day, s.rev, s.visitors, s.ended], ["2026-12-17", 0, [], []]);
    // 어제 연 화면에서 온 변경과 기록은 반영되지 않는다
    assert.equal((await ops(kim, { type: "add_line", visitorId: id, productId: rice, delta: 1 })).results[0].reason, "missing");
    assert.equal((await kim.post("/api/provisions", recordBody(v))).body.details.reason, "missing");
    assert.equal(await count("counter_visitors"), 2);
    // 새 날의 첫 변경
    const next = await put(lee, a);
    assert.notEqual(next, id);
    assert.equal(await count("counter_visitors"), 1);
    assert.equal(await count("counter_lines"), 0);
    assert.equal(await count("counter_ops"), 1);
    assert.equal(await count("counter_days"), 1);
  });

  it("화면이 보던 창구의 날(day)이 지났으면 대기에 넣지 않는다. 날을 싣지 않는 옛 화면은 전과 같다", async () => {
    clock = new Date("2026-12-16T14:59:30Z"); // 23:59:30 KST
    const c = await customer("박구름");
    const { day } = await look(kim);
    const add = { opId: randomUUID(), type: "add_visitor", customerId: c, day };
    assert.equal((await ops(kim, add)).results[0].status, "applied");

    clock = new Date("2026-12-16T15:00:10Z"); // 다음 날 00:00:10
    const b = await put(lee, await customer("한바다")); // 새 날의 첫 변경이 어제 변경 번호까지 지운다
    const late = await ops(kim, add, { type: "add_line", visitorId: b, productId: rice, delta: 1 });
    assert.deepEqual([late.results[0].status, late.results[0].code, late.results[1].status], ["refused", "DAY_CHANGED", "applied"]);
    assert.deepEqual(late.visitors.map((v: any) => v.id), [b]);
    // 오늘 이미 기다리는 고객이어도 어제 하던 것을 잇지 않는다
    const again = await put(lee, c);
    assert.equal((await ops(kim, { ...add, opId: randomUUID() })).results[0].code, "DAY_CHANGED");
    assert.deepEqual((await ops(kim, { ...add, opId: randomUUID(), day: "2026-12-17" })).results[0].existed, true);
    assert.equal((await ops(kim, { type: "add_visitor", customerId: c })).results[0].visitorId, again);
    assert.equal((await kim.post("/api/counter/ops", { ops: [{ ...add, opId: randomUUID(), day: "어제" }] })).status, 400);
  });

  it("아무도 창구를 쓰지 않아도 정리 때 지난 날의 것을 지운다. 오늘 것은 그대로다", async () => {
    clock = new Date("2026-12-16T14:59:30Z"); // 23:59:30 KST
    await put(kim, await customer("박구름"), [rice, 1]);
    await clearPastCounter(pool, clock);
    assert.deepEqual([await count("counter_visitors"), await count("counter_lines")], [1, 1]);
    clock = new Date("2026-12-16T15:00:10Z"); // 다음 날 00:00:10
    await clearPastCounter(pool, clock);
    for (const table of ["counter_visitors", "counter_lines", "counter_ops", "counter_days"]) assert.equal(await count(table), 0, table);
  });

  it("다른 일이 쥐고 있는 어제 줄은 기다리지 않고 남겼다가 다음 변경 때 지운다", async () => {
    await put(kim, await customer("박구름"), [rice, 1]);
    clock = new Date("2026-12-17T01:00:00Z");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT 1 FROM counter_lines FOR UPDATE");
      const b = await put(kim, await customer("한바다"));
      assert.equal(await count("counter_visitors"), 2);
      await c.query("COMMIT");
      await ops(kim, { type: "set_lifelove", visitorId: b, value: true });
      assert.equal(await count("counter_visitors"), 1);
    } finally {
      c.release();
    }
  });

  it("사무실 PC: PIN 세션이 끝난 뒤에는 보거나 바꿀 수 없고, 보기만으로는 세션이 늘지 않는다", async () => {
    const { rows } = await pool.query<{ id: number }>("UPDATE users SET pin_hash = $1 WHERE tailscale_login = 'kim@example.com' RETURNING id", [await hashPin("482913")]);
    const pc = await office("상담실 PC");
    const login = async () => assert.equal((await pc.post("/api/pin/login", { userId: rows[0]!.id, pin: "482913" })).status, 200);
    await login();
    const id = await put(pc, await customer("박구름"));
    assert.equal(visitorOf(await look(lee), id).addedBy.name, "김담당");

    // 9분마다 보기만 하면 10분(+1분) 뒤에 잠긴다
    clock = new Date(clock.getTime() + 9 * 60_000);
    assert.equal((await pc.get(`/api/counter?on=${id}`)).status, 200);
    clock = new Date(clock.getTime() + 2 * 60_000 + 1);
    const op = { opId: randomUUID(), type: "add_line", visitorId: id, productId: rice, delta: 1 };
    const late = await pc.post("/api/counter/ops", { ops: [op] });
    assert.deepEqual([late.status, late.body.error], [403, "PIN_REQUIRED"]);
    assert.equal((await pc.get("/api/counter")).status, 403);
    assert.deepEqual(cart(await look(lee), id), []);
    // 다시 PIN을 넣고 같은 op를 보내면 한 번 반영된다
    await login();
    assert.equal((await ops(pc, op)).results[0].status, "applied");
    assert.deepEqual(cart(await look(lee), id), [["쌀", 1]]);
  });
});

describe("창구 함께 보기: 교착", () => {
  it("담기·기록·고객 고치기와 지우기·상품 지우기·제공 맞바꾸기가 한꺼번에 겹쳐도 서로 기다리다 멈추지 않는다", async () => {
    for (let round = 0; round < 4; round++) {
      const customers = await Promise.all(Array.from({ length: 6 }, (_, i) => customer(`고객${round}-${i}`)));
      const products = await Promise.all(Array.from({ length: 6 }, (_, i) => product(`물품${round}-${i}`, 0.5)));
      const swapA = await customer(`바꿈${round}-가`);
      const swapB = await customer(`바꿈${round}-나`);
      const visitors: number[] = [];
      for (const c of customers) visitors.push(await put(kim, c, ...products.slice(0, 4).map((p): [number, number] => [p, 1])));
      const swap: any[] = [];
      for (const c of [swapA, swapB]) swap.push((await kim.post("/api/provisions", { requestId: randomUUID(), customerId: c, items: [{ productId: products[0], quantity: 1 }] })).body.provision);
      const state = await look(boss);
      const shuffled = <T>(xs: T[]) => xs.map((x) => [Math.random(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
      const detail = async (c: number) => (await boss.get(`/api/customers/${c}`)).body.customer;
      const pv = async (p: number) => (await boss.get(`/api/products/${p}`)).body.product.version;
      const [delC, delP1, delP2] = [(await detail(customers[0]!)).version, await pv(products[1]!), await pv(products[3]!)];

      const edits = await Promise.all([customers[4]!, customers[5]!].map(detail));

      const jobs: (() => Promise<{ status: number }>)[] = [];
      for (const pc of [kim, lee, boss, kim]) {
        jobs.push(() =>
          pc.post("/api/counter/ops", {
            ops: shuffled(visitors).flatMap((visitorId) => [
              ...shuffled(products).map((productId) => ({ opId: randomUUID(), type: "add_line", visitorId, productId, delta: 1 })),
              { opId: randomUUID(), type: "remove_line", visitorId, key: `p${products[2]}` },
            ]),
          }),
        );
      }
      jobs.push(() => lee.post("/api/counter/ops", { ops: shuffled(visitors.slice(4)).map((visitorId) => ({ opId: randomUUID(), type: "remove_visitor", visitorId })) }));
      for (const v of [visitors[1]!, visitors[2]!]) jobs.push(() => kim.post("/api/provisions", recordBody(visitorOf(state, v))));
      // 옛 화면의 기록: 대기에 담긴 것과 다른 상품
      jobs.push(() => lee.post("/api/provisions", { requestId: randomUUID(), customerId: customers[3], items: [{ productId: products[5], quantity: 1 }, { productId: products[4], quantity: 1 }] }));
      jobs.push(() => boss.post(`/api/customers/${customers[0]}/delete`, { version: delC }));
      jobs.push(() => boss.post(`/api/products/${products[1]}/delete`, { version: delP1 }));
      jobs.push(() => boss.post(`/api/products/${products[3]}/delete`, { version: delP2 }));
      for (const { id, version: v, lastVisit: _, ...fields } of edits) {
        jobs.push(async () => boss.patch(`/api/customers/${id}`, { version: v, customer: { ...fields, note: "고침" }, fields: ["note"] }));
      }
      jobs.push(async () => boss.patch(`/api/provisions/${swap[0].id}`, { version: swap[0].version, swapWith: { id: swap[1].id, version: swap[1].version } }));
      for (let i = 0; i < 4; i++) jobs.push(() => lee.get("/api/counter"));

      const r = await Promise.all(shuffled(jobs).map((j) => j()));
      assert.deepEqual(errors.map(String), []);
      assert.ok(r.every((x) => x.status < 500 && x.status !== 400 && x.status !== 404), JSON.stringify(r.map((x) => x.status)));
      assert.equal(r.filter((x) => x.status === 409).length <= 3, true, "기록 셋 말고는 막히지 않는다");
      // 끝난 대기에 남은 줄이 없고, 기록한 고객마다 제공은 하나다
      assert.equal(await count("counter_lines l JOIN counter_visitors v ON v.id = l.visitor_id", "v.state <> 'waiting'"), 0);
      assert.equal(await count("counter_visitors", `customer_id = ${customers[0]}`), 0);
      assert.equal(await count("(SELECT 1 FROM provisions GROUP BY customer_id HAVING count(*) > 1) x"), 0);
    }
  });

  it("같은 상품을 담은 두 고객을 빼는 것과 그 상품 지우기가 엇갈려도 멈추지 않는다", async () => {
    const a = await put(kim, await customer("박구름"), [rice, 1]);
    const b = await put(kim, await customer("한바다"), [rice, 1]);
    /** 줄이 잠기기를 기다리는 연결이 n개가 될 때까지. */
    const blocked = async (n: number) => {
      for (let i = 0; i < 100; i++) {
        const { rows } = await pool.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
        if (rows[0].n >= n) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.fail(`기다리는 연결이 ${n}개가 되지 않았어요`);
    };
    const { version } = (await boss.get(`/api/products/${rice}`)).body.product;
    const holder = await pool.connect();
    try {
      // 첫 고객의 줄을 쥐고 있는 동안 상품 지우기가 먼저 줄을 서고, 빼기는 반대 차례(둘째, 첫째)로 온다
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM counter_lines WHERE visitor_id = $1 FOR UPDATE", [a]);
      const del = boss.post(`/api/products/${rice}/delete`, { version });
      void del.then(() => undefined);
      await blocked(1);
      const both = ops(kim, { type: "remove_visitor", visitorId: b }, { type: "remove_visitor", visitorId: a });
      await blocked(2);
      await holder.query("COMMIT");
      assert.equal((await del).status, 200);
      assert.deepEqual((await both).results.map((x: any) => x.status), ["applied", "applied"]);
    } finally {
      holder.release();
    }
    assert.deepEqual(errors, []);
    assert.equal(await count("counter_lines"), 0);
  });
});
