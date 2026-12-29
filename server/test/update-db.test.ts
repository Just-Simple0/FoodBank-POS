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
/** 업데이트하려고 앱을 멈춘 때. */
const STOPPED = "2026-12-17T00:59:00.000Z";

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
    assert.deepEqual(await restoreIfNewer(file, STOPPED, d), { state: "same" });
    assert.equal(fs.readdirSync(dir).length, 1);
  });

  it("구조를 바꿨으면 바뀐 DB를 백업해 두고 업데이트 전으로 되돌려, 이전 버전이 다시 열 수 있다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('b@example.com', '새 버전', 'staff', 'active', now())");
    assert.ok(await newerDbProblem(pool));
    const r = await restoreIfNewer(file, STOPPED, d);
    assert.deepEqual(r, { state: "restored", kept: "foodbank-pos-update-20261217-1000-2.posbak" });
    assert.equal(await newerDbProblem(pool), null);
    assert.deepEqual(await names(), ["예시"]);
    assert.deepEqual(await schemas(), ["public"]);
    // 남겨 둔 것에는 새 버전이 쓴 것이 들어 있고, 새 버전으로 다시 올릴 수도 있다.
    assert.deepEqual(await migrate(pool, newer), ["900"]);
    assert.deepEqual(await restoreIfNewer(path.join(dir, "foodbank-pos-update-20261217-1000-2.posbak"), STOPPED, { ...d, migrationsDir: newer }), { state: "same" });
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
      const r = await restoreIfNewer(f, STOPPED, deps);
      assert.equal(r.state, "failed");
      assert.deepEqual(await schemas(), ["public"]);
      assert.deepEqual(await names(), ["예시"]);
      assert.ok(await newerDbProblem(pool));
    }
  });

  it("바뀐 DB를 먼저 백업하지 못하면 아무것도 바꾸지 않는다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    const r = await restoreIfNewer(file, STOPPED, { ...d, target: { dir: path.join(dir, "빠진 디스크"), password: PASSWORD } });
    assert.equal(r.state, "failed");
    assert.ok(await newerDbProblem(pool));
  });

  it("되살리던 중에 꺼졌으면 옮겨 둔 것을 도로 놓고 처음부터 다시 한다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    await pool.query("ALTER SCHEMA public RENAME TO pos_before_restore");
    await pool.query("CREATE SCHEMA public");
    await pool.query("CREATE TABLE half (id int)");
    assert.equal((await restoreIfNewer(file, STOPPED, d)).state, "restored");
    assert.deepEqual(await schemas(), ["public"]);
    assert.deepEqual(await names(), ["예시"]);
  });
});

describe("되돌리기가 두 번 돌거나 늦게 돌 때", () => {
  const log = (type: string, actor: string | null, at: string) => pool.query("INSERT INTO audit_logs(created_at, type, actor, data) VALUES ($1, $2, $3, '{}')", [at, type, actor]);

  it("다 되살린 뒤 옮겨 둔 것이 남아 있으면, 되살린 것(그 뒤에 적은 것까지)을 두고 옮겨 둔 것을 지운다", async () => {
    const file = await updateBackup();
    await pool.query("CREATE SCHEMA pos_before_restore");
    await pool.query("CREATE TABLE pos_before_restore.users (id int)");
    await pool.query("INSERT INTO users(tailscale_login, display_name, role, status, approved_at) VALUES ('b@example.com', '되살린 뒤', 'staff', 'active', now())");
    assert.deepEqual(await restoreIfNewer(file, STOPPED, d), { state: "same" });
    assert.deepEqual(await names(), ["예시", "되살린 뒤"]);
    assert.deepEqual(await schemas(), ["public"]);
  });

  it("되살린 DB에 직원이 하나도 없어도 다 되살린 것으로 본다", async () => {
    await pool.query("DELETE FROM users");
    const file = await updateBackup();
    await pool.query("CREATE SCHEMA pos_before_restore");
    assert.deepEqual(await restoreIfNewer(file, STOPPED, d), { state: "same" });
    assert.deepEqual(await schemas(), ["public"]);
  });

  it("새 버전에서 직원이 이미 적었으면 되살리지 않는다", async () => {
    const file = await updateBackup();
    await migrate(pool, newer);
    await log("provision_created", "a@example.com", "2026-12-17T01:05:00Z");
    assert.deepEqual(await restoreIfNewer(file, STOPPED, d), { state: "used" });
    assert.ok(await newerDbProblem(pool));
    assert.equal(fs.readdirSync(dir).length, 1);
  });

  it("앱을 멈추기 전에 적은 것, 저절로 남은 기록, 들어오기만 한 것은 적은 것으로 보지 않는다", async () => {
    await log("provision_created", "a@example.com", "2026-12-17T00:58:59Z");
    const file = await updateBackup();
    await migrate(pool, newer);
    await log("records_purged", null, "2026-12-17T01:05:00Z");
    await log("pin_login", "a@example.com", "2026-12-17T01:05:00Z");
    assert.equal((await restoreIfNewer(file, STOPPED, d)).state, "restored");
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
    // 여러 번 해도 안 돼 그만둔 것은 닫는다.
    fs.writeFileSync(path.join(up, "resume.tries"), "6");
    assert.equal(await settleInterrupted(pool, dir, up, "0.1.0", NOW), true);
    assert.match(readStatus(dir)!.message!, /이어서 끝내지 못했어요/);
    // 되돌리다 그만뒀는데 새 버전이 켜졌다: 성공으로 닫지 않는다.
    writeStatus(dir, run);
    fs.writeFileSync(path.join(up, "resume.json"), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(up, "resume.json"), "utf8")), phase: "revert" }));
    assert.equal(await settleInterrupted(pool, dir, up, "0.2.0", NOW), true);
    assert.equal(readStatus(dir)!.ok, false);
  });
});
