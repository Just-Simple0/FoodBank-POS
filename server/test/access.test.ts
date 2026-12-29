import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import http from "node:http";
import { PassThrough } from "node:stream";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { AccessHub, CODE_MAX_FAILS } from "../src/access-hub.js";
import { createApp } from "../src/app.js";
import { cookieNames } from "../src/cookies.js";
import type { Pool } from "../src/db.js";
import { hashPin, tokenHash } from "../src/pin.js";
import { Browser, CHROME, PUBLIC_ORIGIN, PublicBrowser } from "./helpers/browser.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// PC 등록과 바깥 포트. 바깥 포트는 인터넷에서 누구나 두드린다고 보고 시험한다. 이름과 주소는 모두 가짜다.
let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let hub: AccessHub;
let local: ReturnType<typeof createApp>;
let outside: ReturnType<typeof createApp>;
let clock: number;
let boss: Browser;
let ids: Record<"boss" | "lee" | "kim", number>;
let dump: (() => { stdout: PassThrough; done: Promise<void>; kill: () => void }) | undefined;

const MIN = 60_000;
const DEVICE = cookieNames.device;
let hash: string;
const PIN = "482913";

before(async () => {
  db = await createTestDb();
  pool = db.pool;
  hash = await hashPin(PIN);
});
after(async () => {
  await db.drop();
});

/** 앱을 켠다. 다시 부르면 다시 시작한 것과 같다(메모리의 비밀값이 바뀐다). */
function start() {
  const now = () => new Date(clock);
  hub = new AccessHub(pool, { publicOrigin: PUBLIC_ORIGIN, now });
  const shared = { pool, hub, now, logError: () => undefined, dump: () => dump!() };
  local = createApp({ ...shared, origin: "local" });
  outside = createApp({ ...shared, origin: "public" });
}

beforeEach(async () => {
  await quiet();
  await pool.query("TRUNCATE notifications, audit_logs, pin_sessions, device_invites, devices, users RESTART IDENTITY CASCADE");
  clock = Date.UTC(2026, 11, 29, 1, 0, 0);
  dump = undefined;
  start();
  const add = async (login: string, name: string, role: string) =>
    (
      await pool.query<{ id: number }>("INSERT INTO users(tailscale_login, display_name, role, status, pin_hash) VALUES ($1, $2, $3, 'active', $4) RETURNING id", [login, name, role, hash])
    ).rows[0]!.id;
  ids = { boss: await add("main-pc:1", "박책임", "manager"), lee: await add("main-pc:2", "이책임", "manager"), kim: await add("main-pc:3", "김담당", "staff") };
  boss = new Browser(local);
  boss.cookies.set(...((await signIn(pool, "main-pc:1")).split("=") as [string, string]));
});

