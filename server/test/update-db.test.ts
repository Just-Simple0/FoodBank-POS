import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { runBackup } from "../src/auto-backup.js";
import { pgDumpSource } from "../src/backup.js";
import type { Pool } from "../src/db.js";
import { defaultMigrationsDir, migrate, newerDbProblem } from "../src/migrate.js";
import { restoreIfNewer, type UpdateDbDeps } from "../src/ops/update-db.js";
import { settleInterrupted } from "../src/ops/update-resume.js";
import { readStatus, writeStatus } from "../src/update-status.js";
import { createTestDb } from "./helpers/db.js";

/** 업데이트가 실패한 뒤의 DB. 새 버전은 구조 변경 하나를 더한 폴더로 흉내 낸다. 직원은 예시 값. */

const PASSWORD = "예시-암호-12345678";
const NOW = new Date("2026-12-17T01:00:00Z");

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let dir: string;
let newer: string;
let d: UpdateDbDeps;

const names = async () => (await pool.query<{ display_name: string }>("SELECT display_name FROM users ORDER BY id")).rows.map((r) => r.display_name);
const schemas = async () => (await pool.query<{ n: string }>("SELECT nspname AS n FROM pg_namespace WHERE nspname !~ '^(pg_|information_schema)' ORDER BY 1")).rows.map((r) => r.n);

before(async () => {
  db = await createTestDb();
  pool = db.pool;
  newer = fs.mkdtempSync(path.join(os.tmpdir(), "pos-newer-"));
  fs.cpSync(defaultMigrationsDir, newer, { recursive: true });
  fs.writeFileSync(path.join(newer, "900_next.sql"), "ALTER TABLE users ADD COLUMN next_only text NOT NULL DEFAULT 'x';\nCREATE TABLE next_table (id int);\n");
});
after(async () => {
  await db.drop();
  fs.rmSync(newer, { recursive: true, force: true });
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-updb-"));
  await pool.query("DROP SCHEMA IF EXISTS pos_before_restore CASCADE");
  await pool.query("DROP SCHEMA public CASCADE");
  await pool.query("CREATE SCHEMA public");
  await migrate(pool);
  await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('a@example.com', '예시', 'manager', 'active', now())");
  d = { pool, dump: pgDumpSource(db.url), target: { dir, password: PASSWORD }, databaseUrl: db.url, pgRestoreBin: "pg_restore", now: () => NOW };
});

async function updateBackup() {
  const r = await runBackup(pool, d.dump, d.target, "update", NOW);
  assert.ok(r.ok);
  return r.file;
}

describe("업데이트가 실패한 뒤의 DB", () => {
  it("새 버전이 구조를 바꾸지 않았으면 그대로 둔다", async () => {
    const file = await updateBackup();
    assert.deepEqual(await restoreIfNewer(file, d), { state: "same" });
    assert.equal(fs.readdirSync(dir).length, 1);
  });

  it("구조를 바꿨으면 바뀐 DB를 백업해 두고 업데이트 전으로 되돌려, 이전 버전이 다시 열 수 있다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('b@example.com', '새 버전', 'staff', 'active', now())");
    assert.ok(await newerDbProblem(pool));
    const r = await restoreIfNewer(file, d);
    assert.deepEqual(r, { state: "restored", kept: "foodbank-pos-update-20261217-1000-2.posbak" });
    assert.equal(await newerDbProblem(pool), null);
    assert.deepEqual(await names(), ["예시"]);
    assert.deepEqual(await schemas(), ["public"]);
    // 남겨 둔 것에는 새 버전이 쓴 것이 들어 있고, 새 버전으로 다시 올릴 수도 있다.
    assert.deepEqual(await migrate(pool, newer), ["900"]);
    assert.deepEqual(await restoreIfNewer(path.join(dir, "foodbank-pos-update-20261217-1000-2.posbak"), { ...d, migrationsDir: newer }), { state: "same" });
  });

  it("되살리지 못하면 새 버전이 바꾼 DB를 그대로 도로 놓는다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    const broken = path.join(dir, "broken.posbak");
    fs.writeFileSync(broken, fs.readFileSync(file).subarray(0, 4000));
    for (const [f, deps] of [
      [broken, d],
      [path.join(dir, "없음.posbak"), d],
      [file, { ...d, pgRestoreBin: "pg_restore-없음" }],
      [file, { ...d, target: { dir, password: "다른-암호-12345678" } }],
    ] as const) {
      const r = await restoreIfNewer(f, deps);
      assert.equal(r.state, "failed");
      assert.deepEqual(await schemas(), ["public"]);
      assert.deepEqual(await names(), ["예시"]);
      assert.ok(await newerDbProblem(pool));
    }
  });

  it("바뀐 DB를 먼저 백업하지 못하면 아무것도 바꾸지 않는다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    const r = await restoreIfNewer(file, { ...d, target: { dir: path.join(dir, "빠진 디스크"), password: PASSWORD } });
    assert.equal(r.state, "failed");
    assert.ok(await newerDbProblem(pool));
  });

  it("되살리던 중에 꺼졌으면 옮겨 둔 것을 도로 놓고 처음부터 다시 한다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    await pool.query("ALTER SCHEMA public RENAME TO pos_before_restore");
    await pool.query("CREATE SCHEMA public");
    await pool.query("CREATE TABLE half (id int)");
    assert.equal((await restoreIfNewer(file, d)).state, "restored");
    assert.deepEqual(await schemas(), ["public"]);
    assert.deepEqual(await names(), ["예시"]);
  });
});

describe("시작하다 만 업데이트의 기록", () => {
  const run = { state: "running" as const, from: "0.1.0", to: "0.2.0", startedAt: "2026-12-17T00:59:00.000Z" };
  const failed = async () => (await pool.query("SELECT detail FROM notifications WHERE kind = 'update_failed'")).rows.length;

  it("앱이 다시 켜지면 실패로 닫고 알린다. 새 버전이 이미 깔렸으면 성공으로 닫는다", async () => {
    writeStatus(dir, run);
    assert.equal(await settleInterrupted(pool, dir, path.join(dir, "updates"), "0.1.0", NOW), true);
    const s = readStatus(dir)!;
    assert.deepEqual([s.state, s.ok], ["done", false]);
    assert.match(s.message!, /다시 업데이트/);
    assert.equal(await failed(), 1);
    assert.equal(await settleInterrupted(pool, dir, path.join(dir, "updates"), "0.1.0", NOW), false);

    writeStatus(dir, run);
    await settleInterrupted(pool, dir, path.join(dir, "updates"), "0.2.0", NOW);
    assert.equal(readStatus(dir)!.ok, true);
    assert.equal(await failed(), 1);
  });

  it("이어서 할 기록이 있으면 건드리지 않는다", async () => {
    writeStatus(dir, run);
    const up = path.join(dir, "updates");
    fs.mkdirSync(up);
    fs.writeFileSync(path.join(up, "resume.json"), JSON.stringify({ phase: "install", from: "0.1.0", to: "0.2.0", newSetup: "a", oldSetup: "b", backupFile: "c", appWasRunning: true, startedAt: run.startedAt }));
    assert.equal(await settleInterrupted(pool, dir, up, "0.1.0", NOW), false);
    assert.equal(readStatus(dir)!.state, "running");
  });
});
