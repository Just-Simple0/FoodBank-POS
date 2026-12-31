import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { createApp } from "../src/app.js";
import type { Pool } from "../src/db.js";
import { demoConfirmProblem, demoData, DemoDataError, demoInstallProblem, insertDemoData, testInstallMarked, totalOf } from "../src/demo-data.js";
import { dayKey, kstDate } from "../src/kst.js";
import { isEan13 } from "../src/points.js";
import { createTestDb } from "./helpers/db.js";
import { signIn } from "./helpers/fake.js";

const NOW = new Date("2026-12-17T01:00:00Z");
const tmpDirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "pos-demo-"));
  tmpDirs.push(d);
  return d;
}
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

/** pos setup을 막 끝낸 DB: 첫 책임자만 있다. */
async function freshDb() {
  const db = await createTestDb();
  await db.pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('manager@example.com', '관리 나', 'manager', 'active', now())");
  return db;
}
const TABLES = ["customers", "products", "category_policies", "provisions", "provision_items", "visits", "approvals", "audit_logs"];
const count = async (pool: Pool, table: string) => (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n as number;
async function assertEmpty(pool: Pool) {
  for (const t of TABLES) assert.equal(await count(pool, t), 0, t);
  assert.equal(await count(pool, "users"), 1);
}

describe("시험용 합성 데이터 지어내기", () => {
  const data = demoData(NOW);

  it("같은 날짜와 seed면 같은 데이터가 나온다", () => {
    assert.deepEqual(demoData(NOW), data);
    assert.notDeepEqual(demoData(NOW, 1), data);
  });

  it("실제 정보처럼 쓰일 수 있는 값이 없다", () => {
    assert.equal(data.customers.length, 150);
    for (const c of data.customers) {
      assert.match(c.phonePrimary!, /^0100000\d{4}$/);
      if (c.phoneSecondary !== null) assert.match(c.phoneSecondary, /^02000\d{4}$/);
      assert.match(c.address, /^가상로 /);
    }
    for (const p of data.products) assert.ok(isEan13(p.barcode) && p.barcode.startsWith("200"), p.barcode);
  });

  it("제공 기록은 지금보다 앞이고, 30점을 넘지 않고, 한 달에 한 번, 생명사랑은 분기에 한 번이다", () => {
    const seen = new Set<string>();
    const months = new Set<string>();
    const once = (key: string) => {
      assert.equal(seen.has(key), false, key);
      seen.add(key);
    };
    for (const p of data.provisions) {
      assert.ok(p.at < NOW);
      assert.ok(totalOf(p) > 0 && totalOf(p) <= 30, String(totalOf(p)));
      const kd = kstDate(p.at);
      const month = dayKey(kd).slice(0, 7);
      months.add(month);
      once(`${p.customer.phonePrimary} ${month}`);
      if (p.lifelove) once(`${p.customer.phonePrimary} Q${Math.ceil(kd.month / 3)}`);
    }
    // 이번 달(KST 12월)과 다섯 달 전(7월)까지 있다.
    assert.deepEqual([...months], ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  });

  it("달은 한국 시간으로 센다", () => {
    // UTC로는 아직 12월 31일인 새해 첫날 아침
    const days = demoData(new Date("2026-12-31T23:00:00Z")).provisions.map((p) => dayKey(kstDate(p.at)));
    assert.equal(days[0]!.slice(0, 7), "2026-08");
    assert.ok(days.at(-1)! <= "2026-12-31");
  });
});

describe("시험용 합성 데이터 넣기", () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let pool: Pool;
  before(async () => {
    db = await freshDb();
    pool = db.pool;
    await insertDemoData(pool, NOW);
  });
  after(async () => {
    await db.drop();
  });

  it("앱이 남긴 것과 같은 모양이다", async () => {
    const provisions = demoData(NOW).provisions.length;
    assert.equal(await count(pool, "customers"), 150);
    assert.equal(await count(pool, "provisions"), provisions);
    assert.equal(await count(pool, "visits"), provisions);
    const { rows } = await pool.query(
      `SELECT (SELECT count(*)::int FROM provisions p WHERE NOT EXISTS (SELECT 1 FROM visits v WHERE v.customer_id = p.customer_id AND v.visit_date = (p.provided_at AT TIME ZONE 'Asia/Seoul')::date)) AS no_visit,
              (SELECT count(*)::int FROM provisions p WHERE p.total <> (SELECT sum(price * quantity) FROM provision_items WHERE provision_id = p.id)) AS bad_total,
              (SELECT count(*)::int FROM provisions p LEFT JOIN users u ON u.id = p.handled_by_user_id AND u.tailscale_login = p.handled_by WHERE u.id IS NULL) AS no_handler,
              (SELECT count(*)::int FROM users WHERE legacy_uid IS NOT NULL) + (SELECT count(*)::int FROM customers WHERE legacy_id IS NOT NULL)
                + (SELECT count(*)::int FROM visits WHERE source <> 'app') + (SELECT count(*)::int FROM audit_logs WHERE source <> 'app' OR type LIKE 'legacy%') AS legacy`,
    );
    assert.deepEqual(rows[0], { no_visit: 0, bad_total: 0, no_handler: 0, legacy: 0 });
  });

  it("책임자가 주요 화면을 열 수 있고, 직원과 승인 요청을 이어서 쓸 수 있다", async () => {
    const app = createApp({ pool, origin: "local", logError: () => undefined, now: () => NOW, holidays: async () => [] });
    const cookie = await signIn(pool, "manager@example.com");
    const get = async (p: string) => {
      const r = await request(app).get(p).set("Cookie", cookie);
      assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
      return r.body;
    };
    for (const p of [
      "/api/dashboard",
      "/api/stats/overview",
      "/api/stats/provisions?from=2026-07-01&to=2026-12-17",
      "/api/stats/visits?from=2026-03-01&to=2026-12-17",
      "/api/stats/lifelove?quarter=2026-Q4",
      "/api/customers",
      "/api/products",
      "/api/category-policies",
    ])
      await get(p);
    assert.ok((await get("/api/stats/month?month=2026-12")).total > 0);
    const logs = await get("/api/admin/audit-logs?group=provisions");
    assert.equal(logs.total, demoData(NOW).provisions.length);
    assert.match(logs.logs[0].actorName, /^시험 직원/);
    const staff = (await get("/api/admin/users")).users.filter((u: { displayName: string }) => u.displayName.startsWith("시험 직원"));
    assert.deepEqual(staff.map((u: { state: string }) => u.state), ["no_pin", "no_pin", "no_pin"]);
    const { approvals } = await get("/api/admin/approvals");
    assert.equal(approvals.length, 1);
    const ok = await request(app).post(`/api/admin/approvals/${approvals[0].id}/approve`).set("Cookie", cookie).send({});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(await count(pool, "customers"), 151);
  });

  it("데이터가 있는 DB에는 넣지 않는다", async () => {
    await assert.rejects(insertDemoData(pool, NOW), (e: Error) => e instanceof DemoDataError && /이미 고객·상품·분류 정책·제공 기록·방문 기록·승인 요청이/.test(e.message));
    const other = await freshDb();
    try {
      await other.pool.query("INSERT INTO products(name, price) VALUES ('라면', 1)");
      await assert.rejects(insertDemoData(other.pool, NOW), /이미 상품이\(가\) 있어/);
      assert.equal(await count(other.pool, "customers"), 0);
    } finally {
      await other.drop();
    }
  });

  it("도중에 실패하면 아무것도 남기지 않는다", async () => {
    const other = await freshDb();
    try {
      await other.pool.query("ALTER TABLE approvals ADD CONSTRAINT nope CHECK (false)");
      await assert.rejects(insertDemoData(other.pool, NOW), /nope/);
      await assertEmpty(other.pool);
    } finally {
      await other.drop();
    }
  });
});

describe("넣어도 되는 곳", () => {
  it("DB 이름을 그대로 입력해야 한다", () => {
    assert.equal(demoConfirmProblem({ dbName: "foodbank_pos", typed: "foodbank_pos" }), null);
    assert.equal(demoConfirmProblem({ dbName: "foodbank_pos", typed: ' "foodbank_pos" ' }), null);
    assert.match(demoConfirmProblem({ dbName: "foodbank_pos", typed: "y" })!, /달라 넣지 않았어요/);
    assert.match(demoConfirmProblem({ dbName: "foodbank_pos", typed: "" })!, /달라 넣지 않았어요/);
    assert.match(demoConfirmProblem({ dbName: "foodbank_pos", typed: null })!, /입력이 없어/);
  });

  it("시험 설치 표시가 있는 설정 파일의 DB에만 넣는다", () => {
    const d = tmp();
    const file = (name: string, text: string) => {
      const f = path.join(d, name);
      fs.writeFileSync(f, text);
      return f;
    };
    assert.equal(testInstallMarked(path.join(d, "없음.env")), false);
    assert.equal(testInstallMarked(file("prod.env", "DATABASE_URL=postgres://pos:x@127.0.0.1:5432/foodbank_pos\n")), false);
    assert.equal(testInstallMarked(file("zero.env", "POS_TEST_INSTALL=0\n")), false);
    assert.equal(testInstallMarked(file("test.env", "DATABASE_URL=postgres://pos:x@127.0.0.1:5432/foodbank_pos\r\nPOS_TEST_INSTALL=1\r\n")), true);
    assert.equal(testInstallMarked(d), "unreadable"); // 폴더라 읽지 못함
    assert.equal(demoInstallProblem({ fromShell: false, marked: true }), null);
    assert.match(demoInstallProblem({ fromShell: false, marked: false })!, /시험 설치가 아니라/);
    assert.match(demoInstallProblem({ fromShell: false, marked: "unreadable" })!, /읽지 못해/);
    assert.match(demoInstallProblem({ fromShell: true, marked: true })!, /DATABASE_URL을 지우고/);
  });

  it("pos demo-data는 시험 설치에서만, DB 이름을 입력해야 넣는다", async () => {
    // 막 설치한 빈 DB 하나를 가리키는 실제 설치 설정과 시험 설치 설정. 시험 설치 표시만 다르다.
    const db = await freshDb();
    try {
      const install = (marker: string): NodeJS.ProcessEnv => {
        const dir = tmp();
        const env: NodeJS.ProcessEnv = { ...process.env, POS_DATA_DIR: dir, POS_ENV_FILE: path.join(dir, "pos.env") };
        delete env.DATABASE_URL;
        fs.writeFileSync(env.POS_ENV_FILE!, `DATABASE_URL=${db.url}\n${marker}`);
        return env;
      };
      const prod = install("");
      const test = install("POS_TEST_INSTALL=1\n");
      const run = (env: NodeJS.ProcessEnv, input = "", args: string[] = []) => {
        const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "demo-data", ...args], { cwd: path.resolve(import.meta.dirname, ".."), encoding: "utf8", env, input });
        return { code: r.status, out: r.stdout, err: r.stderr };
      };
      const refused = (r: ReturnType<typeof run>, why: RegExp, code = 1) => {
        assert.equal(r.code, code, r.err);
        assert.match(r.err, why);
      };
      const name = `${new URL(db.url).pathname.slice(1)}\n`;

      // 실제 설치: 맞는 DB 이름을 입력해도, 창에 시험 설치 표시를 정해도 묻기 전에 멈춘다.
      const real = run(prod, name);
      refused(real, /시험 설치가 아니라/);
      assert.doesNotMatch(real.err, /입력하세요/);
      refused(run({ ...prod, POS_TEST_INSTALL: "1" }, name), /시험 설치가 아니라/);
      // 시험 설치 설정이 있어도 창에서 DB를 따로 정하면 그 DB에는 표시가 없는 것으로 본다.
      refused(run({ ...test, DATABASE_URL: db.url }, name), /DATABASE_URL을 지우고/);
      refused(run(test, "yes\n"), /달라 넣지 않았어요/);
      refused(run(test), /입력이 없어/);
      refused(run(test, name, ["--demo"]), /사용법/, 2);
      // 적용 안 된 DB 구조 변경이 남아 있으면 멈춘다.
      const { rows } = await db.pool.query("DELETE FROM schema_migrations WHERE version = (SELECT max(version) FROM schema_migrations) RETURNING version, name");
      refused(run(test, name), /pos migrate/);
      await db.pool.query("INSERT INTO schema_migrations(version, name) VALUES ($1, $2)", [rows[0].version, rows[0].name]);
      await assertEmpty(db.pool);

      const ok = run(test, name);
      assert.equal(ok.code, 0, ok.err);
      assert.match(ok.out, /넣었어요: 고객 150, 상품 43/);
      assert.equal(await count(db.pool, "customers"), 150);
      refused(run(test, name), /이미 고객/);
    } finally {
      await db.drop();
    }
  });
});
