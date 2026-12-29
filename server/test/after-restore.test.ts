import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import type { AddressInfo, Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { after, before, describe, it } from "node:test";
import { afterRestore } from "../src/after-restore.js";
import { createDecryptor } from "../src/backup.js";
import { listenIpv6, syncLocalPortNotice } from "../src/local-port.js";
import { createManager, managerHint, resetManagerPin } from "../src/manager.js";
import { listMigrations, migrate, newerDbProblem, pendingMigrations } from "../src/migrate.js";
import { openAppDb } from "../src/ops/app-db.js";
import { runInstaller, type InstallerDeps } from "../src/ops/installer-steps.js";
import { exeInstall } from "../src/ops/system.js";
import type { Pool } from "../src/db.js";
import { createTestDb } from "./helpers/db.js";

/** 되살리기, 더 새 버전의 DB, 옛 구조의 DB. 이름은 모두 가짜. */

const LATEST = listMigrations().map((m) => m.version);
const NOW = new Date("2026-12-29T09:00:00Z");
const PG_BIN = process.env.PG_DUMP_BIN ?? "pg_dump";
const cli = path.resolve(import.meta.dirname, "..", "src", "cli.ts");

let tmp: string;
let oldDir: string;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pos-restore-"));
  // 접속 방식을 바꾸기 전(010)의 구조.
  oldDir = path.join(tmp, "010");
  fs.mkdirSync(oldDir);
  for (const m of listMigrations().filter((m) => m.version <= "010")) fs.copyFileSync(m.file, path.join(oldDir, path.basename(m.file)));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function withDb(fn: (db: Awaited<ReturnType<typeof createTestDb>>) => Promise<void>, dir?: string) {
  const db = await createTestDb("", dir);
  try {
    await fn(db);
  } finally {
    await db.drop();
  }
}

/** 메인 PC, 쓰던 PC 둘, 중지한 PC 하나, 삭제한 PC 하나, 기다리는 링크와 쓴 링크, 열린 세션 둘. */
async function office(pool: Pool): Promise<void> {
  const boss = await createManager(pool, "책임 예시", "482915");
  const q = (sql: string, v: unknown[] = []) => pool.query(sql, v);
  await q(
    `INSERT INTO devices(kind, name, status, public_key, key_id, session_epoch, stopped_by, stopped_at) VALUES
      ('shared', '창고 PC', 'active', 'k', 'a', 0, NULL, NULL), ('shared', '접수 PC', 'active', 'k', 'b', 2, NULL, NULL),
      ('shared', '옛 PC', 'suspended', 'k', 'c', 5, $1, '2026-12-01'), ('shared', '버린 PC', 'deleted', NULL, NULL, 1, $1, '2026-12-01')`,
    [boss],
  );
  await q("INSERT INTO device_invites(kind, name, token_hash, created_by, expires_at, used_at) VALUES ('shared', '새 PC', 't1', $1, '2100-01-01', NULL), ('shared', '창고 PC', 't2', $1, '2100-01-01', '2026-12-01')", [boss]);
  await q("INSERT INTO pin_sessions(token_hash, user_id, device_id) SELECT 's' || id, $1, id FROM devices WHERE name IN ('메인 PC', '창고 PC')", [boss]);
}

const devices = async (pool: Pool) =>
  (await pool.query("SELECT name, status, session_epoch AS epoch, stopped_by IS NOT NULL AS someone FROM devices ORDER BY id")).rows.map((r) => Object.values(r));

function pos(args: string[], url: string, env: Record<string, string> = {}) {
  const envFile = path.join(tmp, `${randomBytes(4).toString("hex")}.env`);
  fs.writeFileSync(envFile, "");
  const r = spawnSync(process.execPath, ["--import", "tsx", cli, ...args], {
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, POS_ENV_FILE: envFile, DATABASE_URL: url, UPDATE_CHECK: "off", TAILSCALE_BIN: path.join(tmp, "없음"), ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

/** 지금 비어 있는 포트. */
async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

describe("백업을 되살린 뒤(pos after-restore)", () => {
  it("메인 PC 말고 모든 PC를 중지하고, 등록 링크와 열린 세션을 끝내고, 기록과 알림을 하나씩 남긴다. 또 해도 된다", () =>
    withDb(async ({ pool }) => {
      await office(pool);
      assert.deepEqual(await afterRestore(pool, NOW), { migrated: [], stopped: 2 });
      assert.deepEqual(await devices(pool), [
        ["메인 PC", "active", 0, false],
        ["창고 PC", "suspended", 1, false],
        ["접수 PC", "suspended", 3, false],
        // 이미 중지한 PC는 누가 중지했는지 그대로 두고, 백업 전에 나간 세션만 못 쓰게 한다.
        ["옛 PC", "suspended", 6, true],
        ["버린 PC", "deleted", 1, true],
      ]);
      assert.deepEqual((await pool.query("SELECT token_hash, cancelled_at IS NOT NULL AS off FROM device_invites ORDER BY id")).rows, [
        { token_hash: "t1", off: true },
        { token_hash: "t2", off: false },
      ]);
      assert.deepEqual((await pool.query("SELECT end_reason, count(*)::int AS n FROM pin_sessions GROUP BY 1")).rows, [{ end_reason: "access_changed", n: 2 }]);
      const logs = async () => (await pool.query("SELECT actor, data FROM audit_logs WHERE type = 'db_restored' ORDER BY id")).rows;
      const open = async () => (await pool.query("SELECT detail, user_id FROM notifications WHERE kind = 'db_restored' AND resolved_at IS NULL")).rows;
      assert.deepEqual(await logs(), [{ actor: null, data: { devices: 2 } }]);
      assert.deepEqual(await open(), [{ detail: { devices: 2 }, user_id: null }]);
      assert.deepEqual(await afterRestore(pool, NOW), { migrated: [], stopped: 0 });
      assert.deepEqual([(await logs()).length, (await open()).length], [2, 1]);
      // PIN과 직원은 그대로다. 그만둔 사람은 책임자가 알림을 보고 지운다.
      assert.equal(await managerHint(pool), null);
    }));

  it("업데이트 전(옛 구조) 백업을 문서의 순서대로 되살려도 앱이 켜지는 구조가 된다", () =>
    withDb(async (old) => {
      await old.pool.query("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ('boss@example.com', '책임자', 'manager', 'active')");
      const dump = path.join(tmp, "old.dump");
      const run = (bin: string, args: string[]) => {
        const r = spawnSync(path.join(path.dirname(PG_BIN), bin), args, { encoding: "utf8" });
        assert.equal(r.status, 0, r.stderr);
      };
      run("pg_dump", ["--format=custom", "-f", dump, old.url]);
      await withDb(async (now) => {
        await now.pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
        run("pg_restore", ["--single-transaction", "--exit-on-error", "--no-owner", "-d", now.url, dump]);
        const port = String(await freePort());
        // 구조를 맞추기 전에는 켜지지 않는다.
        const early = pos(["start"], now.url, { PORT: port });
        assert.equal(early.code, 1);
        assert.match(early.err, /pos migrate를 먼저/);
        const r = pos(["after-restore"], now.url, { PORT: port });
        assert.equal(r.code, 0, r.err);
        assert.match(r.out, /011/);
        assert.match(r.out, /재연결.*그만둔 사람을 다시 지워/);
        // 옛 구조의 책임자는 PIN이 없다.
        assert.match(r.out, /pos reset-pin/);
        assert.deepEqual(await pendingMigrations(now.pool), []);
        assert.equal((await now.pool.query("SELECT 1 FROM notifications WHERE kind = 'db_restored' AND resolved_at IS NULL")).rows.length, 1);
      });
    }, oldDir));

  it("앱이 돌고 있거나 더 새 버전의 DB면 아무것도 바꾸지 않고 실패로 끝난다", () =>
    withDb(async ({ pool, url }) => {
      await office(pool);
      const was = await devices(pool);
      const app = net.createServer();
      await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
      try {
        const r = pos(["after-restore"], url, { PORT: String((app.address() as AddressInfo).port) });
        assert.equal(r.code, 1);
        assert.match(r.err, /Stop-Service FoodBankPOS/);
      } finally {
        await new Promise((r) => app.close(r));
      }
      await pool.query("INSERT INTO schema_migrations(version, name) VALUES ('998', '998_future.sql')");
      const r = pos(["after-restore"], url, { PORT: String(await freePort()) });
      assert.equal(r.code, 1);
      assert.match(r.err, /더 새 버전/);
      assert.deepEqual(await devices(pool), was);
    }));
});

describe("DB 구조와 버전", () => {
  it("이 프로그램이 모르는 더 새 변경이 있으면 앱을 켜지 않는다", () =>
    withDb(async ({ pool, url }) => {
      assert.equal(await newerDbProblem(pool), null);
      await pool.query("INSERT INTO schema_migrations(version, name) VALUES ('998', '998_future.sql')");
      assert.match((await newerDbProblem(pool))!, /998.*새 버전 설치 파일/);
      const r = pos(["start"], url, { PORT: String(await freePort()) });
      assert.equal(r.code, 1);
      assert.match(r.err, /더 새 버전의 FoodBank POS/);
    }));

  it("pos migrate는 들어올 수 있는 책임자가 없으면 할 일을 알린다", () =>
    withDb(async ({ pool, url }) => {
      assert.match((await managerHint(pool))!, /pos create-manager/);
      const id = await createManager(pool, "책임 예시", null);
      const r = pos(["migrate"], url);
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /PIN이 있는 책임자가 없어요. pos reset-pin/);
      await resetManagerPin(pool, id);
      assert.doesNotMatch(pos(["migrate"], url).out, /reset-pin/);
    }));

  it("옛 구조(010)의 PC에 새 버전을 다시 깔면(repair) 백업하고 구조를 맞춘 뒤 앱이 켜진다", () =>
    withDb(async ({ pool, url }) => {
      await pool.query("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ('boss@example.com', '책임자', 'manager', 'active')");
      const pc = fs.mkdtempSync(path.join(tmp, "pc-"));
      const backups = path.join(pc, "backups");
      const g = exeInstall(path.join(pc, "Program Files", "FoodBankPOS"));
      for (const f of [path.join(g.pgBin, "pg_ctl.exe"), g.node, g.cli, path.join(g.winswDir, "WinSW.exe"), path.join(pc, "pgdata", "PG_VERSION")]) {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, "fake");
      }
      fs.writeFileSync(path.join(pc, "pos.env"), `DATABASE_URL=${url}\nBACKUP_DIR=${backups}\nBACKUP_PASSWORD=fake-backup-pw\nPG_DUMP_BIN=${PG_BIN}\n`);
      const status = path.join(pc, "status.txt");
      const deps: InstallerDeps = {
        // Windows 명령은 모두 되는 것으로. DB와 백업만 진짜다.
        run: async (_cmd, args) => ({ code: 0, stdout: args.at(-1)?.includes("IsInRole") ? "True" : "", stderr: "" }),
        platform: "win32",
        env: { POS_DATA_DIR: pc },
        install: g,
        findTailscale: () => null,
        exec: () => async () => ({ code: 127, stdout: "", stderr: "" }),
        sleep: async () => undefined,
        now: () => NOW,
        portInUse: async () => false,
        provision: async () => assert.fail("다시 설치는 DB를 새로 만들지 않는다"),
        takeTurn: () => () => undefined,
        openDb: openAppDb,
        // 앱은 적용할 구조 변경이 없을 때만 켜진다(pos start).
        waitForHealth: async () => (await pendingMigrations(pool)).length === 0,
        answers: async () => false,
        desktop: path.join(pc, "Desktop"),
      };
      const repair = async () => ({ code: await runInstaller(["repair", "--status", status], deps), text: fs.readFileSync(status, "utf8") });
      const stopped = await repair();
      assert.equal(stopped.code, 1);
      assert.match(stopped.text, /error=구조를 바꾸기 전에 백업하지 못해 멈췄어요/);
      assert.equal((await pendingMigrations(pool))[0]!.version, "011");

      fs.mkdirSync(backups);
      const done = await repair();
      assert.equal(done.code, 0, done.text);
      assert.match(done.text, /open=yes/);
      assert.match(done.text, /left=.*pos reset-pin/);
      assert.deepEqual(await pendingMigrations(pool), []);
      assert.equal(fs.readdirSync(backups).filter((f) => /^foodbank-pos-update-.*\.posbak$/.test(f)).length, 1);
    }, oldDir));

  it("구조를 바꾸기 전의 백업: 받을 것이 있을 때만, 되살릴 수 있게 받는다", () =>
    withDb(async ({ pool, url }) => {
      const app = openAppDb(url);
      const env = { DATABASE_URL: url, BACKUP_DIR: path.join(tmp, "없는 폴더"), BACKUP_PASSWORD: "fake-backup-pw", PG_DUMP_BIN: PG_BIN };
      try {
        assert.equal(await app.newer(), null);
        // 아직 직원이 없으면(처음 설정이 끊김) 받을 것이 없다.
        assert.equal(await app.backupBeforeMigrate({ ...env, BACKUP_DIR: "" }), "none");
        await pool.query("INSERT INTO users(tailscale_login, display_name, role, status) VALUES ('boss@example.com', '책임자', 'manager', 'active')");
        assert.match(((await app.backupBeforeMigrate({ ...env, BACKUP_DIR: "" })) as { problem: string }).problem, /BACKUP_DIR/);
        assert.match(((await app.backupBeforeMigrate(env)) as { problem: string }).problem, /백업 폴더를 찾지 못했어요/);
        assert.deepEqual((await pendingMigrations(pool)).map((m) => m.version), LATEST.filter((v) => v > "010"));
        const dir = fs.mkdtempSync(path.join(tmp, "b-"));
        const b = (await app.backupBeforeMigrate({ ...env, BACKUP_DIR: dir })) as { file: string };
        assert.match(path.basename(b.file), /^foodbank-pos-update-\d{8}-\d{4}\.posbak$/);
        // 앱 DB의 표가 정말 들어 있다.
        const restored = path.join(dir, "restored.dump");
        await pipeline(fs.createReadStream(b.file), createDecryptor(env.BACKUP_PASSWORD), fs.createWriteStream(restored));
        assert.match(spawnSync("pg_restore", ["--list", restored], { encoding: "utf8" }).stdout, /TABLE DATA public users/);
        assert.deepEqual(await app.migrate(), LATEST.filter((v) => v > "010"));
        assert.equal(await app.backupBeforeMigrate(env), "none");
        assert.deepEqual(await app.managers(), [{ id: 1, name: "책임자", hasPin: false, locked: false }]);
        assert.deepEqual(await migrate(pool), []);
      } finally {
        await app.close();
      }
    }, oldDir));
});

describe("메인 PC 전용 포트의 [::1] 자리", () => {
  it("IPv6가 없으면 조용히, 남이 쓰고 있으면 알린다", async () => {
    const fail = (code: string) => () => Promise.reject(Object.assign(new Error(code), { code }));
    for (const code of ["EADDRNOTAVAIL", "EAFNOSUPPORT"]) assert.deepEqual(await listenIpv6(fail(code)), { state: "none" });
    for (const code of ["EADDRINUSE", "EACCES"]) assert.deepEqual(await listenIpv6(fail(code)), { state: "taken" });
    const server = {} as Server;
    assert.deepEqual(await listenIpv6(async () => server), { state: "opened", server });
  });

  it("알림은 하나만 남기고, 다시 잡으면 닫는다", () =>
    withDb(async ({ pool }) => {
      const open = async () => (await pool.query("SELECT detail FROM notifications WHERE kind = 'local_port_taken' AND resolved_at IS NULL")).rows;
      await syncLocalPortNotice(pool, false, 3000);
      assert.deepEqual(await open(), []);
      await syncLocalPortNotice(pool, true, 3000);
      await syncLocalPortNotice(pool, true, 3000);
      assert.deepEqual(await open(), [{ detail: { port: 3000 } }]);
      await syncLocalPortNotice(pool, false, 3000);
      assert.deepEqual(await open(), []);
    }));
});