type Made = { invite: { id: number; numberUsable: boolean }; url: string; code: string; token: string };
/** 이름은 겹칠 수 없어, 적지 않으면 두 번째부터 다른 이름으로 만든다. */
async function invite(body?: object, by: Browser = boss): Promise<Made> {
  const n = await count("SELECT count(*) AS n FROM device_invites");
  body ??= { kind: "shared", name: n ? `창구 2번 PC (${n + 1})` : "창구 2번 PC" };
  const r = await by.post("/api/admin/device-invites", body);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return { ...r.body, token: r.body.url.split("#")[1] };
}
/** 등록까지 마친 PC. */
async function registered(body?: object) {
  const made = await invite(body);
  const pc = await PublicBrowser.open(outside);
  const r = await pc.register({ token: made.token });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return Object.assign(pc, { deviceId: r.body.device.id as number });
}
const managersPc = (managerIds = [ids.lee], name = "이책임 노트북") => registered({ kind: "managers", name, managerIds });
async function pinIn(b: Browser, userId: number) {
  const r = await b.post("/api/pin/login", { userId, pin: PIN });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
const refused = (r: request.Response) => [r.status, r.body.error];
const count = async (sql: string) => (await pool.query<{ n: number }>(sql)).rows[0]!.n;
const until = async (what: string, ok: () => Promise<boolean>) => {
  for (let n = 0; n < 1000; n++) {
    if (await ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`10초가 지나도 되지 않음: ${what}`);
};
/** 지금 계산 중인 PIN 해시. */
const hashing = new Set<number>();
createHook({
  init: (id, type) => void (type === "SCRYPTREQUEST" && hashing.add(id)),
  after: (id) => void hashing.delete(id),
}).enable();
/**
 * 연결이 끊긴 요청이 서버에서 마저 하던 일이 끝날 때까지.
 * PIN 해시를 계산하는 동안과 두 질의 사이에는 DB가 쉬는 것으로 보이므로, 해시도 보고 잇따라 세 번 쉴 때만 끝난 것으로 본다.
 */
const quiet = () => {
  let still = 0;
  return until("서버가 하던 일이 끝남", async () => {
    const busy = await count("SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND state <> 'idle' AND pid <> pg_backend_pid()");
    still = busy || hashing.size ? 0 : still + 1;
    return still === 3;
  });
};
/**
 * 다른 곳에서 sql을 저장하기 직전에 act가 바로 그것 때문에 멈춰 있고, 저장된 뒤에 이어지게 한다. meanwhile은 멈춰 있는 동안 하는 일.
 * 멈춘 것이 다른 잠금이 아니라 이 연결 때문인지까지 본다.
 */
async function overtaken<T>(sql: string, act: () => PromiseLike<T>, meanwhile = () => {}): Promise<T> {
  const c = await pool.connect();
  let done: Promise<T> | undefined;
  try {
    const { pid } = (await c.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!;
    await c.query("BEGIN");
    await c.query(sql);
    done = Promise.resolve(act());
    done.catch(() => undefined);
    await until("요청이 이 트랜잭션을 기다림", async () => (await count(`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND ${pid} = ANY(pg_blocking_pids(pid))`)) > 0);
    meanwhile();
    await c.query("COMMIT");
    return await done;
  } finally {
    // 도중에 실패해도 잠금을 남기지 않고, 보낸 요청이 끝난 뒤에 나간다.
    await c.query("ROLLBACK");
    await done?.then(() => undefined, () => undefined);
    c.release();
  }
}

describe("등록 안 된 요청(바깥 포트)", () => {
  it("화면 파일과 등록에 필요한 길 말고는, 있는 주소든 없는 주소든 어떤 요청이든 같은 답", async () => {
    const stranger = await PublicBrowser.open(outside);
    const answers = new Set<string>();
    const note = (r: request.Response) => {
      answers.add(JSON.stringify([r.status, r.body, r.headers["set-cookie"], r.headers["content-type"], r.headers["cache-control"]]));
    };
    for (const p of ["/api", "/api/me", "/api/health", "/api/pin/staff", "/api/admin/users", "/api/admin/devices", "/api/customers", "/api/nope", "/API/Me", "/api/%zz", "/api/register", "/api/device/session"]) {
      note(await stranger.get(p));
    }
    for (const p of ["/api/pin/login", "/api/pin/lock", "/api/customers/import/preview", "/api/nope", "/api/admin/backup/export"]) note(await stranger.post(p));
    // 폼 전송, 깨진 JSON, 큰 본문도 다른 답을 주지 않는다.
    const raw = (p: string) => request(outside).post(p).set("Host", "main-pc.example.ts.net");
    note(await raw("/api/me").type("form").send("a=1"));
    note(await raw("/api/me").type("json").send("{"));
    note(await raw("/api/customers").type("json").send(JSON.stringify({ x: "x".repeat(3_000_000) })));
    assert.equal(answers.size, 1, [...answers].join("\n"));
    assert.deepEqual(JSON.parse([...answers][0]!)[1], { error: "DEVICE_SESSION", message: "등록된 PC에서만 쓸 수 있어요." });
  });

  it("쿠키가 없거나 지어낸 쿠키면 DB를 보지 않는다. 모르는 키·링크·번호도 마구 보내도 DB에 묻지 않는다", async () => {
    const stranger = await PublicBrowser.open(outside);
    await stranger.renew();
    await stranger.register({ token: "x".repeat(43) });
    let queries = 0;
    const real = pool.query.bind(pool);
    pool.query = ((...a: Parameters<typeof real>) => (queries++, real(...a))) as typeof pool.query;
    const connect = pool.connect.bind(pool);
    pool.connect = ((...a: []) => (queries++, connect(...a))) as typeof pool.connect;
    try {
      stranger.cookies.set(DEVICE, `1.0.${clock + MIN}.${"A".repeat(43)}`);
      for (let i = 0; i < 10; i++) {
        assert.deepEqual(refused(await stranger.get("/api/me")), [401, "DEVICE_SESSION"]);
        assert.deepEqual(refused(await stranger.renew()), [401, "NOT_REGISTERED"]);
        assert.deepEqual(refused(await stranger.register({ token: String(i).padStart(43, "x") })), [400, "INVITE_INVALID"]);
        assert.deepEqual(refused(await stranger.register({ code: "00000000" })), [400, "INVITE_INVALID"]);
      }
      assert.equal(queries, 0);
    } finally {
      pool.query = real;
      pool.connect = connect;
    }
  });

  it("등록 길의 본문은 4KB까지, JSON만", async () => {
    const post = (p: string) => request(outside).post(p).set("Host", "main-pc.example.ts.net");
    for (const p of ["/api/device/challenge", "/api/device/session", "/api/register"]) {
      assert.deepEqual(refused(await post(p).send({ x: "x".repeat(5000) })), [413, "BODY_TOO_LARGE"], p);
      assert.deepEqual(refused(await post(p).type("form").send("a=1")), [415, "JSON_ONLY"], p);
    }
    assert.deepEqual(refused(await post("/api/register").send({})), [400, "BAD_REQUEST"]);
    assert.deepEqual(refused(await post("/api/device/session").send({ keyId: 1 })), [400, "BAD_REQUEST"]);
  });

  it("정한 앱 주소(Host)가 아니면 421, 다른 사이트에서 보냈으면 403", async () => {
    for (const host of ["localhost:3001", "127.0.0.1:3001", "attacker.example", "other.example.ts.net"]) {
      assert.deepEqual(refused(await request(outside).post("/api/device/challenge").set("Host", host).send({})), [421, "BAD_HOST"], host);
      assert.equal((await request(outside).get("/").set("Host", host)).status, 421, host);
    }
    const pc = await registered();
    const send = () => request(outside).get("/api/me").set("Host", "main-pc.example.ts.net").set("Cookie", `${DEVICE}=${pc.cookies.get(DEVICE)}`);
    assert.equal((await send().set("Sec-Fetch-Site", "same-origin").set("Origin", PUBLIC_ORIGIN)).status, 200);
    for (const [k, v] of [
      ["Sec-Fetch-Site", "cross-site"],
      ["Sec-Fetch-Site", "same-site"],
      ["Origin", "https://other.example.ts.net"],
      ["Origin", "http://main-pc.example.ts.net"],
    ] as const) {
      assert.deepEqual(refused(await send().set(k, v)), [403, "CROSS_SITE"], v);
    }
    const made = await invite();
    assert.deepEqual(refused(await request(outside).post("/api/register").set("Host", "main-pc.example.ts.net").set("Origin", "https://attacker.example").send({ token: made.token })), [403, "CROSS_SITE"]);
  });

  it("앱 주소가 없으면 바깥 포트는 아무것도 받지 않고, 등록 링크를 만들 수도 없다", async () => {
    const none = new AccessHub(pool);
    assert.throws(() => createApp({ pool, origin: "public" }), /hub/);
    const closed = createApp({ pool, origin: "public", hub: none });
    for (const host of ["localhost", "127.0.0.1:3001", "main-pc.example.ts.net", "null", ""]) {
      for (const url of ["/", "/api/me", "/api/health"]) assert.deepEqual(refused(await request(closed).get(url).set("Host", host)), [421, "BAD_HOST"], `${host} ${url}`);
    }
    boss.app = createApp({ pool, origin: "local", hub: none });
    assert.deepEqual(refused(await boss.post("/api/admin/device-invites", { kind: "shared", name: "x" })), [409, "NO_PUBLIC_URL"]);
  });
});

describe("다른 PC가 여는 주소", () => {
  it("책임자만 본다. 앱이 넘긴 상태를 그대로 주고, 없으면 정해 둔 주소로 답한다", async () => {
    assert.deepEqual((await boss.get("/api/admin/public-address")).body, { state: "on", url: PUBLIC_ORIGIN, changedAt: null });
    const v = { state: "conflict" as const, url: PUBLIC_ORIGIN, changedAt: "2026-12-29T00:00:00.000Z", previousUrl: "https://old-pc.example.ts.net", message: "예시" };
    boss.app = createApp({ pool, origin: "local", hub, now: () => new Date(clock), publicAddress: () => v });
    assert.deepEqual((await boss.get("/api/admin/public-address")).body, v);
    const staff = new Browser(local);
    staff.cookies.set(...((await signIn(pool, "main-pc:3")).split("=") as [string, string]));
    assert.deepEqual(refused(await staff.get("/api/admin/public-address")), [403, "MANAGER_ONLY"]);
    assert.deepEqual(refused(await request(outside).get("/api/admin/public-address").set("Host", "main-pc.example.ts.net")), [401, "DEVICE_SESSION"]);
  });
});

describe("등록 링크와 번호", () => {
  it("링크를 열면 바로 등록되고, 직원 고르기부터 쓴다", async () => {
    const made = await invite();
    assert.match(made.url, /^https:\/\/main-pc\.example\.ts\.net\/register#[\w-]{43}$/);
    assert.match(made.code, /^\d{8}$/);
    const pc = await PublicBrowser.open(outside);
    const r = await pc.register({ token: made.token });
    assert.equal(r.status, 201);
    assert.deepEqual(r.body.device, { id: r.body.device.id, kind: "shared", name: "창구 2번 PC" });
    assert.match((r.headers["set-cookie"] as unknown as string[])[0]!, /^__Host-pos_device=[^;]+; Path=\/; Max-Age=3600; Secure; HttpOnly; SameSite=Strict$/);
    assert.equal((await pc.get("/api/me")).body.state, "pin_required");
    assert.equal((await pc.get("/api/pin/staff")).body.staff.length, 3);
    await pinIn(pc, ids.kim);
    assert.equal((await pc.get("/api/me")).body.user.displayName, "김담당");
    assert.equal((await pc.get("/api/customers")).status, 200);
    // 만든 화면이 등록됐는지 볼 수 있다
    const after = (await boss.get(`/api/admin/device-invites/${made.invite.id}`)).body.invite;
    assert.deepEqual([after.state, after.deviceId], ["used", r.body.device.id]);
  });

  it("번호로도 된다(띄어 쓰거나 하이픈을 넣어도)", async () => {
    const made = await invite();
    const pc = await PublicBrowser.open(outside);
    assert.equal((await pc.register({ code: `${made.code.slice(0, 4)} - ${made.code.slice(4)}` })).status, 201);
    // 링크와 번호는 하나다. 번호를 썼으면 링크도 못 쓴다.
    assert.deepEqual(refused(await (await PublicBrowser.open(outside)).register({ token: made.token })), [400, "INVITE_INVALID"]);
  });

  it("같은 링크를 동시에 여러 곳에서 열어도 한 대만 등록된다(번호와 섞어도)", async () => {
    const made = await invite();
    const pcs = await Promise.all(Array.from({ length: 8 }, () => PublicBrowser.open(outside)));
    const rs = await Promise.all(pcs.map((pc, i) => pc.register(i % 2 ? { token: made.token } : { code: made.code })));
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, ...Array(7).fill(400)]);
    assert.ok(rs.every((r) => r.status === 201 || r.body.error === "INVITE_INVALID"));
    assert.equal(await count("SELECT count(*) AS n FROM devices WHERE kind = 'shared'"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'device_registered'"), 1);
  });

  it("같은 브라우저가 같은 링크를 동시에 두 번 보내도 한 대만", async () => {
    const made = await invite();
    const pc = await PublicBrowser.open(outside);
    const rs = await Promise.all([pc.register({ token: made.token }), pc.register({ token: made.token })]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 400]);
    assert.equal((await pc.get("/api/me")).status, 200);
  });

  it("10분이 지나는 순간부터 못 쓴다. 그 1ms 전까지는 된다", async () => {
    const [late, just] = [await invite(), await invite()];
    clock += 10 * MIN - 1;
    assert.equal((await (await PublicBrowser.open(outside)).register({ token: just.token })).status, 201);
    clock += 1;
    // 때가 지난 링크는 등록하는 DB 일까지 가지 않고 앞에서 돌려보낸다.
    assert.equal(await hub.links.has(tokenHash(late.token)), false);
    const pc = await PublicBrowser.open(outside);
    assert.deepEqual(refused(await pc.register({ token: late.token })), [400, "INVITE_INVALID"]);
    assert.deepEqual(refused(await pc.register({ code: late.code })), [400, "INVITE_INVALID"]);
    assert.deepEqual((await boss.get("/api/admin/device-invites")).body.invites, []);
    assert.equal((await boss.get(`/api/admin/device-invites/${late.invite.id}`)).body.invite.state, "expired");
    assert.deepEqual(refused(await boss.post(`/api/admin/device-invites/${late.invite.id}/cancel`)), [409, "INVITE_CLOSED"]);
  });

  it("취소하면 링크도 번호도 못 쓰고, 이미 쓴 링크는 취소할 수 없다", async () => {
    const made = await invite();
    assert.equal((await boss.get("/api/admin/device-invites")).body.invites.length, 1);
    // PC 목록에도 함께 온다
    assert.deepEqual((await boss.get("/api/admin/devices")).body.invites, [made.invite]);
    assert.equal((await boss.post(`/api/admin/device-invites/${made.invite.id}/cancel`)).status, 200);
    const pc = await PublicBrowser.open(outside);
    assert.deepEqual(refused(await pc.register({ token: made.token })), [400, "INVITE_INVALID"]);
    assert.deepEqual(refused(await pc.register({ code: made.code })), [400, "INVITE_INVALID"]);
    const used = await invite();
    await pc.register({ token: used.token });
    assert.deepEqual(refused(await boss.post(`/api/admin/device-invites/${used.invite.id}/cancel`)), [409, "INVITE_CLOSED"]);
  });

  it("취소와 등록이 동시에 와도 둘 중 하나만 된다", async () => {
    for (let i = 0; i < 5; i++) {
      const made = await invite();
      const pc = await PublicBrowser.open(outside);
      const [c, r] = await Promise.all([boss.post(`/api/admin/device-invites/${made.invite.id}/cancel`), pc.register({ token: made.token })]);
      assert.deepEqual([c.status, r.status].sort(), c.status === 200 ? [200, 400] : [201, 409], JSON.stringify([c.body, r.body]));
    }
  });

  it("번호를 여러 번 틀리면 그때 살아 있던 번호만 못 쓰게 된다. 링크와 새로 만든 번호, 등록된 PC는 그대로 된다", async () => {
    const pc = await registered();
    const made = await invite();
    assert.equal(made.invite.numberUsable, true);
    const stranger = await PublicBrowser.open(outside);
    const wrong = made.code === "12345678" ? "87654321" : "12345678";
    for (let i = 0; i < CODE_MAX_FAILS - 1; i++) assert.deepEqual(refused(await stranger.register({ code: wrong })), [400, "INVITE_INVALID"]);
    assert.equal((await boss.get("/api/admin/devices")).body.invites[0].numberUsable, true);
    const later = await invite();
    await stranger.register({ code: wrong });
    // 맞는 번호를 넣어도 틀린 것과 같은 답이다. 책임자만 번호가 막힌 것을 안다.
    assert.deepEqual(refused(await stranger.register({ code: made.code })), [400, "INVITE_INVALID"]);
    const waiting = (await boss.get("/api/admin/devices")).body.invites as { id: number; numberUsable: boolean }[];
    assert.deepEqual(waiting.map((i) => [i.id, i.numberUsable]), [[later.invite.id, true], [made.invite.id, false]]);
    assert.equal((await boss.get(`/api/admin/device-invites/${made.invite.id}`)).body.invite.numberUsable, false);
    assert.deepEqual(Object.keys((await stranger.post("/api/device/challenge")).body), ["challenge", "expiresInSec"]);
    assert.equal((await pc.renew()).status, 200);
    assert.equal((await stranger.register({ token: made.token })).status, 201);
    assert.equal((await (await PublicBrowser.open(outside)).register({ code: later.code })).status, 201);
  });

  it("한꺼번에 많이 보내도 번호 하나에 정한 횟수까지만 맞혀 볼 수 있다", async () => {
    const made = await invite();
    const stranger = await PublicBrowser.open(outside);
    const wrong = made.code === "12345678" ? "87654321" : "12345678";
    // 함께 보낸 것끼리는 닿는 차례를 알 수 없으므로, 맞는 번호는 틀린 것이 모두 끝난 뒤에 보낸다.
    const rs = await Promise.all(Array.from({ length: CODE_MAX_FAILS }, () => stranger.register({ code: wrong })));
    rs.push(await stranger.register({ code: made.code }));
    assert.deepEqual(rs.map(refused), Array(CODE_MAX_FAILS + 1).fill([400, "INVITE_INVALID"]));
  });

  it("기다리는 번호가 없을 때 틀린 것은 세지 않는다", async () => {
    const stranger = await PublicBrowser.open(outside);
    for (let i = 0; i < CODE_MAX_FAILS * 3; i++) assert.deepEqual(refused(await stranger.register({ code: "12345678" })), [400, "INVITE_INVALID"]);
    const made = await invite();
    assert.equal((await stranger.register({ code: made.code })).status, 201);
  });

  it("서명이 맞지 않거나 문제가 끝난 요청은 번호를 보기 전에 돌려보내고 세지 않는다", async () => {
    const made = await invite();
    const [pc, other] = [await PublicBrowser.open(outside), await PublicBrowser.open(outside)];
    const wrong = made.code === "12345678" ? "87654321" : "12345678";
    const challenge = await pc.challenge();
    const old = await pc.challenge();
    const send = async (c: string, signature: string, code: string) => refused(await pc.post("/api/register", { code, publicKey: pc.publicKey, challenge: c, signature }));
    const bad = await other.sign("register", challenge);
    for (let i = 0; i < CODE_MAX_FAILS + 1; i++) {
      assert.deepEqual(await send(challenge, bad, wrong), [400, "BAD_KEY"]);
      assert.deepEqual(await send("x.y", await pc.sign("register", "x.y"), wrong), [409, "BAD_CHALLENGE"]);
    }
    // 맞는 번호인지도 알 수 없다.
    assert.deepEqual(await send(challenge, bad, made.code), [400, "BAD_KEY"]);
    clock += 2 * MIN;
    assert.deepEqual(await send(old, await pc.sign("register", old), made.code), [409, "BAD_CHALLENGE"]);
    assert.equal((await pc.register({ code: made.code })).status, 201);
  });

  it("이미 등록된 브라우저가 링크를 열면 링크를 쓰지 않는다(쿠키로도, 같은 키로도 알아본다)", async () => {
    const pc = await registered();
    const made = await invite();
    assert.deepEqual(refused(await pc.register({ token: made.token })), [409, "ALREADY_REGISTERED"]);
    pc.cookies.delete(DEVICE);
    assert.deepEqual(refused(await pc.register({ token: made.token })), [409, "ALREADY_REGISTERED"]);
    assert.deepEqual(refused(await pc.register({ code: made.code })), [409, "ALREADY_REGISTERED"]);
    assert.equal(await count("SELECT count(*) AS n FROM device_invites WHERE id = 2 AND used_at IS NULL"), 1);
    assert.equal((await (await PublicBrowser.open(outside)).register({ token: made.token })).status, 201);
  });

  it("카카오톡 같은 앱 안 브라우저면 링크를 쓰지 않고, 번호 틀림으로도 세지 않는다", async () => {
    const made = await invite();
    const kakao = await PublicBrowser.open(outside, "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140.0 KAKAOTALK 11.0");
    for (let i = 0; i < CODE_MAX_FAILS + 1; i++) assert.deepEqual(refused(await kakao.register({ code: "1" })), [409, "IN_APP_BROWSER"]);
    assert.deepEqual(refused(await kakao.register({ token: made.token })), [409, "IN_APP_BROWSER"]);
    assert.equal((await (await PublicBrowser.open(outside)).register({ code: made.code })).status, 201);
  });

  it("서명이 틀리거나 P-256이 아닌 키면 링크를 쓰지 않는다", async () => {
    const made = await invite();
    const [pc, other] = [await PublicBrowser.open(outside), await PublicBrowser.open(outside)];
    const challenge = await pc.challenge();
    const send = (body: object) => pc.post("/api/register", { token: made.token, publicKey: pc.publicKey, challenge, ...body });
    // 다른 키의 서명, 세션을 받으려던 서명
    assert.deepEqual(refused(await send({ signature: await other.sign("register", challenge) })), [400, "BAD_KEY"]);
    assert.deepEqual(refused(await send({ signature: await pc.sign("session", challenge) })), [400, "BAD_KEY"]);
    const good = await pc.sign("register", challenge);
    for (const publicKey of ["", "AAAA", pc.publicKey.slice(0, -4), `${pc.publicKey}AAAA`]) assert.deepEqual(refused(await send({ signature: good, publicKey })), [400, "BAD_KEY"], publicKey);
    assert.deepEqual(refused(await pc.post("/api/register", { token: made.token, code: made.code, publicKey: pc.publicKey, challenge, signature: good })), [400, "BAD_REQUEST"]);
    // 링크도 문제도 그대로 남아 있다
    assert.equal((await send({ signature: good })).status, 201);
  });

  it("링크를 만든 책임자가 그사이 책임자가 아니게 되거나 들어올 책임자가 없어지면 그 링크도 못 쓴다", async () => {
    const lee = new Browser(local);
    lee.cookies.set(...((await signIn(pool, "main-pc:2")).split("=") as [string, string]));
    const byLee = await invite({ kind: "shared", name: "몰래 만든 PC" }, lee);
    const forLee = await invite({ kind: "managers", name: "이책임 노트북", managerIds: [ids.lee] });
    await boss.patch(`/api/admin/users/${ids.lee}`, { role: "staff" });
    assert.deepEqual((await boss.get("/api/admin/device-invites")).body.invites, []);
    // 만든 화면도 더 기다리지 않고, 그 이름으로 다시 만들 수 있다. 다시 책임자가 돼도 되살아나지 않는다.
    for (const m of [byLee, forLee]) assert.equal((await boss.get(`/api/admin/device-invites/${m.invite.id}`)).body.invite.state, "cancelled");
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'device_invite_cancelled'"), 2);
    await boss.patch(`/api/admin/users/${ids.lee}`, { role: "manager" });
    for (const m of [byLee, forLee]) assert.deepEqual(refused(await (await PublicBrowser.open(outside)).register({ token: m.token })), [400, "INVITE_INVALID"]);
    assert.equal(await count("SELECT count(*) AS n FROM devices WHERE kind <> 'main'"), 0);
    await boss.patch(`/api/admin/users/${ids.lee}`, { role: "staff" });
    assert.deepEqual(refused(await boss.post("/api/admin/device-invites", { kind: "managers", name: "x", managerIds: [ids.lee] })), [409, "NOT_MANAGER"]);
    await invite({ kind: "shared", name: "이책임 노트북" });
  });

  it("책임자를 삭제하거나 사용 중지해도 그 사람이 만든 링크와 그 사람만 쓸 링크가 함께 닫힌다. 남은 책임자가 있는 링크는 그대로", async () => {
    for (const gone of [() => boss.patch(`/api/admin/users/${ids.lee}`, { status: "disabled" }), () => boss.post(`/api/admin/users/${ids.lee}/delete`)]) {
      await pool.query("UPDATE users SET status = 'active' WHERE id = $1", [ids.lee]);
      const only = await invite({ kind: "managers", name: "이책임 노트북", managerIds: [ids.lee] });
      const both = await invite({ kind: "managers", name: "사무실 PC", managerIds: [ids.boss, ids.lee] });
      assert.equal((await gone()).status, 200);
      const { invites } = (await boss.get("/api/admin/device-invites")).body;
      assert.deepEqual(invites.map((i: { id: number }) => i.id), [both.invite.id]);
      assert.equal((await boss.get(`/api/admin/device-invites/${only.invite.id}`)).body.invite.state, "cancelled");
      assert.equal((await boss.post(`/api/admin/device-invites/${both.invite.id}/cancel`)).status, 200);
    }
  });

  it("만드는 사이 앱 주소가 닫히면 열 수 없는 링크를 주지 않고, 주소가 열리면 같은 이름으로 바로 다시 만든다", async () => {
    const lock = "SELECT pg_advisory_xact_lock(hashtextextended('device-name', 0))";
    const make = () => boss.post("/api/admin/device-invites", { kind: "shared", name: "창구 2번 PC" });
    assert.deepEqual(refused(await overtaken(lock, make, () => (hub.publicOrigin = null))), [409, "NO_PUBLIC_URL"]);
    assert.equal(await count("SELECT count(*) AS n FROM device_invites"), 0);
    hub.publicOrigin = PUBLIC_ORIGIN;
    // 만드는 사이 이름이 바뀌었으면 새 주소로 준다.
    const moved = await overtaken(lock, make, () => (hub.publicOrigin = "https://new-name.example.ts.net"));
    assert.equal(moved.status, 201);
    assert.ok(moved.body.url.startsWith("https://new-name.example.ts.net/register#"), moved.body.url);
  });

  it("앱을 다시 시작하면 링크는 그대로 되고 번호는 못 쓴다", async () => {
    const made = await invite();
    start();
    boss.app = local;
    assert.equal((await boss.get("/api/admin/devices")).body.invites[0].numberUsable, false);
    const pc = await PublicBrowser.open(outside);
    assert.deepEqual(refused(await pc.register({ code: made.code })), [400, "INVITE_INVALID"]);
    assert.equal((await pc.register({ token: made.token })).status, 201);
  });

  it("값이 틀리면 만들지 않는다", async () => {
    for (const body of [{}, { kind: "main", name: "x" }, { kind: "shared", name: "  " }, { kind: "shared", name: "가".repeat(41) }, { kind: "managers", name: "x" }, { kind: "managers", name: "x", managerIds: [] }, { kind: "office", name: "x" }, { deviceId: 1, name: "x" }, { kind: "shared", name: "a\0b" }]) {
      assert.equal((await boss.post("/api/admin/device-invites", body)).status, 400, JSON.stringify(body));
    }
  });
});

describe("기기 세션", () => {
  it("한 시간이 지나면 다시 서명해야 하고, PIN 세션은 그대로 이어진다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    for (let i = 0; i < 6; i++) {
      clock += 9 * MIN;
      await pc.post("/api/pin/activity");
    }
    clock += 6 * MIN - 1;
    assert.equal((await pc.get("/api/me")).body.state, "ok");
    clock += 1;
    assert.deepEqual(refused(await pc.get("/api/me")), [401, "DEVICE_SESSION"]);
    assert.equal((await pc.renew()).status, 200);
    assert.equal((await pc.get("/api/me")).body.state, "ok");
  });

  it("문제는 한 번만 쓰이고, 2분이 지나면 끝난다", async () => {
    const pc = await registered();
    const c = await pc.challenge();
    assert.equal((await pc.renew(c)).status, 200);
    assert.deepEqual(refused(await pc.renew(c)), [409, "BAD_CHALLENGE"]);
    const both = await pc.challenge();
    assert.deepEqual((await Promise.all([pc.renew(both), pc.renew(both)])).map((r) => r.status).sort(), [200, 409]);
    const old = await pc.challenge();
    clock += 2 * MIN - 1;
    assert.equal((await pc.renew(old)).status, 200);
    const older = await pc.challenge();
    clock += 2 * MIN;
    assert.deepEqual(refused(await pc.renew(older)), [409, "BAD_CHALLENGE"]);
    for (const fake of ["x", `${"A".repeat(22)}.${clock + MIN}.${"A".repeat(43)}`]) assert.deepEqual(refused(await pc.renew(fake)), [409, "BAD_CHALLENGE"]);
    // 등록에 쓴 문제도 세션에 다시 쓸 수 없다
    const made = await invite();
    const fresh = await PublicBrowser.open(outside);
    const reg = await fresh.challenge();
    assert.equal((await fresh.post("/api/register", { token: made.token, publicKey: fresh.publicKey, challenge: reg, signature: await fresh.sign("register", reg) })).status, 201);
    assert.deepEqual(refused(await fresh.renew(reg)), [409, "BAD_CHALLENGE"]);
  });

  it("다른 키의 서명, 다른 문제의 서명, 등록하려던 서명으로는 받을 수 없다", async () => {
    const [pc, thief] = [await registered(), await PublicBrowser.open(outside)];
    const [a, b] = [await pc.challenge(), await pc.challenge()];
    const send = (challenge: string, signature: string) => thief.post("/api/device/session", { keyId: pc.keyId, challenge, signature });
    assert.deepEqual(refused(await send(a, await thief.sign("session", a))), [401, "NOT_REGISTERED"]);
    assert.deepEqual(refused(await send(a, await pc.sign("session", b))), [401, "NOT_REGISTERED"]);
    assert.deepEqual(refused(await send(a, await pc.sign("register", a))), [401, "NOT_REGISTERED"]);
    assert.equal(thief.cookies.size, 0);
  });

  it("쿠키를 고치면(기기 번호, 판, 끝나는 때) 통하지 않는다", async () => {
    const [a, b] = [await registered(), await registered()];
    const [id, epoch, until, mac] = a.cookies.get(DEVICE)!.split(".");
    for (const v of [`${b.deviceId}.${epoch}.${until}.${mac}`, `${id}.1.${until}.${mac}`, `${id}.${epoch}.${Number(until) + MIN}.${mac}`, `${id}.${epoch}.${until}`, `.${id}.${epoch}.${until}.${mac}`, ""]) {
      a.cookies.set(DEVICE, v);
      assert.deepEqual(refused(await a.get("/api/me")), [401, "DEVICE_SESSION"], v);
    }
    // 문제에 붙은 표시를 쿠키로 쓸 수도 없다
    a.cookies.set(DEVICE, await a.challenge());
    assert.equal((await a.get("/api/me")).status, 401);
  });

  it("다른 PC의 기기 쿠키로는 그 PC의 세션이 이어지지 않고, 메인 PC에서는 기기 쿠키를 보지 않는다", async () => {
    const [a, b] = [await registered(), await registered()];
    await pinIn(a, ids.boss);
    // b의 기기 쿠키에 a의 PIN 쿠키
    b.cookies.set(cookieNames.pin.public, a.cookies.get(cookieNames.pin.public)!);
    assert.equal((await b.get("/api/me")).body.state, "pin_required");
    const onMain = new Browser(local);
    for (const [k, v] of a.cookies) onMain.cookies.set(k, v);
    assert.equal((await onMain.get("/api/me")).body.state, "pin_required");
    // 로컬 쿠키만으로 바깥 포트에 들어갈 수 없다
    const out = new Browser(outside, { Host: "main-pc.example.ts.net" });
    for (const [k, v] of boss.cookies) out.cookies.set(k, v);
    assert.deepEqual(refused(await out.get("/api/admin/users")), [401, "DEVICE_SESSION"]);
  });

  it("앱을 다시 시작하면 쿠키는 끝나고 서명 한 번으로 이어진다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    start();
    pc.app = outside;
    assert.deepEqual(refused(await pc.get("/api/me")), [401, "DEVICE_SESSION"]);
    assert.equal((await pc.renew()).status, 200);
    assert.equal((await pc.get("/api/me")).body.state, "ok");
  });

  it("기기 하나가 세션을 끝없이 받으면 그 기기만 막힌다", async () => {
    const [a, b] = [await registered(), await registered()];
    let last = 200;
    for (let i = 0; i < 61; i++) last = (await a.renew()).status;
    assert.equal(last, 429);
    assert.equal((await b.renew()).status, 200);
    clock += 10 * MIN;
    assert.equal((await a.renew()).status, 200);
  });
});

