import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import { parseChangelog } from "../src/changelog.js";
import type { Pool } from "../src/db.js";
import { createManager } from "../src/manager.js";
import { appVersion } from "../src/version.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

// 업데이트한 뒤 직원마다 한 번 보이는 「바뀐 점」. 계정과 글은 모두 가짜.
const NOTES = parseChangelog(`
## 1.0.3
### 모두에게
- 아직 깔리지 않은 글
## 1.0.2
### 책임자에게만
- 책임자만 둘째
## 1.0.1
### 모두에게
- 모두 첫째
### 책임자에게만
- 책임자만 첫째
## 1.0.0
### 모두에게
- 처음
`);

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});

const at = (current: string) => createApp({ pool, origin: "local", changes: { current, notes: NOTES } });

/** seen: 마지막으로 본 버전. null이면 이 칸이 생기기 전부터 쓰던 직원. */
async function user(login: string, role: "staff" | "manager", seen: string | null = null) {
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at, seen_version) VALUES ($1, '예시', $2, 'active', now(), $3)", [login, role, seen]);
  const cookie = await signIn(pool, login);
  return (current: string) => {
    const agent = request(at(current));
    return {
      news: async () => (await agent.get("/api/me").set("Cookie", cookie)).body.news as boolean,
      changes: async () => (await agent.get("/api/me/changes").set("Cookie", cookie)).body as { current: string; versions: { version: string; everyone: string[]; managers?: string[]; isNew: boolean }[] },
      seen: (version: string) => agent.post("/api/me/changes/seen").set("Cookie", cookie).send({ version }),
      post: (path: string, body: object) => agent.post(path).set("Cookie", cookie).send(body),
    };
  };
}
const fresh = (r: { versions: { version: string; isNew: boolean }[] }) => r.versions.filter((v) => v.isNew).map((v) => v.version);

describe("업데이트한 뒤의 바뀐 점", () => {
  beforeEach(async () => {
    await pool.query("TRUNCATE audit_logs, devices, login_events, users RESTART IDENTITY CASCADE");
  });

  it("쓰던 직원에게 새 버전의 글을 한 번만 알리고, 닫으면 다시 알리지 않는다", async () => {
    const me = await user("manager@example.com", "manager");
    assert.equal(await me("1.0.0").news(), false);
    const a = me("1.0.1");
    assert.equal(await a.news(), true);
    const r = await a.changes();
    assert.equal(r.current, "1.0.1");
    assert.deepEqual(r.versions.map((v) => v.version), ["1.0.1", "1.0.0"]);
    assert.deepEqual(fresh(r), ["1.0.1"]);
    assert.equal((await a.seen("1.0.1")).status, 200);
    assert.equal(await a.news(), false);
    assert.deepEqual(fresh(await a.changes()), []);
    // 다음 업데이트에서는 그 뒤의 것만.
    assert.deepEqual(fresh(await me("1.0.2").changes()), ["1.0.2"]);
  });

  it("여러 버전을 건너뛰면 그 사이의 글을 모두 보인다", async () => {
    const me = (await user("manager@example.com", "manager"))("1.0.2");
    assert.deepEqual(fresh(await me.changes()), ["1.0.2", "1.0.1"]);
  });

  it("담당자에게는 책임자용 글이 가지 않고, 볼 글이 없는 버전은 알리지도 않는다", async () => {
    const me = (await user("staff@example.com", "staff"))("1.0.2");
    const r = await me.changes();
    assert.doesNotMatch(JSON.stringify(r), /책임자만|managers/);
    assert.deepEqual(r.versions.map((v) => v.version), ["1.0.1", "1.0.0"]);
    await me.seen("1.0.1");
    assert.equal(await me.news(), false);
  });

  it("직원마다 따로 센다", async () => {
    const a = (await user("a@example.com", "staff"))("1.0.1");
    const b = (await user("b@example.com", "staff"))("1.0.1");
    await a.seen("1.0.1");
    assert.deepEqual([await a.news(), await b.news()], [false, true]);
  });

  it("새로 만든 직원과 처음 설치의 책임자에게는 뜨지 않는다", async () => {
    const boss = (await user("manager@example.com", "manager"))("1.0.2");
    const r = await boss.post("/api/admin/users", { name: "예시새직원", role: "staff", pin: "482913" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await createManager(pool, "예시첫책임자", null);
    const { rows } = await pool.query<{ v: string }>("SELECT seen_version AS v FROM users WHERE display_name IN ('예시새직원', '예시첫책임자') ORDER BY id");
    assert.deepEqual(rows.map((x) => x.v), ["1.0.2", appVersion()]);
  });

  it("뒤로 돌아가거나 아직 깔리지 않은 버전은 적지 않는다", async () => {
    const me = (await user("staff@example.com", "staff", "1.0.2"))("1.0.2");
    assert.equal((await me.seen("1.0.1")).status, 200);
    assert.equal((await me.seen("1.0.3")).status, 400);
    assert.equal((await me.seen("아무거나")).status, 400);
    const { rows } = await pool.query<{ v: string }>("SELECT seen_version AS v FROM users");
    assert.equal(rows[0]!.v, "1.0.2");
  });

  it("직원을 고르기 전에는 바뀐 점도 알리지 않는다", async () => {
    await user("staff@example.com", "staff");
    const agent = request(at("1.0.1"));
    assert.equal((await agent.get("/api/me")).body.news, undefined);
    assert.equal((await agent.get("/api/me/changes")).status, 403);
  });
});
