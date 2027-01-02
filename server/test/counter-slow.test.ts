import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { Browser, PUBLIC_ORIGIN } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

/**
 * 느린 연결의 창구(설계 1장 '창구 함께 보기'). 화면의 맞추는 코드(web/…/counterSync.ts, recordVisitor.ts)를 진짜 서버와 DB에 붙이고,
 * 중계를 거친 것처럼 요청마다 0.25초(열에 하나 0.6초)씩 늦춘다. 본 것과 남은 것이 하나도 어긋나지 않아야 한다. 데이터는 모두 가짜다.
 */
const here = (p: string) => new URL(`../../web/src/features/provision/${p}`, import.meta.url).href;
// 화면 코드는 다른 설정으로 타입을 보므로(web/tsconfig.json) 여기서는 이름만 빌린다.
const { CounterSync } = (await import(here("counterSync.ts"))) as { CounterSync: any };
const { recordVisitor } = (await import(here("recordVisitor.ts"))) as { recordVisitor: (sync: any, key: number, opts: object) => Promise<any> };

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let errors: unknown[];
/** 서버의 시계를 지금에서 얼마나 옮겼는지(자정 시험). */
let shift = 0;
const serverTime = (iso: string) => void (shift = Date.parse(iso) - Date.now());
const pcs: Pc[] = [];

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  for (const pc of pcs.splice(0)) pc.sync.dispose();
  await sleep(1_000);
  await db.drop();
});
beforeEach(async () => {
  for (const pc of pcs.splice(0)) pc.sync.dispose();
  // 앞 시험이 보내 둔 늦은 요청이 끝날 때까지.
  await sleep(50);
  await pool.query(
    `TRUNCATE counter_days, counter_ops, counter_lines, counter_visitors, notifications, audit_logs, approvals, pin_sessions, devices, users,
              provision_exchanges, provision_items, provisions, visits, customers, products, category_policies, deleted_provision_requests RESTART IDENTITY CASCADE`,
  );
  errors = [];
  shift = 0;
  const hub = new AccessHub(pool, { publicOrigin: PUBLIC_ORIGIN });
  app = createApp({ pool, hub, origin: "local", now: () => new Date(Date.now() + shift), logError: (e) => errors.push(e) });
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(ok: () => unknown, what: string, ms = 8_000) {
  const end = performance.now() + ms;
  while (!(await ok())) {
    if (performance.now() > end) assert.fail(`기다려도 되지 않았어요: ${what}`);
    await sleep(5);
  }
}

class Down extends Error {
  readonly status = 0;
  readonly code = "NETWORK";
}
type Line = { key: string; name: string; quantity: number };
interface Visitor {
  key: number;
  id: number | null;
  customerId: number;
  version: number;
  note: string;
  lines: Line[];
  categories: string[];
  others: { user: { name: string } }[];
}

/** 한 PC의 창구 화면. 요청마다 늦고, 끊거나 답만 잃게 할 수 있다. */
class Pc {
  readonly sync: any;
  readonly notices: any[] = [];
  requests = 0;
  /** 보낸 요청이 아예 닿지 않음 / 서버에는 닿았지만 답을 잃음. */
  down: "none" | "request" | "reply" = "none";
  constructor(
    private readonly browser: Browser,
    readonly me: { id: number; name: string },
    /** 왕복 시간(ms). 둘로 주면 가는 데와 오는 데. */
    public lag: (n: number) => number | [up: number, down: number],
    today?: () => string,
  ) {
    this.sync = new CounterSync({
      me,
      today,
      api: {
        look: (seen: string | null, on: number | null) => this.call(() => this.browser.get(`/api/counter?${new URLSearchParams({ ...(seen ? { seen } : {}), ...(on ? { on: String(on) } : {}) })}`)),
        send: (ops: object[], on: number | null) => this.call(() => this.browser.post("/api/counter/ops", { ops, on, by: me.id })),
      },
    });
    this.sync.notify = (n: any) => this.notices.push(n);
    this.sync.onUnclear = (key: number) => void this.record(key);
    pcs.push(this);
  }
  async call(run: () => Promise<{ status: number; body: any }>) {
    const lag = this.lag(++this.requests);
    const [up, back] = typeof lag === "number" ? [lag / 2, lag / 2] : lag;
    await sleep(up);
    if (this.down === "request") throw new Down();
    const r = await run();
    await sleep(back);
    if (this.down !== "none") throw new Down();
    if (r.status >= 400) throw Object.assign(new Error(r.body.message), { status: r.status, code: r.body.error, details: r.body.details });
    return r.body;
  }
  record(key: number, confirm: object = {}) {
    return recordVisitor(this.sync, key, { confirm, post: (body: object) => this.call(() => this.browser.post("/api/provisions", body)).then((r) => r.provision) });
  }
  visitors = (): Visitor[] => this.sync.snapshot().visitors;
  of = (customerId: number) => this.visitors().find((v) => v.customerId === customerId);
  cart = (customerId: number) => (this.of(customerId)?.lines ?? []).map((l) => [l.name, l.quantity]);
  settled = () => this.sync.snapshot().ready && this.sync.snapshot().unsent === 0;
}
/** 요청 하나에 0.25초, 열에 하나는 0.6초(2026-12-29에 잰 중계의 왕복). */
const RELAY = (n: number): number => (n % 10 === 0 ? 600 : 250);

async function pc(name: string, lag: Pc["lag"] = RELAY, today?: () => string): Promise<Pc> {
  const login = `${randomUUID()}@example.com`;
  const { rows } = await pool.query<{ id: number }>("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ($1, $2, 'staff', 'active') RETURNING id", [login, name]);
  const b = new Browser(app);
  b.cookies.set(...((await signIn(pool, login)).split("=") as [string, string]));
  const out = new Pc(b, { id: rows[0]!.id, name }, lag, today);
  out.sync.watch();
  return out;
}
const customer = async (name: string) => (await pool.query<{ id: number }>("INSERT INTO customers(name, status) VALUES ($1, '지원') RETURNING id", [name])).rows[0]!.id;
const products = async (n: number, categories = ["곡류"]) =>
  (await pool.query<{ id: number; name: string; category: string }>("INSERT INTO products(name, category, price) SELECT '물품' || g, ($2::text[])[1 + (g - 1) % cardinality($2::text[])], 0.5 FROM generate_series(1, $1) g RETURNING id, name, category", [n, categories])).rows.map((p) => ({ ...p, price: 0.5 }));
const stored = async (customerId: number) =>
  (
    await pool.query<{ name: string; quantity: number }>(
      "SELECT l.name, l.quantity FROM counter_lines l JOIN counter_visitors v ON v.id = l.visitor_id WHERE v.customer_id = $1 AND v.state = 'waiting' AND l.quantity > 0 ORDER BY l.seq",
      [customerId],
    )
  ).rows.map((l) => [l.name, l.quantity]);
const count = async (table: string) => (await pool.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)).rows[0]!.n;
const sum = (lines: (string | number)[][]) => lines.reduce((n, l) => n + Number(l[1]), 0);

describe("창구 함께 보기: 느린 연결", () => {
  it("막 넣은 고객에게 바코드 20개를 60ms 간격으로 몰아 찍어도 바로 담겨 보이고, 순서와 수량 그대로 한 번씩만 남는다", async (t) => {
    const [a, b] = [await pc("김담당"), await pc("이담당")];
    const c = await customer("박구름");
    const all = await products(12);
    await until(() => a.settled() && b.settled(), "처음 보기");
    const before = a.requests;
    const start = performance.now();
    const key = a.sync.addVisitor(c);
    a.sync.select(key);
    // 찍은 차례: 1~12, 그 뒤 여덟은 앞의 것을 다시.
    const scans = [...all, ...all.slice(0, 8)];
    const shown: number[] = [];
    for (const [i, p] of scans.entries()) {
      const at = performance.now();
      assert.equal(a.sync.addLine(key, p, 1), true);
      assert.equal(sum(a.cart(c)), i + 1, "찍은 그 자리에서 보여야 한다");
      shown.push(performance.now() - at);
      await sleep(60);
    }
    const last = performance.now();
    const want = all.map((p, i) => [p.name, i < 8 ? 2 : 1]);
    assert.deepEqual(a.cart(c), want);
    await until(() => sum(b.cart(c)) === 20, "다른 PC에 모두 보임");
    const other = performance.now() - last;
    await until(a.settled, "모두 보냄");
    assert.deepEqual(a.cart(c), want);
    assert.deepEqual(b.cart(c), want);
    assert.deepEqual(await stored(c), want);
    // 스무 번을 스무 요청으로 보내면 중계에서 줄을 선다.
    const sent = a.requests - before;
    assert.ok(sent <= 14, `요청 ${sent}번`);
    t.diagnostic(`찍고 담겨 보이기까지 평균 ${(shown.reduce((x, y) => x + y) / 20).toFixed(2)}ms, 최대 ${Math.max(...shown).toFixed(2)}ms. 마지막을 찍고 다른 PC에 모두 보이기까지 ${other.toFixed(0)}ms. 모두 ${(last - start).toFixed(0)}ms 동안 요청 ${sent}번`);
  });

  it("두 PC가 같은 고객에게 동시에 담으면 모두 더해지고, 서로 1.5초 안팎에 보인다", async (t) => {
    const [a, b] = [await pc("김담당"), await pc("이담당")];
    const c = await customer("박구름");
    const all = await products(5);
    a.sync.addVisitor(c);
    await until(() => b.of(c), "이담당에게도 보임");
    await until(a.settled, "넣기가 끝남");
    a.sync.select(a.of(c)!.key);
    b.sync.select(b.of(c)!.key);
    for (let i = 0; i < 10; i++) {
      a.sync.addLine(a.of(c)!.key, all[i % 5], 1);
      b.sync.addLine(b.of(c)!.key, all[(i * 2) % 5], 2);
      await sleep(60);
    }
    await until(() => a.settled() && b.settled() && sum(a.cart(c)) === 30 && sum(b.cart(c)) === 30, "둘 다 30개");
    assert.deepEqual(a.cart(c), b.cart(c));
    assert.deepEqual(a.cart(c), await stored(c));
    assert.deepEqual(a.of(c)!.others.map((o) => o.user.name), []); // 시험에서는 둘 다 메인 PC라 서로 다른 기기로 보이지 않는다.
    // 남이 담은 것만 '남이 담은 줄'로 알린다.
    const n = a.sync.snapshot().remote.n;
    const at = performance.now();
    b.sync.addLine(b.of(c)!.key, all[0], 1);
    await until(() => sum(a.cart(c)) === 31, "김담당에게 보임");
    t.diagnostic(`한 PC에서 담고 다른 PC에 보이기까지 ${(performance.now() - at).toFixed(0)}ms`);
    assert.ok(performance.now() - at < 2_400);
    assert.deepEqual([a.sync.snapshot().remote.n, a.sync.snapshot().remote.lines], [n + 1, [`p${all[0]!.id}`]]);
  });

  it("담는 중에 끊겨도(요청이 닿지 않거나, 반영됐는데 답만 잃거나) 계속 담기고, 돌아오면 저절로 한 번씩만 반영된다", async (t) => {
    for (const how of ["request", "reply"] as const) {
      const [a, b] = [await pc("김담당"), await pc("이담당")];
      const c = await customer(`고객 ${how}`);
      const all = await products(4);
      const key = a.sync.addVisitor(c);
      a.sync.addLine(key, all[0], 1);
      await until(() => a.settled() && b.of(c), "처음 것은 감");
      a.sync.addLine(key, all[1], 1);
      await sleep(30);
      a.down = how;
      for (let i = 0; i < 6; i++) {
        a.sync.addLine(key, all[2], 1);
        await sleep(60);
      }
      await until(() => a.sync.snapshot().link === "off", "끊긴 것을 앎");
      a.sync.removeLine(key, `p${all[0]!.id}`);
      a.sync.setQty(key, `p${all[1]!.id}`, 3);
      const want = [[all[1]!.name, 3], [all[2]!.name, 6]];
      assert.deepEqual(a.cart(c), want);
      assert.ok(a.sync.snapshot().unsent > 0);
      assert.equal((await a.record(key)).type, "offline");
      assert.equal(await count("provisions"), 0);
      await sleep(1_500);
      assert.deepEqual(a.cart(c), want);
      a.down = "none";
      const at = performance.now();
      await until(a.settled, "돌아와서 모두 보냄");
      t.diagnostic(`${how === "request" ? "닿지 않음" : "답만 잃음"}: 연결이 돌아온 뒤 모두 보내기까지 ${(performance.now() - at).toFixed(0)}ms`);
      assert.equal(a.sync.snapshot().link, "back");
      assert.deepEqual(a.cart(c), want);
      assert.deepEqual(await stored(c), want);
      await until(() => sum(b.cart(c)) === 9, "다른 PC에도 보임");
      await until(() => a.sync.snapshot().link === "on", "알림이 사라짐");
    }
  });

  it("답이 뒤바뀌어 늦게 와도, 담은 것이 잠깐이라도 줄거나 두 배로 보이지 않는다", async () => {
    // 읽기와 보내기가 겹치고 앞뒤가 뒤집힌다.
    const lags = [40, 700, 90, 500, 20, 900, 60, 350];
    const a = await pc("김담당", (n) => lags[n % lags.length]!);
    const c = await customer("박구름");
    const [rice] = await products(1);
    await until(a.settled, "처음 보기");
    const key = a.sync.addVisitor(c);
    a.sync.select(key);
    let mine = 0;
    const wrong: string[] = [];
    a.sync.subscribe(() => {
      const now = sum(a.cart(c));
      if (now !== mine) wrong.push(`${mine}개여야 하는데 ${now}개`);
    });
    for (let i = 0; i < 60; i++) {
      mine++;
      a.sync.addLine(key, rice, 1);
      if (i % 7 === 0) a.sync.poke();
      await sleep(i % 10 === 9 ? 400 : 45);
    }
    await until(a.settled, "모두 보냄");
    await sleep(1_200);
    assert.deepEqual(wrong, []);
    assert.deepEqual(await stored(c), [[rice!.name, 60]]);
  });

  it("보는 사이 담은 것이 있으면, 그 전에 읽은 답도 그 뒤에 읽은 답도 담은 수를 흔들지 않는다", async () => {
    const a = await pc("김담당", () => 10);
    const c = await customer("박구름");
    const [rice] = await products(1);
    await until(a.settled, "처음 보기");
    const key = a.sync.addVisitor(c);
    a.sync.select(key);
    await until(a.settled, "넣음");
    const seen: number[] = [];
    a.sync.subscribe(() => seen.push(sum(a.cart(c))));
    /** 보러 간 바로 뒤에 하나 담는다. 보는 답과 담는 답이 각각 가는 데, 오는 데 걸리는 시간. */
    const race = async (look: [number, number], send: [number, number]) => {
      // 다른 PC의 일이 있어야 통째로 온다(그대로면 목록 없이 온다).
      await pool.query("UPDATE counter_visitors SET note = note || '.' WHERE customer_id = $1", [c]);
      a.lag = () => look;
      const n = a.requests;
      a.sync.poke();
      await until(() => a.requests > n, "보러 감");
      a.lag = () => send;
      seen.length = 0;
      const was = sum(a.cart(c));
      a.sync.addLine(key, rice, 1);
      await sleep(600);
      assert.deepEqual([...new Set(seen)], [was + 1]);
      a.lag = () => 10;
      await until(a.settled, "보냄");
    };
    // 담기 전에 읽은 답이 담은 뒤에 온다: 받아들이면 담은 것이 사라져 보인다.
    await race([5, 400], [60, 20]);
    // 담은 뒤에 읽은 답이 담은 답보다 먼저 온다: 받아들이면 두 배로 보인다.
    await race([200, 5], [5, 450]);
    assert.deepEqual(await stored(c), [[rice!.name, 2]]);
    // 담긴 했는데 답을 잃었고, 다시 보내기 전에 보는 답이 먼저 온다. 거기에는 이미 들어 있다.
    seen.length = 0;
    a.down = "reply";
    a.sync.addLine(key, rice, 1);
    await until(async () => sum(await stored(c)) === 3, "반영됨");
    await sleep(100);
    a.down = "none";
    await until(a.settled, "다시 보냄");
    assert.deepEqual([...new Set(seen)], [3]);
    assert.deepEqual(await stored(c), [[rice!.name, 3]]);
  });

  it("세 PC가 담고 되돌리고 다시 하는 사이 요청과 답을 아무렇게나 잃어도, 모두가 같은 모습이고 한 것의 합과 같다", async () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
    const all = await products(6, ["곡류", "라면", "음료", "간식"]);
    const customers = [await customer("박구름"), await customer("한바다")];
    const three = [await pc("김담당", () => 20 + rnd(120)), await pc("이담당", () => 20 + rnd(200)), await pc("최담당", () => 10 + rnd(60))];
    for (const c of customers) three[0]!.sync.addVisitor(c);
    await until(() => three.every((p) => customers.every((c) => p.of(c)?.id)), "모두에게 보임");
    for (const p of three) p.sync.select(p.of(customers[0]!)!.key);
    /** 그 PC가 이 고객의 이 물품에 한 것의 합(되돌린 것은 뺀다). */
    const net = new Map<string, number>();
    const undoable = three.map(() => customers.map(() => ({ past: [] as [string, number][], future: [] as [string, number][] })));
    const note = (k: string, d: number) => net.set(k, (net.get(k) ?? 0) + d);
    for (let i = 0; i < 160; i++) {
      const w = rnd(3);
      const p = three[w]!;
      const ci = rnd(2);
      const c = customers[ci]!;
      const { key } = p.of(c)!;
      const h = undoable[w]![ci]!;
      const what = rnd(10);
      if (what < 6) {
        const prod = all[rnd(6)]!;
        const n = 1 + rnd(3);
        p.sync.addLine(key, prod, n);
        note(`${c}:${prod.name}`, n);
        h.past.push([`${c}:${prod.name}`, n]);
        h.future.length = 0;
      } else if (what < 8 && h.past.length) {
        const [k, n] = h.past.pop()!;
        // 되돌리면 정말 한 만큼 빠진다. 남이 뺀 적이 없으니 줄은 늘 남아 있다.
        p.sync.undo(key);
        note(k, -n);
        h.future.push([k, n]);
      } else if (what < 9 && h.future.length) {
        const [k, n] = h.future.pop()!;
        p.sync.redo(key);
        note(k, n);
        h.past.push([k, n]);
      }
      if (rnd(12) === 0) p.down = (["request", "reply", "none"] as const)[rnd(3)]!;
      if (rnd(5) === 0) for (const x of three) x.down = "none";
      await sleep(rnd(30));
    }
    for (const x of three) x.down = "none";
    await until(() => three.every((p) => p.settled()), "모두 보냄", 20_000);
    const want = customers.map((c) => all.map((p) => [p.name, net.get(`${c}:${p.name}`) ?? 0]).filter((l) => Number(l[1]) > 0));
    const sorted = (x: (string | number)[][]) => [...x].sort((l, r) => String(l[0]).localeCompare(String(r[0])));
    await until(() => three.every((p) => customers.every((c, i) => JSON.stringify(sorted(p.cart(c))) === JSON.stringify(want[i]))), `모두가 같은 모습 ${JSON.stringify(want)} / ${JSON.stringify(three.map((p) => customers.map((c) => sorted(p.cart(c)))))}`);
    for (const [i, c] of customers.entries()) assert.deepEqual(sorted(await stored(c)), want[i]);
    // 분류 색의 자리도 모두 같고, 담겨 있는 분류만 하나씩 들어 있다.
    for (const [i, c] of customers.entries()) {
      const slots = three.map((p) => p.of(c)!.categories);
      for (const s of slots) assert.deepEqual(s, slots[0]);
      const held = new Set(want[i]!.map(([name]) => all.find((p) => p.name === name)!.category));
      assert.deepEqual(slots[0]!.filter(Boolean).sort(), [...held].sort());
    }
    assert.deepEqual(errors, []);
  });
});