describe("중지, 재연결, 삭제", () => {
  const act = (id: number, what: string) => boss.post(`/api/admin/devices/${id}/${what}`);

  it("중지하면 바로 끊기고 이름도 직원 목록도 보이지 않는다. 재연결하면 다시 등록하지 않고 PIN부터 이어진다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    assert.equal((await pc.get("/api/me")).body.device.epoch, 0);
    const r = await act(pc.deviceId, "suspend");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.device.status, r.body.device.suspendedByName, r.body.device.currentUser], ["suspended", "박책임", null]);
    for (const p of ["/api/me", "/api/pin/staff", "/api/customers"]) assert.deepEqual(refused(await pc.get(p)), [401, "DEVICE_SESSION"], p);
    const told = await pc.renew();
    assert.deepEqual(refused(told), [403, "DEVICE_SUSPENDED"]);
    assert.ok(!JSON.stringify(told.body).includes("창구"));
    assert.deepEqual(refused(await act(pc.deviceId, "suspend")), [409, "UNCHANGED"]);
    // 새 링크를 받아도 같은 브라우저로 다시 등록해 빠져나갈 수 없다
    const made = await invite();
    assert.deepEqual(refused(await pc.register({ token: made.token })), [409, "ALREADY_REGISTERED"]);

    assert.equal((await act(pc.deviceId, "resume")).body.device.status, "active");
    // 중지하기 전에 받은 기기 쿠키는 되살아나지 않는다
    assert.equal((await pc.get("/api/me")).status, 401);
    assert.equal((await pc.renew()).status, 200);
    // 중지했던 것을 그사이 잠들어 있던 화면도 알 수 있다
    assert.deepEqual([(await pc.get("/api/me")).body].map((b) => [b.state, b.device.epoch]), [["pin_required", 1]]);
    assert.equal(await count("SELECT count(*) AS n FROM pin_sessions WHERE end_reason = 'device_suspended'"), 1);
    assert.deepEqual(refused(await act(pc.deviceId, "resume")), [409, "UNCHANGED"]);
  });

  it("삭제하면 목록에서 사라지고 다시 등록해야 한다. 이름과 종류는 감사 기록에 남는다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    assert.equal((await act(pc.deviceId, "delete")).status, 200);
    assert.deepEqual(refused(await pc.get("/api/me")), [401, "DEVICE_SESSION"]);
    assert.deepEqual(refused(await pc.renew()), [401, "NOT_REGISTERED"]);
    assert.equal((await boss.get("/api/admin/devices")).body.devices.length, 1);
    for (const what of ["suspend", "resume", "delete"]) assert.deepEqual(refused(await act(pc.deviceId, what)), [404, "DEVICE_NOT_FOUND"]);
    assert.deepEqual(refused(await boss.patch(`/api/admin/devices/${pc.deviceId}`, { name: "x" })), [404, "DEVICE_NOT_FOUND"]);
    const { rows } = await pool.query("SELECT public_key, key_id FROM devices WHERE id = $1", [pc.deviceId]);
    assert.deepEqual(rows, [{ public_key: null, key_id: null }]);
    const log = (await boss.get("/api/admin/audit-logs?group=accounts")).body.logs.find((l: { type: string }) => l.type === "device_deleted");
    assert.deepEqual([log.actorName, log.device, log.data.kind, log.data.name], ["박책임", "창구 2번 PC", "shared", "창구 2번 PC"]);
    // 같은 브라우저라도 새 링크로 다시 등록하면 새 PC다
    const again = await pc.register({ token: (await invite()).token });
    assert.equal(again.status, 201);
    assert.notEqual(again.body.device.id, pc.deviceId);
    // 중지한 PC도 삭제할 수 있다
    await act(again.body.device.id, "suspend");
    assert.equal((await act(again.body.device.id, "delete")).status, 200);
  });

  it("내려받는 중에 중지하거나 삭제하면 그 연결이 바로 끊긴다", async () => {
    for (const what of ["suspend", "delete"]) {
      const pc = await registered();
      await pinIn(pc, ids.boss);
      let killed = 0;
      dump = () => {
        const stdout = new PassThrough();
        setImmediate(() => stdout.write(Buffer.alloc(100_000)));
        return { stdout, done: new Promise<void>(() => undefined), kill: () => void killed++ };
      };
      const server = outside.listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      try {
        const { port } = server.address() as { port: number };
        const headers = { Host: "main-pc.example.ts.net", "Content-Type": "application/json", Cookie: [...pc.cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
        const complete = await new Promise<boolean>((resolve, reject) => {
          const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/admin/backup/export", headers }, (res) => {
            assert.equal(res.statusCode, 200);
            res.once("data", () => void act(pc.deviceId, what).then((r) => assert.equal(r.status, 200)).catch(reject));
            res.on("error", () => undefined);
            res.on("close", () => resolve(res.complete));
          });
          req.on("error", reject);
          req.end(JSON.stringify({ password: "long enough" }));
        });
        assert.equal(complete, false);
        for (let i = 0; i < 200 && !killed; i++) await new Promise((r) => setTimeout(r, 10));
        assert.ok(killed > 0, "pg_dump도 멈춘다");
      } finally {
        server.close();
      }
      // 다른 PC와 메인 PC는 그대로
      assert.equal((await boss.get("/api/admin/devices")).status, 200);
    }
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'backup_exported'"), 0);
  });

  it("임시 PIN을 새로 주거나 직원을 중지·삭제하면, 어느 PC에서든 그 직원이 내려받던 것만 바로 끊긴다", async () => {
    dump = () => {
      const stdout = new PassThrough();
      setImmediate(() => stdout.write(Buffer.alloc(100_000)));
      return { stdout, done: new Promise<void>(() => undefined), kill: () => stdout.destroy(new Error("멈춤")) };
    };
    const servers = [local, outside].map((app) => app.listen(0, "127.0.0.1"));
    await Promise.all(servers.map((s) => new Promise((r) => s.once("listening", r))));
    /** 내려받기를 시작하고, 끝날 때 온전히 받았는지 알려 준다. */
    const download = (b: Browser, server: (typeof servers)[number], Host: string) =>
      new Promise<{ done: Promise<boolean> }>((started, reject) => {
        const headers = { Host, "Content-Type": "application/json", Cookie: [...b.cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
        const req = http.request({ host: "127.0.0.1", port: (server.address() as { port: number }).port, method: "POST", path: "/api/admin/backup/export", headers, agent: false }, (res) => {
          assert.equal(res.statusCode, 200);
          res.on("error", () => undefined);
          res.once("data", () => started({ done: new Promise((r) => res.on("close", () => r(res.complete))) }));
        });
        req.on("error", reject);
        req.end(JSON.stringify({ password: "long enough" }));
      });
    const still = async (done: Promise<boolean>) => assert.equal(await Promise.race([done.then(() => "끊김"), new Promise((r) => setTimeout(() => r("받는 중"), 100))]), "받는 중");
    const user = `/api/admin/users/${ids.lee}`;
    const acts: [string, () => Promise<request.Response>][] = [
      ["임시 PIN", () => boss.post(`${user}/pin`, { pin: "135790" })],
      ["사용 중지", () => boss.patch(user, { status: "disabled" })],
      ["담당자로", () => boss.patch(user, { role: "staff" })],
      ["삭제", () => boss.post(`${user}/delete`)],
    ];
    try {
      for (const [what, act] of acts) {
        for (const where of ["메인 PC", "등록한 PC"]) {
          await pool.query("UPDATE users SET status = 'active', role = 'manager', pin_hash = $2, pin_must_change = false WHERE id = $1", [ids.lee, hash]);
          const main = where === "메인 PC";
          const b = main ? new Browser(local) : await registered();
          await pinIn(b, ids.lee);
          const { done } = await download(b, main ? servers[0]! : servers[1]!, main ? "localhost" : "main-pc.example.ts.net");
          // 다른 직원에게 한 일로는 끊기지 않는다.
          assert.equal((await boss.post(`/api/admin/users/${ids.kim}/pin`, { pin: "135790" })).status, 200);
          await still(done);
          assert.equal((await act()).status, 200, what);
          assert.equal(await done, false, `${what} ${where}`);
        }
      }
      // 저장한 뒤 답을 만들다 실패해도 끊긴다.
      await pool.query("UPDATE users SET status = 'active', role = 'manager', pin_hash = $2, pin_must_change = false WHERE id = $1", [ids.lee, hash]);
      const b = await registered();
      await pinIn(b, ids.lee);
      const { done } = await download(b, servers[1]!, "main-pc.example.ts.net");
      const real = pool.query.bind(pool);
      pool.query = ((...a: Parameters<typeof real>) => (String(a[0]).includes("last_login_at") ? Promise.reject(new Error("DB 끊김")) : real(...a))) as typeof pool.query;
      try {
        assert.equal((await boss.patch(user, { status: "disabled" })).status, 500);
      } finally {
        pool.query = real;
      }
      assert.equal(await done, false);
    } finally {
      for (const s of servers) (s.closeAllConnections(), s.close());
    }
  });

  it("메인 PC와 지금 쓰는 PC는 중지하거나 삭제할 수 없다", async () => {
    const main = (await boss.get("/api/me")).body.device.id;
    const pc = await registered();
    await pinIn(pc, ids.lee);
    for (const what of ["suspend", "delete"]) {
      assert.deepEqual(refused(await act(main, what)), [409, "MAIN_PC"]);
      assert.deepEqual(refused(await pc.post(`/api/admin/devices/${main}/${what}`)), [409, "MAIN_PC"]);
      assert.deepEqual(refused(await pc.post(`/api/admin/devices/${pc.deviceId}/${what}`)), [409, "CURRENT_DEVICE"]);
    }
    await assert.rejects(pool.query("UPDATE devices SET status = 'suspended' WHERE kind = 'main'"), /devices_main_check/);
    assert.equal((await pc.get("/api/me")).body.state, "ok");
  });

  it("PIN을 넣는 순간 중지해도 세션이 남지 않고, 중지하는 책임자의 PIN이어도 서로 막히지 않는다", async () => {
    for (let i = 0; i < 12; i++) {
      const pc = await registered();
      // 중지하는 책임자 자신의 PIN: 직원 줄과 기기 줄을 거꾸로 잡으면 서로 기다리다 한쪽이 실패한다.
      const [stop, ...tries] = await Promise.all([act(pc.deviceId, "suspend"), ...[1, 2, 3].map(() => pc.post("/api/pin/login", { userId: ids.boss, pin: PIN }).catch(() => null))]);
      assert.equal(stop.status, 200, JSON.stringify(stop.body));
      // 처리 중이던 요청은 연결째 끊기기도 한다(null).
      for (const t of tries) assert.ok(!t || t.status === 200 || refused(t).join() === "401,DEVICE_SESSION", JSON.stringify(t?.body));
      // 연결이 끊겨도 서버가 하던 로그인은 이어진다. 끝난 뒤에 본다.
      await quiet();
      assert.equal(await count(`SELECT count(*) AS n FROM pin_sessions WHERE ended_at IS NULL AND device_id = ${pc.deviceId}`), 0);
    }
  });
});

