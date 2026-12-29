import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import { checkOldBackups, nightlyDue, runBackup, startBackupSchedule } from "../src/auto-backup.js";
import { createDecryptor, DumpFailedError, DumpUnavailableError, pgDumpSource, type DumpRun, type DumpSource } from "../src/backup.js";
import type { Pool } from "../src/db.js";
import { provisionDatabase } from "../src/ops/setup.js";
import { createTestDb } from "./helpers/db.js";

/** 매일 밤 백업·백업 기록·알림. pg_dump는 가짜(예시 바이트)로 바꾼다. */

const PASSWORD = "example-backup-pw";

function fakeDump(chunks: Buffer[], end: "ok" | Error = "ok", opts: { hold?: Promise<void> } = {}): DumpSource {
  return (): DumpRun => {
    const stdout = new PassThrough();
    let fail: (e: Error) => void = () => undefined;
    let ok: () => void = () => undefined;
    const done = new Promise<void>((res, rej) => {
      ok = res;
      fail = rej;
    });
    let killed = false;
    setImmediate(async () => {
      for (const c of chunks) stdout.write(c);
      if (opts.hold) await opts.hold;
      if (killed) return;
      stdout.end();
      setImmediate(() => (end === "ok" ? ok() : fail(end)));
    });
    return {
      stdout,
      done,
      kill: () => {
        killed = true;
        stdout.destroy();
        fail(new DumpFailedError("멈춤"));
      },
    };
  };
}

async function decrypt(file: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  await pipeline(
    fs.createReadStream(file),
    createDecryptor(PASSWORD),
    new Writable({
      write: (c, _e, cb) => {
        parts.push(c);
        cb();
      },
    }),
  );
  return Buffer.concat(parts);
}

let db: Awaited<ReturnType<typeof createTestDb>>;
let pool: Pool;
let dir: string;

before(async () => {
  db = await createTestDb();
  pool = db.pool;
});
after(async () => {
  await db.drop();
});
beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pos-autobackup-"));
  await pool.query("TRUNCATE backup_runs, notifications RESTART IDENTITY CASCADE");
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const at = (iso: string) => new Date(iso);
const notices = async (kind: string) =>
  (await pool.query<{ detail: Record<string, unknown>; resolved_at: Date | null }>("SELECT detail, resolved_at FROM notifications WHERE kind = $1 ORDER BY id", [kind])).rows;