describe("창구 함께 보기: 느린 연결에서 기록", () => {
  async function ready() {
    const [a, b] = [await pc("김담당"), await pc("이담당")];
    const c = await customer("박구름");
    const all = await products(4);
    a.sync.addVisitor(c);
    await until(() => a.settled() && b.of(c)?.id, "둘에게 보임");
    const [ka, kb] = [a.of(c)!.key, b.of(c)!.key];
    a.sync.select(ka);
    b.sync.select(kb);
    return { a, b, c, all, ka, kb };
  }
  const recorded = async () =>
    (await pool.query<{ name: string; quantity: number }>("SELECT i.name, i.quantity FROM provision_items i JOIN provisions p ON p.id = i.provision_id ORDER BY i.name")).rows.map((r) => [r.name, r.quantity]);

  it("방금 찍은 것까지 보낸 뒤 기록하고, 기록하는 동안 다음 고객을 고르고 담을 수 있다. 연달아 눌러도 한 번", async (t) => {
    const { a, all, ka } = await ready();
    const next = a.sync.addVisitor(await customer("한바다"));
    a.sync.addLine(ka, all[0], 1);
    a.sync.addLine(ka, all[1], 2);
    const at = performance.now();
    const first = a.record(ka);
    assert.equal((await a.record(ka)).type, "busy");
    // 이 고객에게는 더 담기지 않는다(부르는 쪽이 알 수 있게 false).
    assert.equal(a.sync.addLine(ka, all[2], 1), false);
    a.sync.select(next);
    assert.equal(a.sync.addLine(next, all[3], 1), true);
    assert.equal((await first).type, "recorded");
    t.diagnostic(`누르고 기록이 끝나기까지 ${(performance.now() - at).toFixed(0)}ms(못 보낸 것을 먼저 보냄)`);
    assert.deepEqual(await recorded(), [[all[0]!.name, 1], [all[1]!.name, 2]]);
    assert.equal(a.sync.snapshot().active, next);
    assert.deepEqual(a.visitors().map((v) => v.lines.map((l) => l.name)), [[all[3]!.name]]);
    await until(a.settled, "다음 고객 것도 감");
    await sleep(800);
    assert.equal(a.visitors().length, 1);
    assert.equal(a.sync.snapshot().over, null);
    assert.equal(await count("provisions"), 1);
  });

  it("보는 사이 남이 더 담았으면 기록하지 않고 묻고, 바뀐 것을 본 뒤 다시 누르면 그대로 기록한다", async () => {
    const { a, b, all, ka, kb } = await ready();
    a.sync.addLine(ka, all[0], 1);
    await until(() => a.settled() && b.visitors()[0]?.lines.length === 1, "둘에게 보임");
    // 이담당이 담은 것이 김담당에게 보이기 전에 기록을 누른다.
    b.sync.addLine(kb, all[1], 2);
    await until(b.settled, "이담당 것은 감");
    const r = await a.record(ka);
    if (r.type === "asked") {
      const { ask } = a.sync.job(ka);
      assert.equal(ask.kind, "changed");
      assert.deepEqual(ask.seen.lines.map((l: Line) => l.name), [all[0]!.name]);
      assert.equal(await count("provisions"), 0);
      assert.equal((await a.record(ka)).type, "recorded");
    } else assert.equal(r.type, "recorded");
    assert.deepEqual(await recorded(), [[all[0]!.name, 1], [all[1]!.name, 2]]);
    await until(() => b.sync.snapshot().over, "이담당에게 알림");
    const { over } = b.sync.snapshot();
    assert.deepEqual([over.reason, over.by.name, over.total, over.count, over.left], ["recorded", "김담당", 1.5, 3, []]);
  });

  it("두 PC가 동시에 기록을 눌러도 제공은 하나이고, 늦은 쪽에는 누가 했는지와 못 들어간 내 물품이 남는다", async () => {
    for (let round = 0; round < 3; round++) {
      const { a, b, c, all, ka, kb } = await ready();
      a.sync.addLine(ka, all[0], 1);
      await until(() => a.settled() && b.cart(c).length === 1, "둘에게 보임");
      const before = await count("provisions");
      const both = await Promise.all([a.record(ka), b.record(kb)]);
      assert.deepEqual(both.map((r) => r.type).sort(), ["handled", "recorded"]);
      assert.equal(await count("provisions"), before + 1);
      const [won, late] = both[0]!.type === "recorded" ? [a, b] : [b, a];
      assert.equal(won.sync.snapshot().over, null);
      assert.equal(late.sync.snapshot().over.by.name, won.me.name);
      assert.equal(late.visitors().length, 0);
    }
  });

  it("남이 기록하는 사이 내가 더 담은 것은 조용히 사라지지 않고 따로 알려 준다", async () => {
    const { a, b, c, all, ka, kb } = await ready();
    a.sync.addLine(ka, all[0], 1);
    await until(() => a.settled() && b.cart(c).length === 1, "둘에게 보임");
    const r = a.record(ka);
    await sleep(150);
    b.sync.addLine(kb, all[2], 1);
    b.sync.addLine(kb, all[2], 1);
    b.sync.removeLine(kb, `p${all[0]!.id}`);
    assert.equal((await r).type, "recorded");
    await until(() => b.sync.snapshot().over, "이담당에게 알림");
    const { over } = b.sync.snapshot();
    assert.deepEqual([over.by.name, over.left.map((l: Line) => [l.name, l.quantity]), over.kept], ["김담당", [[all[2]!.name, 2]], [all[0]!.name]]);
    assert.equal(b.sync.snapshot().unsent, 0);
    assert.deepEqual(await recorded(), [[all[0]!.name, 1]]);
  });

  it("기록은 됐는데 답을 잃었으면, 다시 누르지 않아도 같은 번호로 확인해 한 번만 기록된다", async () => {
    const { a, all, ka } = await ready();
    a.sync.addLine(ka, all[0], 1);
    await until(a.settled, "보냄");
    const done: any[] = [];
    a.sync.onUnclear = (key: number) => void a.record(key).then((r) => done.push(r));
    const r = a.record(ka);
    await sleep(60);
    a.down = "reply";
    assert.equal((await r).type, "unanswered");
    assert.equal(a.sync.job(ka).unanswered, true);
    assert.equal(await count("provisions"), 1);
    // 그사이 이 고객이 남이 끝낸 것처럼 보이지 않는다.
    a.down = "none";
    await until(() => done.length, "저절로 확인");
    assert.equal(done[0].type, "recorded");
    assert.equal(a.sync.snapshot().over, null);
    assert.equal(a.visitors().length, 0);
    assert.equal(await count("provisions"), 1);
  });

  it("기록 요청이 아예 닿지 않았으면, 다시 눌렀을 때 한 번 기록된다", async () => {
    const { a, all, ka } = await ready();
    a.sync.addLine(ka, all[0], 1);
    await until(a.settled, "보냄");
    a.down = "request";
    assert.equal((await a.record(ka)).type, "unanswered");
    assert.equal(await count("provisions"), 0);
    a.down = "none";
    assert.equal((await a.record(ka)).type, "recorded");
    assert.equal(await count("provisions"), 1);
  });

  it("남이 고친 비고는 덮지 않고 알리며, 보고 다시 누르면 내 비고로 기록한다", async () => {
    const { a, b, all, ka, kb } = await ready();
    a.sync.addLine(ka, all[0], 1);
    b.sync.setNote(kb, "이담당이 적음", "");
    await until(() => a.settled() && b.settled(), "보냄");
    a.sync.setNote(ka, "김담당이 적음", "");
    const first = await a.record(ka);
    assert.equal(first.type, "note");
    assert.equal(a.sync.snapshot().noteClash.get(ka).note, "이담당이 적음");
    a.sync.setNote(ka, "김담당이 적음", "이담당이 적음");
    assert.equal((await a.record(ka)).type, "recorded");
    assert.deepEqual((await pool.query("SELECT note FROM provisions")).rows, [{ note: "김담당이 적음" }]);
  });

  it("점수가 바뀐 상품이 있으면 옛 합계로 기록하지 않는다", async () => {
    const { a, all, ka } = await ready();
    a.sync.addLine(ka, all[0], 2);
    await until(a.settled, "보냄");
    await pool.query("UPDATE products SET price = 4 WHERE id = $1", [all[0]!.id]);
    const r = await a.record(ka);
    assert.equal(r.type, "asked");
    assert.equal(await count("provisions"), 0);
    assert.equal(a.visitors()[0]!.lines.length, 1);
    assert.equal((await a.record(ka)).type, "recorded");
    assert.deepEqual((await pool.query("SELECT total FROM provisions")).rows.map((p) => Number(p.total)), [8]);
  });
});