describe("일하는 사이 책임자가 아니게 됐거나 쓰던 PC가 멈췄으면", () => {
  it("이미 보낸 관리 요청도 저장하지 않는다", async () => {
    const pc = await registered();
    const other = await registered({ kind: "shared", name: "창구 3번 PC" });
    assert.equal((await boss.post(`/api/admin/devices/${other.deviceId}/suspend`)).status, 200);
    const made = await invite({ kind: "shared", name: "창구 4번 PC" });
    const { rows } = await pool.query<{ id: number }>("INSERT INTO approvals(type, target_id, payload, requested_by) VALUES ('customer_update', '1', '{}', 'main-pc:3') RETURNING id");
    const { cutoff, phrase } = (await boss.get("/api/admin/cleanup/records")).body;
    await pinIn(pc, ids.lee);
    const main = boss;
    const kim = `/api/admin/users/${ids.kim}`;
    const asks: [string, object?, "patch"?][] = [
      ["/api/admin/device-invites", { kind: "shared", name: "새 PC" }],
      ["/api/admin/device-invites", { deviceId: other.deviceId }],
      [`/api/admin/device-invites/${made.invite.id}/cancel`],
      [`/api/admin/devices/${other.deviceId}`, { name: "다른 이름" }, "patch"],
      [`/api/admin/devices/${other.deviceId}`, { kind: "managers", managerIds: [ids.lee] }, "patch"],
      [`/api/admin/devices/${other.deviceId}/resume`],
      [`/api/admin/devices/${other.deviceId}/delete`],
      ["/api/admin/users", { name: "새 직원", role: "manager", pin: "135790" }],
      [kim, { role: "manager" }, "patch"],
      [`${kim}/delete`],
      [`${kim}/pin`, { pin: "135790" }],
      [`${kim}/pin/unlock`],
      [`/api/admin/approvals/${rows[0]!.id}/approve`, {}],
      [`/api/admin/approvals/${rows[0]!.id}/reject`, {}],
      ["/api/admin/cleanup/records", { confirm: phrase, cutoff, customers: [] }],
    ];
    const state = async () =>
      (await pool.query("SELECT (SELECT json_agg(u ORDER BY id) FROM (SELECT id, display_name, role, status, pin_hash FROM users) u) AS u, (SELECT json_agg(d ORDER BY id) FROM (SELECT id, name, kind, status FROM devices) d) AS d, (SELECT json_agg(i ORDER BY id) FROM (SELECT id, cancelled_at FROM device_invites) i) AS i, (SELECT status FROM approvals) AS a, (SELECT count(*) FROM audit_logs WHERE type NOT LIKE 'pin%') AS l")).rows[0];
    const before = await state();
    for (const [path, body, how] of asks) {
      const role = (r: string) => `UPDATE users SET role = '${r}' WHERE id = ${ids.boss}`;
      assert.deepEqual(refused(await overtaken(role("staff"), () => main[how ?? "post"](path, body))), [403, "MANAGER_ONLY"], path);
      await pool.query(role("manager"));
      // 쓰던 PC를 중지한 것도 같다. 답을 받기 전에 확인하는 곳이 막는다.
      const stop = `WITH p AS (UPDATE pin_sessions SET ended_at = now(), end_reason = 'device_suspended' WHERE device_id = ${pc.deviceId} AND ended_at IS NULL RETURNING id), d AS (UPDATE devices SET status = 'suspended', session_epoch = session_epoch + 1 WHERE id = ${pc.deviceId}) SELECT id FROM p`;
      const r = await overtaken(stop, () => pc[how ?? "post"](path, body));
      assert.ok(r.status === 403 && r.body.error === "PIN_REQUIRED", `${path} ${r.status} ${JSON.stringify(r.body)}`);
      await pool.query("UPDATE devices SET status = 'active' WHERE id = $1", [pc.deviceId]);
      assert.equal((await pc.renew()).status, 200);
      await pinIn(pc, ids.lee);
    }
    assert.deepEqual(await state(), before);
  });

  it("보통 요청이 막힐 세션이면 저장하는 순간에도 막는다: 잠금, 다른 직원이 들어옴, 임시 PIN, PIN 잠김, 자리 비움", async () => {
    const pc = await registered();
    const session = () => `SELECT id FROM pin_sessions WHERE device_id = ${pc.deviceId} AND ended_at IS NULL`;
    const lee = (set: string) => `UPDATE users SET ${set} WHERE id = ${ids.lee}`;
    const cases: [string, string, string][] = [
      ["잠금", `UPDATE pin_sessions SET ended_at = now(), end_reason = 'lock' WHERE id IN (${session()})`, "PIN_REQUIRED"],
      ["다른 직원이 들어옴", `UPDATE pin_sessions SET ended_at = now(), end_reason = 'replaced' WHERE id IN (${session()})`, "PIN_REQUIRED"],
      ["자리 비움", `UPDATE pin_sessions SET last_active_at = '2026-12-28T00:00:00Z' WHERE id IN (${session()})`, "PIN_REQUIRED"],
      ["임시 PIN", lee("pin_must_change = true"), "PIN_CHANGE_REQUIRED"],
      ["PIN 잠김", `WITH t AS (INSERT INTO pin_tries(user_id, device_id, failed, locked_at) VALUES (${ids.lee}, ${pc.deviceId}, 5, now())) SELECT 1 FROM users WHERE id = ${ids.lee} FOR UPDATE`, "PIN_REQUIRED"],
      ["PIN 없음", lee("pin_hash = NULL"), "PIN_REQUIRED"],
    ];
    for (const [what, sql, code] of cases) {
      await pinIn(pc, ids.lee);
      assert.deepEqual(refused(await overtaken(sql, () => pc.post("/api/admin/device-invites", { kind: "shared", name: "새 PC" }))), [403, code], what);
      await pool.query("UPDATE users SET pin_must_change = false, pin_hash = $2 WHERE id = $1", [ids.lee, hash]);
      await pool.query("DELETE FROM pin_tries");
    }
    assert.equal(await count("SELECT count(*) AS n FROM device_invites WHERE name = '새 PC'"), 0);
  });

  it("두 책임자가 서로의 PC를 동시에 중지해도 한쪽만 되고, 서로 기다리다 실패하지 않는다", async () => {
    for (let i = 0; i < 10; i++) {
      const [a, b] = [await registered(), await registered()];
      await pinIn(a, ids.boss);
      await pinIn(b, ids.lee);
      const stop = (by: PublicBrowser, id: number) => by.post(`/api/admin/devices/${id}/suspend`).catch(() => null);
      const both = await Promise.all([stop(a, b.deviceId), stop(b, a.deviceId)]);
      await quiet();
      for (const r of both) assert.ok(!r || [200, 401, 403].includes(r.status), JSON.stringify(r?.body));
      assert.equal(await count(`SELECT count(*) AS n FROM devices WHERE status = 'suspended' AND id IN (${a.deviceId}, ${b.deviceId})`), 1);
    }
  });
});

