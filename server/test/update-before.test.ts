import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { AccessHub } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import { SCREEN_FRESH_MS } from "../src/open-screens.js";
import type { Pool } from "../src/db.js";
import type { UpdateStatus } from "../src/ops/update.js";
import { UpdateChecker, type UpdateControl } from "../src/update-check.js";
import { PUBLIC_ORIGIN } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 업데이트하기 전에 보는 것(쓰는 PC, 적다 만 것, 기다리는 고객)과 끝난 뒤 새로 고치라는 표시. 이름과 자료는 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let hub: AccessHub;
let app: ReturnType<typeof createApp>;
let outside: ReturnType<typeof createApp>;
let clock: number;
let status: UpdateStatus | null;
let launched: [string, boolean][];
let boss: { cookie: string; id: number };

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

const now = () => new Date(clock);
const MINE = "aaaaaaaa-screen";
const control: UpdateControl = {
  current: "1.0.1",
  mode: "screen",
  latest: async () => "1.0.2",
  readStatus: () => status,
  busy: () => false,
  launch: async (to, reload) => {
    launched.push([to, reload]);
    status = { state: "queued", from: "1.0.1", to, startedAt: now().toISOString(), ...(reload && { reload }) };
  },
};

/** 앱을 켠다. 다시 부르면 다시 시작한 것과 같다(메모리에 있던 것이 사라진다). */
function start() {
  hub = new AccessHub(pool, { publicOrigin: PUBLIC_ORIGIN, now });
  const shared = { pool, hub, now, updates: new UpdateChecker(pool, control, now), changes: { current: "1.0.1", notes: [] } };
  app = createApp({ ...shared, origin: "local" });
  outside = createApp({ ...shared, origin: "public" });
}

async function user(login: string, name: string, role: "staff" | "manager") {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ($1, $2, $3, 'active', now()) RETURNING id", [login, name, role]);
  return rows[0]!.id;
}
/** 다른 PC에서 그 직원이 들어와 있다. */
async function pcWith(name: string, userId: number, lastActive = now()) {
  const { rows } = await pool.query<{ id: number }>("INSERT INTO devices(kind, name, status, public_key, key_id) VALUES ('shared', $1, 'active', 'x', $1) RETURNING id", [name]);
  await pool.query("INSERT INTO pin_sessions(token_hash, user_id, device_id, last_active_at) VALUES ($1, $2, $3, $4)", [`hash-${name}`, userId, rows[0]!.id, lastActive]);
  return rows[0]!.id;
}
const get = (path: string, screen?: string) => {
  const r = request(app).get(path).set("Cookie", boss.cookie);
  return screen ? r.set("X-Pos-Screen", screen) : r;
};
const look = async () => (await get(`/api/admin/update/before?screen=${MINE}`)).body as { pcs: unknown[]; waiting: number };

beforeEach(async () => {
  await pool.query("TRUNCATE notifications, audit_logs, pin_sessions, devices, customers, users RESTART IDENTITY CASCADE");
  clock = Date.UTC(2026, 11, 31, 1, 0, 0);
  status = null;
  launched = [];
  start();
  const id = await user("boss@example.com", "박책임", "manager");
  boss = { id, cookie: await signIn(pool, "boss@example.com") };
});