describe("백업 한 번", () => {
  it("암호화한 파일을 남기고, 다시 풀면 원래 내용, 기록에는 파일 이름만", async () => {
    const data = [Buffer.from("예시 덤프 1\n"), randomBytes(200_000), Buffer.from("끝\n")];
    const r = await runBackup(pool, fakeDump(data), { dir, password: PASSWORD }, "nightly", at("2026-12-16T17:00:00Z"));
    assert.ok(r.ok);
    assert.equal(path.basename(r.file), "foodbank-pos-nightly-20261217-0200.posbak");
    assert.deepEqual(await decrypt(r.file), Buffer.concat(data));
    assert.deepEqual(fs.readdirSync(dir), ["foodbank-pos-nightly-20261217-0200.posbak"]);
    const { rows } = await pool.query("SELECT kind, ok, size, file, reason, finished_at IS NOT NULL AS finished FROM backup_runs");
    assert.deepEqual(rows, [{ kind: "nightly", ok: true, size: r.size, file: "foodbank-pos-nightly-20261217-0200.posbak", reason: null, finished: true }]);
  });

  it("창구의 지난 날 메모는 백업을 뜨기 전에 지운다", async () => {
    await pool.query("INSERT INTO counter_days(day) VALUES ('2026-12-16'), ('2026-12-17')");
    let left: string[] = [];
    const dump: DumpSource = () =>
      fakeDump([Buffer.from("x")], "ok", { hold: pool.query<{ day: string }>("SELECT day FROM counter_days").then((r) => void (left = r.rows.map((x) => x.day))) })();
    assert.ok((await runBackup(pool, dump, { dir, password: PASSWORD }, "nightly", at("2026-12-16T17:00:00Z"))).ok);
    assert.deepEqual(left, ["2026-12-17"]);
  });

  it("폴더가 없으면 만들지 않고 실패로 남기며, 확인하지 않은 실패 알림은 하나로 모은다", async () => {
    const missing = path.join(dir, "unplugged");
    const t = { dir: missing, password: PASSWORD };
    const r1 = await runBackup(pool, fakeDump([Buffer.from("x")]), t, "nightly", at("2026-12-15T17:00:00Z"), { notifyOnFail: true });
    assert.deepEqual(r1.ok ? null : r1.reason, "folder_missing");
    assert.ok(!fs.existsSync(missing));
    await runBackup(pool, fakeDump([Buffer.from("x")]), t, "nightly", at("2026-12-16T17:00:00Z"), { notifyOnFail: true });
    let n = await notices("backup_failed");
    assert.equal(n.length, 1);
    assert.deepEqual(n[0]!.detail, { kind: "nightly", reason: "folder_missing", at: "2026-12-16T17:00:00.000Z", failures: 2 });
    // 내용에 경로를 남기지 않는다.
    assert.ok(!JSON.stringify(n[0]!.detail).includes(missing));

    // 다음 성공은 알림을 닫지 않는다(책임자가 보고 닫는다).
    const ok = await runBackup(pool, fakeDump([Buffer.from("x")]), { dir, password: PASSWORD }, "nightly", at("2026-12-17T17:00:00Z"), { notifyOnFail: true });
    assert.ok(ok.ok);
    n = await notices("backup_failed");
    assert.equal(n.length, 1);
    assert.equal(n[0]!.resolved_at, null);

    // 닫힌 뒤의 실패는 새 알림.
    await pool.query("UPDATE notifications SET resolved_at = now() WHERE kind = 'backup_failed'");
    await runBackup(pool, fakeDump([Buffer.from("x")]), t, "nightly", at("2026-12-18T17:00:00Z"), { notifyOnFail: true });
    n = await notices("backup_failed");
    assert.equal(n.length, 2);
    assert.equal(n[1]!.detail.failures, 1);
  });

  it("작은 DB라 pg_dump가 금방 끝나도 내용이 다 들어간다. 내용이 없으면 실패로 본다", async () => {
    const r = await runBackup(pool, pgDumpSource(db.url), { dir, password: PASSWORD }, "manual", new Date());
    assert.ok(r.ok, r.ok ? "" : r.message);
    assert.ok(r.size > 10_000, String(r.size));
    const empty = await runBackup(pool, fakeDump([]), { dir, password: PASSWORD }, "manual", new Date());
    assert.deepEqual(empty.ok ? null : empty.reason, "verify_failed");
  });

  it("pg_dump가 실패하면 쓰다 만 파일을 남기지 않는다", async () => {
    const r = await runBackup(pool, fakeDump([randomBytes(1000)], new DumpFailedError("pg_dump 실패(예시)")), { dir, password: PASSWORD }, "manual", new Date());
    assert.deepEqual(r.ok ? null : r.reason, "dump_failed");
    assert.deepEqual(fs.readdirSync(dir), []);
    const r2 = await runBackup(pool, fakeDump([], new DumpUnavailableError("pg_dump 없음(예시)")), { dir, password: PASSWORD }, "manual", new Date());
    assert.deepEqual(r2.ok ? null : r2.reason, "dump_unavailable");
    assert.deepEqual(fs.readdirSync(dir), []);
    // 알림을 바라지 않은 수동 백업은 알림을 남기지 않는다.
    assert.equal((await notices("backup_failed")).length, 0);
  });

  it("같은 이름의 파일이 있으면 덮어쓰지 않고 -2, -3을 붙여 저장한다(같은 분의 수동 백업·업데이트 재시도)", async () => {
    const now = at("2026-12-16T17:00:00Z");
    fs.writeFileSync(path.join(dir, "foodbank-pos-manual-20261217-0200.posbak"), "earlier");
    const r1 = await runBackup(pool, fakeDump([Buffer.from("x")]), { dir, password: PASSWORD }, "manual", now);
    const r2 = await runBackup(pool, fakeDump([Buffer.from("y")]), { dir, password: PASSWORD }, "manual", now);
    assert.equal(r1.ok && path.basename(r1.file), "foodbank-pos-manual-20261217-0200-2.posbak");
    assert.equal(r2.ok && path.basename(r2.file), "foodbank-pos-manual-20261217-0200-3.posbak");
    assert.equal(fs.readFileSync(path.join(dir, "foodbank-pos-manual-20261217-0200.posbak"), "utf8"), "earlier");
    assert.deepEqual(fs.readdirSync(dir).sort(), [
      "foodbank-pos-manual-20261217-0200-2.posbak",
      "foodbank-pos-manual-20261217-0200-3.posbak",
      "foodbank-pos-manual-20261217-0200.posbak",
    ]);
  });

  it("이전 실행이 남긴 .part는 지우지 않고 알린다(pg_dump도 띄우지 않음)", async () => {
    const part = path.join(dir, "foodbank-pos-nightly-20261217-0200.posbak.part");
    fs.writeFileSync(part, "left over");
    let started = false;
    const dump = fakeDump([Buffer.from("x")]);
    const r = await runBackup(pool, () => ((started = true), dump()), { dir, password: PASSWORD }, "nightly", at("2026-12-16T17:00:00Z"));
    assert.equal(r.ok ? null : r.reason, "write_failed");
    assert.match(r.ok ? "" : r.message, /\.part/);
    assert.equal(started, false);
    assert.equal(fs.readFileSync(part, "utf8"), "left over");
  });

  it("pg_dump가 멈추면 시간 제한에서 끊고, 쓰다 만 파일을 지우고, 실패로 알리고, 잠금을 푼다", async () => {
    const never = new Promise<void>(() => undefined);
    const r = await runBackup(pool, fakeDump([Buffer.from("x")], "ok", { hold: never }), { dir, password: PASSWORD }, "nightly", at("2026-12-16T17:00:00Z"), {
      notifyOnFail: true,
      limitMs: 200,
    });
    assert.equal(r.ok ? null : r.reason, "timed_out");
    assert.deepEqual(fs.readdirSync(dir), []);
    const { rows } = await pool.query("SELECT ok, reason FROM backup_runs ORDER BY id DESC LIMIT 1");
    assert.deepEqual(rows[0], { ok: false, reason: "timed_out" });
    const n = await pool.query("SELECT detail->>'reason' AS reason FROM notifications WHERE kind = 'backup_failed' AND resolved_at IS NULL");
    assert.equal(n.rows[0]?.reason, "timed_out");
    const next = await runBackup(pool, fakeDump([Buffer.from("y")]), { dir, password: PASSWORD }, "manual", at("2026-12-16T17:05:00Z"));
    assert.equal(next.ok, true);
  });

  it("다른 백업이 돌고 있으면 기다리지 않는다", async () => {
    let release = () => undefined as void;
    const hold = new Promise<void>((r) => (release = r));
    const first = runBackup(pool, fakeDump([Buffer.from("x")], "ok", { hold }), { dir, password: PASSWORD }, "nightly", at("2026-12-16T17:00:00Z"));
    await new Promise((r) => setTimeout(r, 100));
    const second = await runBackup(pool, fakeDump([Buffer.from("y")]), { dir, password: PASSWORD }, "manual", at("2026-12-16T17:01:00Z"));
    assert.deepEqual(second.ok ? null : second.reason, "busy");
    release();
    assert.ok((await first).ok);
  });

  it("그만두면 결과를 비워 둬 다음에 다시 할 때로 친다", async () => {
    const hold = new Promise<void>(() => undefined);
    const ctl = new AbortController();
    const now = at("2026-12-16T17:00:00Z");
    const p = runBackup(pool, fakeDump([randomBytes(1000)], "ok", { hold }), { dir, password: PASSWORD }, "nightly", now, { signal: ctl.signal, notifyOnFail: true });
    await new Promise((r) => setTimeout(r, 100));
    ctl.abort();
    const r = await p;
    assert.deepEqual(r.ok ? null : r.reason, "aborted");
    assert.deepEqual(fs.readdirSync(dir), []);
    const { rows } = await pool.query("SELECT ok, finished_at IS NOT NULL AS finished FROM backup_runs");
    assert.deepEqual(rows, [{ ok: null, finished: true }]);
    assert.equal((await notices("backup_failed")).length, 0);
    assert.equal(await nightlyDue(pool, at("2026-12-16T18:00:00Z"), 120), true);
  });
});