describe("책임자만 쓰는 PC", () => {
  it("고른 책임자만 보이고 들어온다. 다른 사람은 PIN이 맞아도 안 되고, 잠기게 할 수도 없다", async () => {
    const pc = await managersPc();
    assert.deepEqual((await pc.get("/api/pin/staff")).body.staff.map((s: { id: number }) => s.id), [ids.lee]);
    for (let i = 0; i < 6; i++) assert.deepEqual(refused(await pc.post("/api/pin/login", { userId: ids.boss, pin: "000000" })), [404, "STAFF_NOT_FOUND"]);
    assert.deepEqual(refused(await pc.post("/api/pin/login", { userId: ids.boss, pin: PIN })), [404, "STAFF_NOT_FOUND"]);
    assert.equal(await count(`SELECT count(*) AS n FROM pin_tries WHERE user_id = ${ids.boss}`), 0);
    await pinIn(pc, ids.lee);
    assert.equal((await pc.get("/api/admin/devices")).status, 200);
  });

  it("한 명뿐인 책임자가 담당자로 바뀌거나 사용 중지되면 PC도 못 쓰고, 되돌리면 PIN부터 이어진다", async () => {
    for (const [off, on] of [
      [{ role: "staff" }, { role: "manager" }],
      [{ status: "disabled" }, { status: "active" }],
    ]) {
      const pc = await managersPc();
      await pinIn(pc, ids.lee);
      assert.equal((await boss.patch(`/api/admin/users/${ids.lee}`, off)).status, 200);
      assert.deepEqual(refused(await pc.get("/api/me")), [401, "DEVICE_SESSION"]);
      assert.deepEqual(refused(await pc.renew()), [403, "DEVICE_SUSPENDED"]);
      const listed = (await boss.get("/api/admin/devices")).body.devices.find((d: { id: number }) => d.id === pc.deviceId);
      assert.deepEqual([listed.status, listed.nobody, listed.managers, listed.currentUser], ["active", true, [{ id: ids.lee, name: "이책임", blocked: true }], null]);
      assert.equal((await boss.patch(`/api/admin/users/${ids.lee}`, on)).status, 200);
      assert.equal((await pc.renew()).status, 200);
      assert.equal((await pc.get("/api/me")).body.state, "pin_required");
      assert.equal((await boss.post(`/api/admin/devices/${pc.deviceId}/delete`)).status, 200);
    }
  });

  it("혼자 쓰는 PC에서 스스로 담당자가 되어도 답은 받고, 그 뒤로는 못 쓴다", async () => {
    const pc = await managersPc();
    await pinIn(pc, ids.lee);
    const r = await pc.patch(`/api/admin/users/${ids.lee}`, { role: "staff" });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.role, "staff");
    assert.equal((await pc.get("/api/me")).status, 401);
  });
});