describe("창구 함께 보기: 못 보낸 채 자정을 넘기면", () => {
  /** 23:59에 보던 PC와 다음 날 00:00을 넘긴 서버. */
  async function late() {
    serverTime("2026-12-16T14:59:00Z"); // 23:59 KST
    const a = await pc("김담당", () => 20);
    const all = await products(2);
    const c = await customer("박구름");
    await until(a.settled, "처음 봄");
    return { a, all, c, midnight: () => serverTime("2026-12-16T15:01:00Z") };
  }
  const emptied = (a: Pc) => until(() => a.settled() && a.visitors().length === 0, "어제 것이 비워짐");

  for (const [how, down] of [["닿지 않은", "request"], ["반영됐는데 답만 잃은", "reply"]] as const) {
    it(`${how} 넣기는 다음 날 대기에 생기지 않고, 담은 것까지 비워졌다고 알린다`, async () => {
      const { a, all, c, midnight } = await late();
      a.down = down;
      const key = a.sync.addVisitor(c);
      a.sync.addLine(key, all[0], 2);
      await until(() => a.sync.snapshot().link === "off", "끊김");
      if (down === "reply") assert.equal(await count("counter_visitors"), 1);
      midnight();
      // 다른 자리에서 새 날을 시작해 어제 변경 번호까지 지워진 뒤에.
      const b = await pc("이담당", () => 20);
      const other = await customer("한바다");
      b.sync.addVisitor(other);
      await until(b.settled, "새 날의 첫 변경");
      a.down = "none";
      await until(() => a.settled() && a.of(other), "다시 이어짐");
      assert.deepEqual(a.visitors().map((v) => v.customerId), [other]);
      assert.equal(await count("counter_visitors"), 1);
      assert.equal(await count("counter_lines"), 0);
      assert.deepEqual(a.notices, [{ type: "day" }]);
      // 다시 넣으면 오늘 대기에 들어간다.
      a.sync.addLine(a.sync.addVisitor(c), all[1], 1);
      await until(a.settled, "다시 넣음");
      assert.deepEqual(await stored(c), [[all[1]!.name, 1]]);
      assert.deepEqual(errors, []);
    });
  }

  it("끊긴 뒤에 넣어 한 번도 보내지 않은 고객도 비우고, 고른 고객이었으면 가운데에 알릴 것을 남긴다", async () => {
    const { a, all, c, midnight } = await late();
    a.down = "request";
    await until(() => a.sync.snapshot().link === "off", "끊김");
    const key = a.sync.addVisitor(c);
    a.sync.select(key);
    a.sync.onScreen = true;
    a.sync.addLine(key, all[0], 2);
    const hidden = a.sync.addVisitor(await customer("한바다"));
    a.sync.removeVisitor(hidden);
    midnight();
    a.down = "none";
    await emptied(a);
    const { over, active } = a.sync.snapshot();
    assert.equal(active, null);
    assert.deepEqual([over.reason, over.visitor.customerId, over.visitor.lines.map((l: Line) => l.quantity)], ["day", c, [2]]);
    assert.deepEqual(a.notices, []);
    assert.equal(await count("counter_visitors"), 0);
  });

  it("창구를 처음 보기 전에 넣은 고객: PC의 날짜가 틀려도 들어가고, 그사이 날이 바뀌었으면 비운다", async () => {
    serverTime("2026-12-16T14:59:00Z");
    const [c, d] = [await customer("박구름"), await customer("한바다")];
    let today = "2020-01-01";
    const a = await pc("김담당", () => 20, () => today);
    a.sync.addVisitor(c);
    await until(() => a.settled() && a.of(c), "넣음");
    assert.deepEqual(a.notices, []);

    const b = await pc("이담당", () => 20, () => today);
    b.down = "request";
    b.sync.addVisitor(d);
    today = "2020-01-02";
    b.down = "none";
    serverTime("2026-12-16T15:01:00Z");
    await until(() => b.settled() && b.visitors().length === 0, "비움");
    assert.deepEqual(b.notices, [{ type: "day" }]);
    assert.equal(await count("counter_visitors WHERE day = '2026-12-17'"), 0);
  });

  it("기록을 눌러 둔 채였으면 기록되지 않았다고 알린다", async () => {
    const { a, all, c, midnight } = await late();
    const key = a.sync.addVisitor(c, { info: { customer: { name: "박구름" } } });
    a.down = "request";
    a.sync.addLine(key, all[0], 1);
    const r = a.record(key);
    midnight();
    a.down = "none";
    assert.equal((await r).type, "handled");
    assert.deepEqual(a.notices.map((n) => [n.type, n.name, n.reason, n.tried]), [["handled", "박구름", "day", true]]);
    assert.equal(await count("provisions"), 0);
    assert.equal(a.visitors().length, 0);
  });

  it("서버에 있던 어제 고객을 기록하려다 날이 바뀐 것도, 대기에 없는 고객이 아니라 날이 바뀌었다고 알린다", async () => {
    const { a, all, c, midnight } = await late();
    const key = a.sync.addVisitor(c);
    a.sync.addLine(key, all[0], 1);
    await until(a.settled, "보냄");
    a.lag = () => 60;
    a.down = "request";
    assert.equal((await a.record(key)).type, "unanswered");
    midnight();
    a.down = "none";
    await until(() => a.visitors().length === 0, "확인함");
    assert.deepEqual(a.notices.map((n) => [n.type, n.reason]), [["handled", "day"]]);
    assert.equal(await count("provisions"), 0);
  });
});