describe("예약", () => {
  it("예정 시각이 지났고 그 뒤 시도가 없을 때만(실패도 시도로 친다)", async () => {
    // 2026-12-17 01:59 KST: 전날 02:00 이후 시도가 없으니 할 때
    assert.equal(await nightlyDue(pool, at("2026-12-16T16:59:00Z"), 120), true);
    await runBackup(pool, fakeDump([Buffer.from("x")]), { dir: path.join(dir, "missing"), password: PASSWORD }, "nightly", at("2026-12-16T17:05:00Z"));
    assert.equal(await nightlyDue(pool, at("2026-12-17T05:00:00Z"), 120), false);
    // 다음 날 02:00 KST가 지나면 다시
    assert.equal(await nightlyDue(pool, at("2026-12-17T17:00:00Z"), 120), true);
    // 수동·업데이트 백업은 밤 백업을 대신하지 않는다.
    await runBackup(pool, fakeDump([Buffer.from("x")]), { dir, password: PASSWORD }, "manual", at("2026-12-17T17:01:00Z"));
    assert.equal(await nightlyDue(pool, at("2026-12-17T17:30:00Z"), 120), true);
  });

  it("3년 지난 자동 백업 파일 알림: 개수에 맞추고 0이면 닫으며, 파일은 지우지 않는다", async () => {
    const now = at("2026-12-17T03:00:00Z");
    fs.writeFileSync(path.join(dir, "foodbank-pos-nightly-20231201-0200.posbak"), "a");
    fs.writeFileSync(path.join(dir, "foodbank-pos-update-20231210-1000.posbak"), "b");
    fs.writeFileSync(path.join(dir, "foodbank-pos-nightly-20261216-0200.posbak"), "c");
    assert.equal(await checkOldBackups(pool, dir, now), 2);
    let n = await notices("old_backups");
    assert.equal(n.length, 1);
    assert.equal(n[0]!.detail.count, 2);
    assert.equal(fs.readdirSync(dir).length, 3);

    fs.rmSync(path.join(dir, "foodbank-pos-nightly-20231201-0200.posbak"));
    assert.equal(await checkOldBackups(pool, dir, now), 1);
    n = await notices("old_backups");
    assert.equal(n.length, 1);
    assert.equal(n[0]!.detail.count, 1);

    fs.rmSync(path.join(dir, "foodbank-pos-update-20231210-1000.posbak"));
    assert.equal(await checkOldBackups(pool, dir, now), 0);
    assert.notEqual((await notices("old_backups"))[0]!.resolved_at, null);

    // 디스크가 빠져 폴더를 못 읽으면 알림을 건드리지 않는다.
    assert.equal(await checkOldBackups(pool, path.join(dir, "missing"), now), null);
  });

  it("켜진 뒤 한 번 따라잡고, 멈추면 도는 백업이 끝날 때까지 기다린다", async () => {
    const logs: string[] = [];
    const s = startBackupSchedule({
      pool,
      dump: fakeDump([Buffer.from("예시")]),
      target: { dir, password: PASSWORD },
      at: 120,
      log: (m) => logs.push(m),
      firstMs: 10,
      everyMs: 60_000,
      now: () => at("2026-12-17T03:00:00Z"),
    });
    for (let i = 0; i < 50 && !logs.length; i++) await new Promise((r) => setTimeout(r, 50));
    await s.stop();
    assert.match(logs[0] ?? "", /자동 백업 완료: foodbank-pos-nightly-20261217-1200\.posbak/);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM backup_runs")).rows[0].n, 1);
  });
});