describe("PC 목록과 감사 기록", () => {
  it("이름, 종류, 고른 책임자, 등록, 마지막 사용, 지금 쓰는 직원, 브라우저, 이 PC인지", async () => {
    const pc = await registered();
    const own = await managersPc();
    clock += 5 * MIN;
    await pinIn(pc, ids.kim);
    await pc.get("/api/me");
    const { devices } = (await boss.get("/api/admin/devices")).body;
    assert.deepEqual(devices.map((d: { kind: string }) => d.kind), ["main", "shared", "managers"]);
    const [main, shared, mine] = devices;
    assert.deepEqual([main.current, main.registeredAt, main.name, main.currentUser], [true, null, "메인 PC", { id: ids.boss, name: "박책임" }]);
    assert.deepEqual(shared, {
      id: pc.deviceId,
      kind: "shared",
      name: "창구 2번 PC",
      status: "active",
      managers: [],
      nobody: false,
      browser: "크롬",
      os: "Windows",
      registeredAt: new Date(clock - 5 * MIN).toISOString(),
      registeredByName: "박책임",
      lastUsedAt: new Date(clock).toISOString(),
      suspendedAt: null,
      suspendedByName: null,
      currentUser: { id: ids.kim, name: "김담당" },
      current: false,
    });
    assert.deepEqual([mine.id, mine.managers, mine.nobody, mine.currentUser], [own.deviceId, [{ id: ids.lee, name: "이책임", blocked: false }], false, null]);
    // 손대지 않아 잠길 때가 지났으면 쓰는 중이 아니다(요청이 와서 세션을 끝내기 전이라도)
    clock += 12 * MIN;
    assert.equal((await boss.get("/api/admin/devices")).body.devices[1].currentUser, null);
  });

  it("이름을 바꾼다", async () => {
    const pc = await registered();
    const r = await boss.patch(`/api/admin/devices/${pc.deviceId}`, { name: "  상담실   PC " });
    assert.equal(r.body.device.name, "상담실 PC");
    assert.equal((await pc.get("/api/me")).body.device.name, "상담실 PC");
    assert.equal((await boss.patch(`/api/admin/devices/${pc.deviceId}`, { name: "" })).status, 400);
  });

  it("이름은 겹칠 수 없다. 기다리는 링크와도 견주고, 삭제한 PC와 끝난 링크의 이름은 다시 쓴다", async () => {
    const pc = await registered({ kind: "shared", name: "창구 1번 PC" });
    const make = async (name: string) => refused(await boss.post("/api/admin/device-invites", { kind: "shared", name }));
    const rename = async (name: string) => refused(await boss.patch(`/api/admin/devices/${pc.deviceId}`, { name }));
    const taken = [409, "NAME_TAKEN"];
    assert.deepEqual(await make("창구  1번 pc"), taken);
    assert.deepEqual(await make("메인 PC"), taken);
    const waiting = await invite({ kind: "shared", name: "입구 PC" });
    assert.deepEqual(await make("입구 PC"), taken);
    assert.deepEqual(await rename("입구 PC"), taken);
    // 자기 이름은 겹친 것이 아니다
    assert.deepEqual(await rename("창구 1번 pc"), [200, undefined]);
    await boss.post(`/api/admin/device-invites/${waiting.invite.id}/cancel`);
    assert.deepEqual(await make("입구 PC"), [201, undefined]);
    clock += 10 * MIN;
    assert.deepEqual(await rename("입구 PC"), [200, undefined]);
    await boss.post(`/api/admin/devices/${pc.deviceId}/delete`);
    // 동시에 넣어도 하나만 된다
    const both = await Promise.all([make("입구 PC"), make("입구 PC"), make("입구 PC")]);
    assert.deepEqual(both.map((r) => r[0]).sort(), [201, 409, 409]);
  });

  it("아직 아무도 PIN을 넣고 쓰지 않은 PC의 마지막 사용은 null", async () => {
    const pc = await registered();
    const lastUsed = async () => (await boss.get("/api/admin/devices")).body.devices[1].lastUsedAt;
    await pc.get("/api/me");
    assert.equal(await lastUsed(), null);
    // 등록하고 바로 써도 적는다
    clock += 2_000;
    await pinIn(pc, ids.kim);
    await pc.get("/api/me");
    assert.equal(await lastUsed(), new Date(clock).toISOString());
  });

  it("한 일은 모두 남고, 토큰·번호·키는 어디에도 남지 않는다", async () => {
    const made = await invite();
    const pc = await PublicBrowser.open(outside);
    const id = (await pc.register({ token: made.token })).body.device.id;
    const dropped = await invite({ kind: "managers", name: "이책임 태블릿", managerIds: [ids.lee] });
    await boss.post(`/api/admin/device-invites/${dropped.invite.id}/cancel`);
    await boss.patch(`/api/admin/devices/${id}`, { name: "창구 3번 PC" });
    for (const what of ["suspend", "resume", "delete"]) await boss.post(`/api/admin/devices/${id}/${what}`);
    const { rows } = await pool.query<{ type: string; actor: string }>("SELECT type, actor FROM audit_logs ORDER BY id");
    assert.deepEqual(
      rows.map((r) => r.type),
      ["device_invite_created", "device_registered", "device_invite_created", "device_invite_cancelled", "device_renamed", "device_suspended", "device_resumed", "device_deleted"],
    );
    assert.ok(rows.every((r) => r.actor === "main-pc:1"));
    const tables = await Promise.all(["audit_logs", "device_invites", "devices", "notifications"].map(async (t) => JSON.stringify((await pool.query(`SELECT * FROM ${t}`)).rows)));
    for (const secret of [made.token, made.code, dropped.token, dropped.code]) assert.ok(!tables.join().includes(secret));
    for (const secret of [pc.publicKey, pc.keyId]) assert.ok(!tables.join().includes(secret));
    const listed = JSON.stringify((await boss.get("/api/admin/device-invites")).body) + JSON.stringify((await boss.get(`/api/admin/device-invites/${made.invite.id}`)).body);
    assert.ok(!/token|code|hash/i.test(listed));
    const logs = (await boss.get("/api/admin/audit-logs?group=accounts")).body.logs as { type: string; device: string; data: { managers?: string[] } }[];
    const cancelled = logs.find((l) => l.type === "device_invite_cancelled")!;
    assert.deepEqual([cancelled.device, cancelled.data.managers], ["이책임 태블릿", ["이책임"]]);
  });

  it("브라우저가 보낸 이상한 이름은 목록에 그대로 나오지 않는다", async () => {
    const made = await invite();
    const pc = await PublicBrowser.open(outside, `<script>alert(1)</script> ${CHROME.slice(0, 12)}${"x".repeat(3000)}`);
    await pc.register({ token: made.token });
    const d = (await boss.get("/api/admin/devices")).body.devices[1];
    assert.deepEqual([d.browser, d.os], ["알 수 없는 브라우저", "알 수 없음"]);
  });
});