describe("창구 함께 보기: 못 보낸 것이 있을 때 빼기", () => {
  it("뺀다고 한 뒤 남이 담은 것이 있으면 빼지 않고 다시 확인하게 한다", async () => {
    const [a, b] = [await pc("김담당", () => 20), await pc("이담당", () => 20)];
    const c = await customer("박구름");
    const all = await products(2);
    a.sync.addVisitor(c);
    await until(() => a.settled() && b.of(c)?.id, "둘에게 보임");
    const [ka, kb] = [a.of(c)!.key, b.of(c)!.key];
    // 김담당이 담은 것이 아직 가는 사이 빼기를 확인하고, 이담당 것이 먼저 닿는다.
    a.lag = () => [400, 20];
    a.sync.addLine(ka, all[0], 1);
    a.sync.removeVisitor(ka);
    assert.equal(a.visitors().length, 0);
    b.sync.addLine(kb, all[1], 3);
    await until(b.settled, "이담당 것은 감");
    await until(a.settled, "보냄");
    await sleep(100);
    assert.deepEqual(a.notices, [{ type: "not-removed", name: "박구름" }]);
    assert.deepEqual(await stored(c), [[all[1]!.name, 3], [all[0]!.name, 1]]);
    assert.deepEqual(a.cart(c), await stored(c));
    // 보고 다시 빼면 빠진다.
    a.lag = () => 20;
    a.sync.removeVisitor(ka);
    await until(() => a.settled() && b.visitors().length === 0, "빠짐");
    assert.equal(a.notices.length, 1);
  });

  it("막 넣은 고객을 다른 자리에서 먼저 넣고 담아 두었으면 빼지 않는다", async () => {
    const [a, b] = [await pc("김담당", () => 20), await pc("이담당", () => 20)];
    const c = await customer("박구름");
    const [one] = await products(1);
    await until(() => a.settled() && b.settled(), "처음 봄");
    a.lag = () => [400, 20];
    a.sync.removeVisitor(a.sync.addVisitor(c));
    b.sync.addLine(b.sync.addVisitor(c), one, 2);
    await until(b.settled, "이담당 것은 감");
    await until(a.settled, "보냄");
    await sleep(100);
    assert.deepEqual(a.notices.map((n) => n.type), ["not-removed"]);
    assert.deepEqual(await stored(c), [[one!.name, 2]]);
  });

  it("그사이 더해진 것이 내 것뿐이면 묻지 않고 뺀다", async () => {
    const a = await pc("김담당", () => 60);
    const c = await customer("박구름");
    const all = await products(2);
    const key = a.sync.addVisitor(c);
    a.sync.addLine(key, all[0], 2);
    a.sync.addLine(key, all[1], 1);
    a.sync.removeLine(key, `p${all[1]!.id}`);
    a.sync.undo(key);
    a.sync.setNote(key, "봉투 둘", "");
    a.sync.setLifelove(key, true);
    a.sync.removeVisitor(key);
    await until(a.settled, "보냄");
    assert.deepEqual(a.notices, []);
    assert.equal(a.visitors().length, 0);
    assert.deepEqual((await pool.query("SELECT state FROM counter_visitors")).rows, [{ state: "removed" }]);
  });
});