describe("pos setup의 DB 준비", () => {
  it("앱 계정이 주인인 UTF-8 DB를 만들고, 그 계정으로 마이그레이션까지 된다", async () => {
    const admin = process.env.TEST_DATABASE_URL!;
    const suffix = randomBytes(4).toString("hex");
    const role = `pos_t_${suffix}`;
    const database = `pos_tdb_${suffix}`;
    const password = `Example${randomBytes(8).toString("hex")}`;
    const adminClient = async (sql: string) => {
      const c = new pg.Client({ connectionString: admin });
      await c.connect();
      try {
        return await c.query(sql);
      } finally {
        await c.end();
      }
    };
    try {
      await provisionDatabase(admin, { role, password, database });
      const { rows } = await adminClient(
        `SELECT pg_get_userbyid(datdba) AS owner, pg_encoding_to_char(encoding) AS enc, has_database_privilege('public', datname, 'CONNECT') AS public_connect FROM pg_database WHERE datname = '${database}'`,
      );
      assert.deepEqual(rows, [{ owner: role, enc: "UTF8", public_connect: false }]);

      const u = new URL(admin);
      u.username = role;
      u.password = password;
      u.pathname = `/${database}`;
      const { createPool } = await import("../src/db.js");
      const { migrate } = await import("../src/migrate.js");
      const appPool = createPool(u.toString());
      try {
        await migrate(appPool);
        assert.equal((await appPool.query("SELECT count(*)::int AS n FROM backup_runs")).rows[0].n, 0);
      } finally {
        await appPool.end();
      }

      // 이름·암호에 SQL이 섞이면 거절한다.
      await assert.rejects(provisionDatabase(admin, { role: "x; DROP ROLE postgres", password, database: "y" }));
      await assert.rejects(provisionDatabase(admin, { role: `${role}2`, password: "short'pw", database: `${database}2` }));
    } finally {
      await adminClient(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await adminClient(`DROP ROLE IF EXISTS ${role}`);
    }
  });
});