describe("쓰는 사람 바꾸기", () => {
  const patch = (id: number, body: object, by: Browser = boss) => by.patch(`/api/admin/devices/${id}`, body);
  const listed = async (id: number) => (await boss.get("/api/admin/devices")).body.devices.find((d: { id: number }) => d.id === id);

  it("다시 등록하지 않고 바로 바뀌고, 더는 못 쓰는 사람의 화면만 닫는다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    const r = await patch(pc.deviceId, { kind: "managers", managerIds: [ids.lee, ids.boss] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.ended, r.body.device.kind, r.body.device.managers.map((m: { name: string }) => m.name), r.body.device.currentUser], [true, "managers", ["박책임", "이책임"], null]);
    // 등록은 그대로라 PIN부터 이어진다
    assert.equal((await pc.get("/api/me")).body.state, "pin_required");
    assert.deepEqual((await pc.get("/api/pin/staff")).body.staff.map((s: { name: string }) => s.name), ["박책임", "이책임"]);
    assert.deepEqual(refused(await pc.post("/api/pin/login", { userId: ids.kim, pin: PIN })), [404, "STAFF_NOT_FOUND"]);

    await pinIn(pc, ids.lee);
    assert.equal((await patch(pc.deviceId, { managerIds: [ids.lee] })).body.ended, false);
    assert.equal((await pc.get("/api/me")).body.state, "ok");
    // 같은 것을 다시 보내면 아무 일도 없다
    const before = await count("SELECT count(*) AS n FROM audit_logs");
    assert.equal((await patch(pc.deviceId, { kind: "managers", managerIds: [ids.lee] })).body.ended, false);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs"), before);
    // 이름과 함께 여러 직원으로 되돌린다. 쓰던 사람은 그대로 쓴다.
    const back = await patch(pc.deviceId, { name: "상담실 PC", kind: "shared" });
    assert.deepEqual([back.body.ended, back.body.device.name, back.body.device.kind, back.body.device.managers], [false, "상담실 PC", "shared", []]);
    assert.equal((await pc.get("/api/me")).body.state, "ok");

    const { rows } = await pool.query<{ data: { from: object; to: object } }>("SELECT data FROM audit_logs WHERE type = 'device_access_changed' ORDER BY id");
    assert.deepEqual([rows[0]!.data.from, rows[0]!.data.to], [{ kind: "shared" }, { kind: "managers", managers: ["박책임", "이책임"], manager_ids: [ids.boss, ids.lee] }]);
    assert.equal(rows.length, 3);
    // 고른 책임자의 이름으로도 그 기록을 찾는다
    const found = (await boss.get(`/api/admin/audit-logs?q=${encodeURIComponent("이책임")}&who=target`)).body.logs.map((l: { type: string }) => l.type);
    assert.ok(found.includes("device_access_changed"));
  });

  it("책임자가 아닌 사람, 메인 PC, 빈 명단은 안 된다", async () => {
    const pc = await registered();
    assert.deepEqual(refused(await patch(pc.deviceId, { kind: "managers", managerIds: [ids.kim] })), [409, "NOT_MANAGER"]);
    assert.deepEqual(refused(await patch(pc.deviceId, { kind: "managers", managerIds: [ids.lee, 999] })), [409, "NOT_MANAGER"]);
    for (const body of [{}, { kind: "managers" }, { kind: "managers", managerIds: [] }, { kind: "shared", managerIds: [ids.lee] }, { managerIds: [ids.lee] }, { kind: "main" }]) {
      assert.equal((await patch(pc.deviceId, body)).status, 400, JSON.stringify(body));
    }
    assert.deepEqual(refused(await patch((await listed(pc.deviceId)).id - 1, { kind: "managers", managerIds: [ids.boss] })), [409, "MAIN_PC"]);
    assert.deepEqual([(await listed(pc.deviceId)).kind, (await listed(pc.deviceId)).name], ["shared", "창구 2번 PC"]);
  });

  it("화면이 보고 고친 뒤 다른 책임자가 바꿨으면 저장하지 않는다. 바꾸려던 것과 이미 같으면 된 것이다(답을 못 받고 다시 보낸 때)", async () => {
    const next = { kind: "managers", managerIds: [ids.lee, ids.boss] };
    for (const pc of [await registered(), await managersPc()]) {
      const now = async () => ((d) => ({ kind: d.kind, managerIds: d.managers.map((m: { id: number }) => m.id) }))(await listed(pc.deviceId));
      const seen = await now();
      for (const was of [{ kind: "managers", managerIds: [ids.kim] }, { kind: "managers", managerIds: [] }, { kind: seen.kind === "shared" ? "managers" : "shared", managerIds: [] }]) {
        assert.deepEqual(refused(await patch(pc.deviceId, { ...next, was })), [409, "DEVICE_CHANGED"]);
      }
      assert.deepEqual(await now(), seen);
      assert.equal((await patch(pc.deviceId, { ...next, was: seen })).status, 200);
      assert.equal((await patch(pc.deviceId, { ...next, was: seen })).status, 200);
      assert.deepEqual(refused(await patch(pc.deviceId, { kind: "shared", was: seen })), [409, "DEVICE_CHANGED"]);
    }
  });

  it("지금 쓰는 PC에서 본인은 뺄 수 없다. 메인 PC에서는 된다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.lee);
    assert.deepEqual(refused(await patch(pc.deviceId, { kind: "managers", managerIds: [ids.boss] }, pc)), [409, "SELF_EXCLUDED"]);
    assert.deepEqual(refused(await patch(pc.deviceId, { kind: "managers", managerIds: [ids.lee] }, pc)), [200, undefined]);
    assert.equal((await patch(pc.deviceId, { managerIds: [ids.boss] })).body.ended, true);
    assert.equal((await pc.get("/api/me")).body.state, "pin_required");
  });

  it("여럿 가운데 한 책임자가 내려가면 그 사람만 못 쓰고 PC는 그대로다. 내려간 사람을 둔 채 명단을 고칠 수 있다", async () => {
    const pc = await managersPc([ids.boss, ids.lee], "책상 PC");
    await pinIn(pc, ids.lee);
    // 여러 직원이 쓰는 PC에서는 담당자로 이어 쓴다
    const shared = await registered();
    await pinIn(shared, ids.lee);
    const users = async () => (await boss.get("/api/admin/users")).body.users.find((u: { id: number }) => u.id === ids.lee);
    assert.deepEqual((await users()).managerDevices, [{ id: pc.deviceId, name: "책상 PC", sole: false }]);
    await boss.patch(`/api/admin/users/${ids.lee}`, { role: "staff" });
    assert.equal((await pc.get("/api/me")).body.state, "pin_required");
    assert.deepEqual((await pc.get("/api/pin/staff")).body.staff.map((s: { id: number }) => s.id), [ids.boss]);
    assert.equal((await shared.get("/api/me")).body.user.role, "staff");
    const d = await listed(pc.deviceId);
    assert.deepEqual([d.nobody, d.managers.map((m: { blocked: boolean }) => m.blocked)], [false, [false, true]]);
    assert.deepEqual((await users()).managerDevices, []);
    assert.equal((await boss.get("/api/admin/users")).body.users[0].managerDevices[0].sole, true);
    // 들어올 사람이 한 명은 있어야 한다
    assert.deepEqual(refused(await patch(pc.deviceId, { managerIds: [ids.lee] })), [409, "NOT_MANAGER"]);
    assert.equal((await patch(pc.deviceId, { managerIds: [ids.lee, ids.boss] })).status, 200);
  });

  it("명단에서 빼는 순간 들어오던 로그인과 엇갈려도 못 쓰는 사람의 세션은 남지 않는다", async () => {
    const pc = await managersPc([ids.boss, ids.lee], "책상 PC");
    for (let i = 0; i < 8; i++) {
      await patch(pc.deviceId, { managerIds: [ids.boss, ids.lee] });
      await Promise.all([pc.post("/api/pin/login", { userId: ids.lee, pin: PIN }), patch(pc.deviceId, { managerIds: [ids.boss] })]);
      assert.equal(await count(`SELECT count(*) AS n FROM pin_sessions WHERE ended_at IS NULL AND device_id = ${pc.deviceId} AND user_id = ${ids.lee}`), 0);
    }
  });
});

describe("다시 등록", () => {
  const again = (deviceId: number) => boss.post("/api/admin/device-invites", { deviceId });
  const token = (r: request.Response) => r.body.url.split("#")[1] as string;

  it("이름과 쓰는 사람은 그대로 두고, 새 링크가 쓰이는 순간 옛 등록이 끝난다", async () => {
    const pc = await managersPc([ids.lee], "이책임 노트북");
    await pinIn(pc, ids.lee);
    const made = await again(pc.deviceId);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.deepEqual(
      [made.body.invite.kind, made.body.invite.name, made.body.invite.managers, made.body.invite.reregister, made.body.invite.deviceId, made.body.invite.state],
      ["managers", "이책임 노트북", [{ id: ids.lee, name: "이책임" }], true, pc.deviceId, "waiting"],
    );
    // 쓰이기 전에는 옛 등록이 살아 있고, 이미 등록된 브라우저는 링크를 쓰지 않는다
    assert.equal((await pc.get("/api/me")).body.state, "ok");
    assert.deepEqual(refused(await pc.register({ token: token(made) })), [409, "ALREADY_REGISTERED"]);

    clock += MIN;
    const fresh = await PublicBrowser.open(outside);
    const r = await fresh.register({ code: made.body.code });
    assert.deepEqual([r.status, r.body.device], [201, { id: pc.deviceId, kind: "managers", name: "이책임 노트북" }]);
    assert.deepEqual(refused(await pc.get("/api/me")), [401, "DEVICE_SESSION"]);
    assert.deepEqual(refused(await pc.renew()), [401, "NOT_REGISTERED"]);
    assert.equal((await fresh.get("/api/me")).body.state, "pin_required");
    await pinIn(fresh, ids.lee);
    const { devices, invites } = (await boss.get("/api/admin/devices")).body;
    assert.deepEqual([devices.length, invites.length, devices[1].id, devices[1].registeredAt], [2, 0, pc.deviceId, new Date(clock).toISOString()]);
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'device_reregistered'"), 1);
    assert.equal(await count("SELECT count(*) AS n FROM pin_sessions WHERE end_reason = 'device_reregistered'"), 1);
    // 다시 쓸 수 없다
    assert.deepEqual(refused(await (await PublicBrowser.open(outside)).register({ token: token(made) })), [400, "INVITE_INVALID"]);
  });

  it("링크를 만든 뒤 이름이나 쓰는 사람을 바꾸면 그대로 따라간다", async () => {
    const pc = await registered();
    const made = await again(pc.deviceId);
    assert.equal((await boss.patch(`/api/admin/devices/${pc.deviceId}`, { name: "상담실 PC", kind: "managers", managerIds: [ids.boss] })).status, 200);
    const [i] = (await boss.get("/api/admin/devices")).body.invites;
    assert.deepEqual([i.name, i.kind, i.managers], ["상담실 PC", "managers", [{ id: ids.boss, name: "박책임" }]]);
    const r = await (await PublicBrowser.open(outside)).register({ token: token(made) });
    assert.deepEqual([r.status, r.body.device.name, r.body.device.kind], [201, "상담실 PC", "managers"]);
  });

  it("새로 만들면 앞 링크는 끝나고, 중지나 삭제를 해도 끝난다. 중지한 PC도 새로 등록하면 다시 쓴다", async () => {
    const pc = await registered();
    const dead = async (r: request.Response) => assert.deepEqual(refused(await (await PublicBrowser.open(outside)).register({ token: token(r) })), [400, "INVITE_INVALID"]);
    const first = await again(pc.deviceId);
    const second = await again(pc.deviceId);
    await dead(first);
    await boss.post(`/api/admin/devices/${pc.deviceId}/suspend`);
    await dead(second);
    const third = await again(pc.deviceId);
    const fresh = await PublicBrowser.open(outside);
    assert.equal((await fresh.register({ token: token(third) })).status, 201);
    assert.equal((await boss.get("/api/admin/devices")).body.devices[1].status, "active");
    assert.deepEqual(refused(await pc.renew()), [401, "NOT_REGISTERED"]);
    const fourth = await again(pc.deviceId);
    await boss.post(`/api/admin/devices/${pc.deviceId}/delete`);
    await dead(fourth);
    assert.deepEqual(refused(await again(pc.deviceId)), [404, "DEVICE_NOT_FOUND"]);
  });

  it("메인 PC와 들어올 책임자가 없는 PC는 안 된다", async () => {
    const main = (await boss.get("/api/admin/devices")).body.devices[0];
    assert.deepEqual(refused(await again(main.id)), [409, "MAIN_PC"]);
    const pc = await managersPc();
    await boss.patch(`/api/admin/users/${ids.lee}`, { status: "disabled" });
    assert.deepEqual(refused(await again(pc.deviceId)), [409, "NOT_MANAGER"]);
  });
});