describe("업데이트하기 전에 볼 것", () => {
  it("쓰고 있는 PC와 직원, 적다 만 것이 있는지를 보이고 묻고 있는 화면은 뺀다", async () => {
    const lee = await user("lee@example.com", "이담당", "staff");
    const kim = await user("kim@example.com", "김담당", "staff");
    const a = await pcWith("가 PC", lee);
    const b = await pcWith("나 PC", kim);
    await get("/api/me", `${MINE};0`);
    hub.screens.note(a, "bbbbbbbb-screen;1", lee, now());
    hub.screens.note(b, "cccccccc-screen;0", kim, now());
    assert.deepEqual(await look(), {
      pcs: [
        { pc: "가 PC", staff: "이담당", unsaved: true },
        { pc: "나 PC", staff: "김담당", unsaved: false },
      ],
      waiting: 0,
    });
  });

  it("소식이 없으면 「없음」이 아니라 모름이다: 다시 켠 바로 뒤, 오래 묻지 않은 화면, 옛 화면", async () => {
    const lee = await user("lee@example.com", "이담당", "staff");
    const a = await pcWith("가 PC", lee);
    hub.screens.note(a, undefined, lee, now());
    assert.deepEqual((await look()).pcs, [{ pc: "가 PC", staff: "이담당", unsaved: null }]);
    hub.screens.note(a, "bbbbbbbb-screen;0", lee, now());
    assert.deepEqual((await look()).pcs, [{ pc: "가 PC", staff: "이담당", unsaved: false }]);
    clock += SCREEN_FRESH_MS + 1;
    assert.deepEqual((await look()).pcs, [{ pc: "가 PC", staff: "이담당", unsaved: null }]);
    hub.screens.note(a, "bbbbbbbb-screen;1", lee, now());
    start();
    assert.deepEqual((await look()).pcs, [{ pc: "가 PC", staff: "이담당", unsaved: null }]);
  });

  it("잠겨서 치워 둔 화면의 것도 세고, 치워 둔 것이 없는 잠긴 PC와 손대지 않아 끝난 세션은 빼며, 저장하면 사라진다", async () => {
    const lee = await user("lee@example.com", "이담당", "staff");
    const a = await pcWith("가 PC", lee);
    await pcWith("나 PC", lee, new Date(clock - 60 * 60_000));
    await pool.query("UPDATE pin_sessions SET ended_at = now(), end_reason = 'lock' WHERE device_id = $1", [a]);
    hub.screens.note(a, "bbbbbbbb-screen;1", null, now());
    assert.deepEqual((await look()).pcs, [{ pc: "가 PC", staff: null, unsaved: true }]);
    hub.screens.note(a, "bbbbbbbb-screen;0", null, now());
    assert.deepEqual((await look()).pcs, []);
  });

  it("탭이 여럿이면 하나라도 적다 만 것이 있으면 있음이고, 묻는 사람의 다른 탭도 그때만 보인다", async () => {
    await get("/api/me", `${MINE};0`);
    await get("/api/me", "dddddddd-screen;0");
    assert.deepEqual((await look()).pcs, []);
    await get("/api/me", "dddddddd-screen;1");
    assert.deepEqual((await look()).pcs, [{ pc: "메인 PC", staff: "박책임", unsaved: true }]);
  });

  it("창구에서 기다리는 고객만 오늘 것으로 센다", async () => {
    const { rows } = await pool.query<{ id: number }>("INSERT INTO customers(name, status) SELECT '예시고객' || n, '지원' FROM generate_series(1, 4) n RETURNING id");
    const put = (i: number, day: string, ended = false) =>
      pool.query(
        "INSERT INTO counter_visitors(day, customer_id, added_by, added_at, state, ended_by, ended_at) VALUES ($1, $2, $3, now(), $4, $5, $6)",
        [day, rows[i]!.id, boss.id, ended ? "recorded" : "waiting", ended ? boss.id : null, ended ? now() : null],
      );
    await put(0, "2026-12-31");
    await put(1, "2026-12-31");
    await put(2, "2026-12-31", true);
    await put(3, "2026-12-30");
    assert.equal((await look()).waiting, 2);
  });

  it("책임자만 보고, 화면이 보낸 이상한 값은 받지 않는다", async () => {
    await user("lee@example.com", "이담당", "staff");
    const cookie = await signIn(pool, "lee@example.com");
    assert.equal((await request(app).get("/api/admin/update/before").set("Cookie", cookie)).status, 403);
    for (const bad of ["", "짧음;1", "aaaaaaaa;2", `${"a".repeat(41)};1`, "aaaaaaaa;1;고객 이름"]) hub.screens.note(99, bad, 1, now());
    assert.deepEqual(hub.screens.of(99, now()), []);
    for (let i = 0; i < 50; i++) hub.screens.note(99, `screen-${i}-aaaa;1`, 1, now());
    assert.equal(hub.screens.of(99, now()).length, 20);
  });
});

describe("끝나면 모든 PC 자동 새로고침", () => {
  const done = (over: Partial<UpdateStatus> = {}): UpdateStatus => ({ state: "done", from: "1.0.0", to: "1.0.1", startedAt: "2026-12-31T00:00:00.000Z", ok: true, ...over });
  const updated = async () => (await get("/api/me")).body.updated as unknown;
  const post = (body: object) => request(app).post("/api/admin/update").set("Cookie", boss.cookie).send(body);

  it("고른 것을 그 업데이트에만 넘기고, 고르지 않으면 꺼짐이다", async () => {
    assert.equal((await post({ reload: true })).status, 202);
    status = null;
    assert.equal((await post({})).status, 202);
    assert.deepEqual(launched, [["1.0.2", true], ["1.0.2", false]]);
    status = null;
    assert.equal((await post({ reload: "yes" })).status, 400);
  });

  it("잘 끝나 지금 버전이 됐을 때만 화면에 알린다", async () => {
    assert.equal(await updated(), undefined);
    status = done({ reload: true });
    assert.deepEqual(await updated(), { to: "1.0.1", reload: true });
    // 직원을 고르기 전의 화면도 안다.
    assert.deepEqual((await request(app).get("/api/me")).body.updated, { to: "1.0.1", reload: true });
    status = done();
    assert.deepEqual(await updated(), { to: "1.0.1", reload: false });
  });

  it("도는 중이거나, 되돌려졌거나, 새 버전이 없었거나, 그 뒤 다른 버전이 깔렸으면 알리지 않는다", async () => {
    for (const s of [done({ state: "running", reload: true }), done({ ok: false, reload: true }), done({ from: "1.0.1", reload: true }), done({ to: "1.0.0", from: "0.1.1", reload: true })]) {
      status = s;
      assert.equal(await updated(), undefined, JSON.stringify(s));
    }
  });

  it("내 상태를 물을 수 없는 등록·중지 화면에는 등록 문제와 함께, 켰을 때만 알린다", async () => {
    const ask = async () => (await request(outside).post("/api/device/challenge").set("Host", new URL(PUBLIC_ORIGIN).host).send({})).body;
    assert.equal((await ask()).web, undefined);
    status = done();
    assert.equal((await ask()).web, undefined);
    status = done({ reload: true });
    assert.deepEqual((await ask()).web, []);
  });
});