describe("직원의 일생", () => {
  const users = async () => (await boss.get("/api/admin/users")).body.users as Record<string, unknown>[];
  const one = async (id: number) => (await users()).find((u) => u.id === id)!;
  const add = async (name: string, role = "staff") => (await boss.post("/api/admin/users", { name, role, pin: "731942" })).body.user as { id: number; state: string };
  const remove = (id: number) => boss.post(`/api/admin/users/${id}/delete`);

  it("상태는 하나만: 사용 중지 > 잠김 > PIN 없음 > 임시 PIN > 사용 중. 마지막 접속은 PIN으로 들어온 때와 그 PC", async () => {
    const made = await add("최신입");
    assert.deepEqual([made.state, (await one(made.id)).lastLoginAt, (await one(made.id)).lastLoginDevice], ["temp", null, null]);
    const pc = await registered();
    clock += MIN;
    await pinIn(pc, ids.kim);
    const at = new Date(clock).toISOString();
    clock += MIN;
    await pc.get("/api/me");
    assert.deepEqual([(await one(ids.kim)).state, (await one(ids.kim)).lastLoginAt, (await one(ids.kim)).lastLoginDevice], ["active", at, "창구 2번 PC"]);
    await pool.query("UPDATE users SET pin_must_change = true WHERE id = $1", [ids.kim]);
    await pool.query("INSERT INTO pin_tries(user_id, device_id, failed, locked_at) VALUES ($1, $2, 5, now())", [ids.kim, pc.deviceId]);
    assert.equal((await one(ids.kim)).state, "locked");
    await boss.patch(`/api/admin/users/${ids.kim}`, { status: "disabled" });
    assert.equal((await one(ids.kim)).state, "disabled");
    await pool.query("UPDATE users SET pin_hash = NULL WHERE id = $1", [ids.lee]);
    assert.equal((await one(ids.lee)).state, "no_pin");
  });

  it("이름을 바꾸면 쓰던 화면은 그대로 새 이름이 되고, 감사 기록에는 그때 이름이 남는다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    const r = await boss.patch(`/api/admin/users/${ids.kim}`, { name: "  김담당  (오전) " });
    assert.deepEqual([r.status, r.body.user.displayName], [200, "김담당 (오전)"]);
    const me = (await pc.get("/api/me")).body;
    assert.deepEqual([me.state, me.user.displayName], ["ok", "김담당 (오전)"]);
    assert.equal((await pc.get("/api/pin/staff")).body.staff[0].name, "김담당 (오전)");
    await pc.post("/api/pin/lock");

    type Log = { type: string; actorName: string | null; target: { name: string } | null; data: { from?: string; to?: string } };
    const logs = async (q: string) => (await boss.get(`/api/admin/audit-logs?group=accounts&q=${encodeURIComponent(q)}`)).body.logs as Log[];
    const all = await logs("김담당");
    const of = (type: string) => all.find((l) => l.type === type)!;
    assert.deepEqual([of("pin_login").actorName, of("pin_lock").actorName], ["김담당", "김담당 (오전)"]);
    assert.deepEqual([of("user_renamed").target!.name, of("user_renamed").data.from, of("user_renamed").data.to], ["김담당", "김담당", "김담당 (오전)"]);
    // 새 이름으로 찾아도 옛 이름으로 적힌 기록이 나온다
    assert.ok((await logs("(오전)")).some((l) => l.type === "pin_login"));
    // 같은 이름을 다시 저장하면 기록도 남기지 않는다
    await boss.patch(`/api/admin/users/${ids.kim}`, { name: "김담당 (오전)" });
    assert.equal(await count("SELECT count(*) AS n FROM audit_logs WHERE type = 'user_renamed'"), 1);
  });

  it("이름은 사용 중지한 직원과도 겹칠 수 없고, 삭제한 직원의 이름은 다시 쓴다", async () => {
    const rename = async (id: number, name: string) => refused(await boss.patch(`/api/admin/users/${id}`, { name }));
    assert.deepEqual(await rename(ids.kim, "이책임"), [409, "NAME_TAKEN"]);
    assert.deepEqual(await rename(ids.kim, ""), [400, "BAD_REQUEST"]);
    assert.deepEqual(await rename(ids.kim, "가".repeat(41)), [400, "BAD_REQUEST"]);
    const min = await add("민 담당");
    await boss.patch(`/api/admin/users/${min.id}`, { status: "disabled" });
    const taken = await boss.post("/api/admin/users", { name: "민  담당", role: "staff", pin: "731942" });
    assert.deepEqual(refused(taken), [409, "NAME_TAKEN"]);
    assert.match(taken.body.message, /사용 중지한 직원/);
    assert.equal((await remove(min.id)).status, 200);
    assert.deepEqual(await rename(ids.kim, "민 담당"), [200, undefined]);
    // 예전부터 이름이 같던 두 사람은 재개할 때 막는다
    const old = (await pool.query<{ id: number }>("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ('old@example.com', '이책임', 'staff', 'disabled') RETURNING id")).rows[0]!.id;
    assert.deepEqual(refused(await boss.patch(`/api/admin/users/${old}`, { status: "active" })), [409, "NAME_TAKEN"]);
    assert.deepEqual(refused(await boss.patch(`/api/admin/users/${old}`, { status: "active", name: "이책임 (옛)" })), [200, undefined]);
  });

  it("잘못 추가한 직원은 정말 지워지고, 감사 기록에는 이름이 남는다", async () => {
    const wrong = await add("오타씨", "manager");
    const pc = await managersPc([wrong.id, ids.lee], "책상 PC");
    const r = await remove(wrong.id);
    assert.deepEqual([r.status, r.body], [200, { ok: true, removed: true }]);
    assert.equal(await count(`SELECT count(*) AS n FROM users WHERE id = ${wrong.id}`), 0);
    assert.deepEqual((await boss.get("/api/admin/devices")).body.devices.find((d: { id: number }) => d.id === pc.deviceId).managers.map((m: { id: number }) => m.id), [ids.lee]);
    const logs = (await boss.get(`/api/admin/audit-logs?who=target&q=${encodeURIComponent("오타씨")}`)).body.logs as { type: string; target: { name: string } }[];
    assert.deepEqual(logs.map((l) => [l.type, l.target.name]), [["user_deleted", "오타씨"], ["user_created_main_pc", "오타씨"]]);
    assert.deepEqual(refused(await remove(wrong.id)), [404, "USER_NOT_FOUND"]);
  });

  it("쓰던 직원을 삭제하면 바로 끊기고 어디에서도 고를 수 없지만, 지난 기록의 이름은 남는다", async () => {
    const pc = await registered();
    await pinIn(pc, ids.kim);
    await pool.query("INSERT INTO provisions(customer_name, total, provided_at, handled_by, handled_by_user_id) VALUES ('박구름', 3, $1, 'main-pc:3', $2)", [new Date(clock), ids.kim]);
    for (let i = 0; i < 5; i++) await pc.post("/api/pin/login", { userId: ids.lee, pin: "000000" });
    assert.equal((await boss.get("/api/admin/notifications?open=1")).body.notifications[0].who, "이책임");
    const r = await remove(ids.kim);
    assert.deepEqual([r.status, r.body.removed], [200, false]);
    assert.equal((await pc.get("/api/me")).body.state, "pin_required");
    assert.deepEqual(refused(await pc.post("/api/pin/login", { userId: ids.kim, pin: PIN })), [404, "STAFF_NOT_FOUND"]);
    assert.ok(!(await users()).some((u) => u.id === ids.kim));
    assert.ok(!JSON.stringify((await boss.get("/api/stats/handlers")).body).includes("김담당"));
    const found = (await boss.get(`/api/stats/provisions?from=2026-12-01&to=2026-12-31&field=handler&fq=${encodeURIComponent("김담당")}`)).body.provisions;
    assert.deepEqual(found.map((p: { handlerName: string }) => p.handlerName), ["김담당"]);
    assert.deepEqual((await pool.query("SELECT status, pin_hash FROM users WHERE id = $1", [ids.kim])).rows, [{ status: "deleted", pin_hash: null }]);
    // 바꾸거나 되살릴 길은 없다
    for (const body of [{ status: "active" }, { name: "x" }]) assert.deepEqual(refused(await boss.patch(`/api/admin/users/${ids.kim}`, body)), [404, "USER_NOT_FOUND"]);
    assert.deepEqual(refused(await boss.post(`/api/admin/users/${ids.kim}/pin`, { pin: "731942" })), [404, "USER_NOT_FOUND"]);
    // 잠겨 있던 직원을 삭제하면 그 알림도 닫힌다
    await remove(ids.lee);
    assert.equal((await boss.get("/api/admin/notifications?open=1")).body.notifications.length, 0);
    // 같은 이름으로 새로 추가하면 다른 사람이다
    const next = await add("김담당");
    assert.notEqual(next.id, ids.kim);
  });

  it("본인과 마지막 책임자는 삭제할 수 없고, 담당자는 부를 수 없다", async () => {
    assert.deepEqual(refused(await remove(ids.boss)), [409, "SELF"]);
    const pc = await registered();
    await pinIn(pc, ids.kim);
    assert.deepEqual(refused(await pc.post(`/api/admin/users/${ids.lee}/delete`)), [403, "MANAGER_ONLY"]);
    await pinIn(pc, ids.lee);
    // 서로를 동시에 삭제해도 한 명은 남는다. 먼저 삭제된 쪽은 메인 PC에서도 답을 받기 전에 끊길 수 있다.
    const both = await Promise.all([remove(ids.lee).catch(() => null), pc.post(`/api/admin/users/${ids.boss}/delete`).catch(() => null)]);
    assert.equal(both.filter((r) => r?.status === 200).length, 1);
    assert.equal(await count("SELECT count(*) AS n FROM users WHERE role = 'manager' AND status = 'active'"), 1);
  });

  it("그 사람만 쓰던 PC는 들어올 사람이 없는 PC로 목록에 보인다", async () => {
    const pc = await managersPc();
    assert.deepEqual((await one(ids.lee)).managerDevices, [{ id: pc.deviceId, name: "이책임 노트북", sole: true }]);
    await pinIn(pc, ids.lee);
    await remove(ids.lee);
    assert.deepEqual(refused(await pc.get("/api/me")), [401, "DEVICE_SESSION"]);
    assert.deepEqual(refused(await pc.renew()), [403, "DEVICE_SUSPENDED"]);
    const d = (await boss.get("/api/admin/devices")).body.devices[1];
    assert.deepEqual([d.nobody, d.managers, d.currentUser], [true, [], null]);
    // 쓸 사람을 다시 고르면 등록은 그대로 이어진다
    assert.equal((await boss.patch(`/api/admin/devices/${pc.deviceId}`, { managerIds: [ids.boss] })).status, 200);
    assert.equal((await pc.renew()).status, 200);
  });

  it("삭제한 직원이 보낸 요청은 이름과 함께 남고, 처리해도 그 사람에게 알리지 않는다. 처리자를 바꾸는 요청은 지금 이름으로 보인다", async () => {
    const summary = { customerName: "박구름", handlerName: "박책임", newHandlerName: "이책임" };
    const { rows } = await pool.query<{ id: number }>(
      "INSERT INTO approvals(type, target_id, payload, changes, requested_by) VALUES ('provision_update', '1', $1, $2, 'main-pc:3') RETURNING id",
      [JSON.stringify({ version: 1, summary }), JSON.stringify({ handledBy: { from: "main-pc:1", to: "main-pc:2" } })],
    );
    await boss.patch(`/api/admin/users/${ids.lee}`, { name: "이책임 (팀장)" });
    await remove(ids.kim);
    const a = (await boss.get("/api/admin/approvals?status=pending")).body.approvals[0];
    assert.deepEqual([a.requestedByName, a.payload.summary.handlerName, a.payload.summary.newHandlerName], ["김담당", "박책임", "이책임 (팀장)"]);
    assert.equal((await boss.post(`/api/admin/approvals/${rows[0]!.id}/reject`, { note: "" })).status, 200);
    assert.equal(await count(`SELECT count(*) AS n FROM notifications WHERE user_id = ${ids.kim}`), 0);
  });
});
