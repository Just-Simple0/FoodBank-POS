import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import pg from "pg";
import {
  autoBackupFileName,
  autoBackupStatus,
  backupTime,
  checkOldBackups,
  nextBackup,
  nightlyDue,
  nightlyToPrune,
  owedSlot,
  pruneNightlyBackups,
  runBackup,
  startBackupSchedule,
} from "../src/auto-backup.js";
import { createDecryptor, DumpFailedError, DumpUnavailableError, pgDumpSource, type DumpRun, type DumpSource } from "../src/backup.js";
import type { Pool } from "../src/db.js";
import { provisionDatabase } from "../src/ops/setup.js";
import { createTestDb } from "./helpers/db.js";

/** 자동 백업·백업 기록·알림. pg_dump는 가짜(예시 바이트)로 바꾼다. */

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
  await pool.query("TRUNCATE backup_runs, backup_time, notifications RESTART IDENTITY CASCADE");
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
    // 수동·업데이트 백업은 자동 백업을 대신하지 않는다.
    await runBackup(pool, fakeDump([Buffer.from("x")]), { dir, password: PASSWORD }, "manual", at("2026-12-17T17:01:00Z"));
    assert.equal(await nightlyDue(pool, at("2026-12-17T17:30:00Z"), 120), true);
  });

  it("앱이 지우지 않는 3년 지난 백업 알림: 개수에 맞추고 0이면 닫으며, 파일은 지우지 않는다", async () => {
    const now = at("2026-12-17T03:00:00Z");
    fs.writeFileSync(path.join(dir, "foodbank-pos-manual-20231201-0200.posbak"), "a");
    fs.writeFileSync(path.join(dir, "foodbank-pos-update-20231210-1000.posbak"), "b");
    fs.writeFileSync(path.join(dir, "foodbank-pos-nightly-20261216-0200.posbak"), "c");
    assert.equal(await checkOldBackups(pool, dir, now), 2);
    let n = await notices("old_backups");
    assert.equal(n.length, 1);
    assert.equal(n[0]!.detail.count, 2);
    assert.equal(fs.readdirSync(dir).length, 3);

    fs.rmSync(path.join(dir, "foodbank-pos-manual-20231201-0200.posbak"));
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

/** 한국 시간 "12-17 17:10"의 시각. */
const kst = (s: string) => new Date(`2026-${s.replace(" ", "T")}:00+09:00`);
const min = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

describe("시각을 바꾼 날(#106)", () => {
  /** 10분마다 확인하는 것을 흉내 내, 백업한 때를 돌려준다. events는 시각 바꾸기, off는 메인 PC가 꺼져 있던 때. */
  function run(from: string, to: string, first: string, events: [string, string][], opts: { off?: [string, string]; fail?: string[] } = {}): string[] {
    let time = { at: min(first), changedAt: null as Date | null };
    const done: { last: Date | null; lastOk: Date | null } = { last: null, lastOk: null };
    const out: string[] = [];
    const left = [...events];
    for (let t = kst(from).getTime(); t <= kst(to).getTime(); t += 10 * 60_000) {
      const now = new Date(t);
      while (left[0] && kst(left[0][0]) <= now) {
        const [when, hhmm] = left.shift()!;
        time = { at: min(hhmm), changedAt: kst(when) };
      }
      if (opts.off && now >= kst(opts.off[0]) && now < kst(opts.off[1])) continue;
      if (!owedSlot(now, time, done)) continue;
      const label = new Date(t + 9 * 3_600_000).toISOString().slice(5, 16).replace("T", " ");
      out.push(label);
      done.last = now;
      if (!opts.fail?.includes(label)) done.lastOk = now;
    }
    return out;
  }

  it("바꾸지 않으면 날마다 한 번, 꺼져 있었으면 켠 뒤 한 번", () => {
    assert.deepEqual(run("12-14 17:05", "12-17 23:55", "17:10", []), ["12-14 17:05", "12-14 17:15", "12-15 17:15", "12-16 17:15", "12-17 17:15"]);
    // 밤새 꺼져 있다가 아침에 따라잡은 것은 그날 예정을 대신하지 않는다.
    assert.deepEqual(run("12-14 17:15", "12-16 23:55", "17:10", [], { off: ["12-15 12:05", "12-16 09:05"] }), ["12-14 17:15", "12-16 09:05", "12-16 17:15"]);
  });

  it("오늘 것을 한 뒤 늦은 시각으로: 반나절 넘게 떨어져 있으면 오늘 새 시각에도 하고, 가까우면 내일부터", () => {
    assert.deepEqual(run("12-15 02:00", "12-17 23:50", "02:00", [["12-16 10:00", "17:10"]]), ["12-15 02:00", "12-16 02:00", "12-16 17:10", "12-17 17:10"]);
    assert.deepEqual(run("12-15 17:10", "12-17 23:50", "17:10", [["12-16 17:20", "17:30"]]), ["12-15 17:10", "12-16 17:10", "12-17 17:30"]);
  });

  it("이미 지난 이른 시각으로: 오늘 것이 아직 없으면 바로 한 번, 있으면 내일부터", () => {
    assert.deepEqual(run("12-15 17:10", "12-17 23:50", "17:10", [["12-16 10:00", "09:00"]]), ["12-15 17:10", "12-16 10:00", "12-17 09:00"]);
    assert.deepEqual(run("12-15 17:10", "12-17 23:50", "17:10", [["12-16 18:00", "17:30"]]), ["12-15 17:10", "12-16 17:10", "12-17 17:30"]);
    assert.deepEqual(run("12-15 17:10", "12-17 23:50", "17:10", [["12-16 18:00", "16:30"]]), ["12-15 17:10", "12-16 17:10", "12-17 16:30"]);
  });

  it("자정을 넘겨 옮겨도 빠지는 날이 없다", () => {
    assert.deepEqual(run("12-15 23:50", "12-18 23:55", "23:50", [["12-16 10:00", "00:10"]]), ["12-15 23:50", "12-16 10:00", "12-17 00:10", "12-18 00:10"]);
    assert.deepEqual(run("12-15 00:10", "12-17 23:55", "00:10", [["12-16 10:00", "23:50"]]), ["12-15 00:10", "12-16 00:10", "12-16 23:50", "12-17 23:50"]);
  });

  it("하루에 여러 번 바꿔도 되풀이하지 않고, 다음 날부터 마지막 시각에", () => {
    const many: [string, string][] = [["12-16 17:20", "17:30"], ["12-16 17:40", "18:00"], ["12-16 18:10", "17:50"], ["12-16 18:20", "19:00"]];
    assert.deepEqual(run("12-15 17:10", "12-18 23:50", "17:10", many), ["12-15 17:10", "12-16 17:10", "12-17 19:00", "12-18 19:00"]);
  });

  it("오늘 것이 실패했으면 바꾼 시각에 다시 한다", () => {
    assert.deepEqual(run("12-15 17:10", "12-17 23:50", "17:10", [["12-16 17:20", "17:30"]], { fail: ["12-16 17:10"] }), ["12-15 17:10", "12-16 17:10", "12-16 17:30", "12-17 17:30"]);
  });

  it("어느 시각에서 어느 시각으로 언제 바꿔도 날마다 한 번은 하고, 하루에 두 번을 넘지 않으며, 36시간 넘게 비지 않는다", () => {
    const hours = ["00:10", "02:00", "09:00", "12:00", "17:10", "23:50"];
    for (const from of hours)
      for (const to of hours)
        for (const when of ["00:00", "00:30", "08:00", "13:00", "17:20", "23:40"]) {
          if (from === to) continue;
          const runs = run("12-13 00:00", "12-19 23:50", from, [[`12-16 ${when}`, to]]);
          const note = `${from} → ${to} (${when}): ${runs.join(", ")}`;
          for (const day of ["12-14", "12-15", "12-16", "12-17", "12-18", "12-19"]) {
            const n = runs.filter((r) => r.startsWith(day)).length;
            assert.ok(n === 1 || (n === 2 && day === "12-16"), `${day}에 ${n}번. ${note}`);
          }
          for (let i = 1; i < runs.length; i++) assert.ok(kst(runs[i]!).getTime() - kst(runs[i - 1]!).getTime() <= 36 * 3_600_000, note);
        }
  });

  it("다음 백업이 언제인지: 밀린 것이 있으면 곧(null), 가까운 것을 건너뛰면 내일", () => {
    const ok = (s: string) => ({ last: kst(s), lastOk: kst(s) });
    const next = (now: string, hhmm: string, last: string) => nextBackup(kst(now), { at: min(hhmm), changedAt: kst(now) }, ok(last))?.toISOString() ?? null;
    assert.equal(next("12-16 10:00", "17:10", "12-16 02:00"), kst("12-16 17:10").toISOString());
    assert.equal(next("12-16 17:20", "17:30", "12-16 17:12"), kst("12-17 17:30").toISOString());
    assert.equal(next("12-16 10:00", "09:00", "12-15 17:12"), null);
  });
});

describe("화면에서 정한 시각과 마지막 결과(#106)", () => {
  const set = (hhmm: string, changedAt: Date) =>
    pool.query("INSERT INTO backup_time(at_minute, changed_at) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET at_minute = $1, changed_at = $2", [min(hhmm), changedAt]);
  const add = (startedAt: Date, ok: boolean | null, extra: { size?: number; reason?: string; kind?: string } = {}) =>
    pool.query("INSERT INTO backup_runs(kind, started_at, finished_at, ok, size, reason) VALUES ($1, $2, $3, $4, $5, $6)", [
      extra.kind ?? "nightly",
      startedAt,
      ok === null ? null : startedAt,
      ok,
      extra.size ?? null,
      extra.reason ?? null,
    ]);

  it("화면에서 정하기 전에는 pos.env의 시각, 정한 뒤에는 그 시각", async () => {
    assert.deepEqual(await backupTime(pool, 120), { at: 120, changedAt: null });
    await set("17:10", kst("12-16 10:00"));
    assert.deepEqual(await backupTime(pool, 120), { at: 1030, changedAt: kst("12-16 10:00") });
    await add(kst("12-16 02:05"), true);
    assert.equal(await nightlyDue(pool, kst("12-16 17:09"), 120), false);
    assert.equal(await nightlyDue(pool, kst("12-16 17:10"), 120), true);
    await assert.rejects(pool.query("UPDATE backup_time SET at_minute = 1440"), /check/);
    await assert.rejects(pool.query("INSERT INTO backup_time(id, at_minute, changed_at) VALUES (false, 1, now())"), /check/);
  });

  it("다시 켜지 않아도 다음 확인부터 새 시각을 쓰고, DB가 잠깐 안 돼도 이어 간다", async () => {
    await add(kst("12-16 02:05"), true);
    let now = kst("12-16 10:00");
    let down = false;
    const flaky = new Proxy(pool, {
      get: (t, k) => (k === "query" && down ? () => Promise.reject(new Error("DB 쉼(예시)")) : Reflect.get(t, k, t)),
    });
    const logs: string[] = [];
    const s = startBackupSchedule({ pool: flaky, dump: fakeDump([Buffer.from("예시")]), target: { dir, password: PASSWORD }, at: 120, log: (m) => logs.push(m), firstMs: 5, everyMs: 20, now: () => now });
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(ok(), logs.join("\n"));
    };
    try {
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(logs.length, 0);
      down = true;
      await until(() => logs.some((l) => /확인 실패/.test(l)));
      await set("17:10", now);
      now = kst("12-16 17:11");
      assert.ok(!logs.some((l) => /완료/.test(l)));
      down = false;
      await until(() => logs.some((l) => /완료/.test(l)));
      await new Promise((r) => setTimeout(r, 100));
    } finally {
      await s.stop();
    }
    assert.equal(logs.filter((l) => /완료/.test(l)).length, 1);
    assert.ok(logs.some((l) => l.includes("foodbank-pos-nightly-20261216-1711.posbak")));
  });

  it("됐을 때·실패·기록 없음. 끝나지 않은 시도와 다른 백업은 보지 않는다", async () => {
    const now = kst("12-16 18:00");
    const none = { at: "17:10", last: null, fail: null, missed: null };
    assert.deepEqual(await autoBackupStatus(pool, now, undefined), { ...none, at: null, state: "off" });
    assert.deepEqual(await autoBackupStatus(pool, now, 1030), { ...none, state: "none" });
    await add(kst("12-15 17:12"), true, { size: 100 });
    await add(kst("12-16 17:12"), true, { size: 200 });
    await add(kst("12-16 17:50"), null);
    await add(kst("12-16 17:55"), true, { kind: "update", size: 5 });
    const last = { at: kst("12-16 17:12").toISOString(), size: 200 };
    assert.deepEqual(await autoBackupStatus(pool, now, 1030), { ...none, state: "ok", last });
    await add(kst("12-17 17:12"), false, { reason: "folder_missing" });
    assert.deepEqual(await autoBackupStatus(pool, kst("12-17 18:00"), 1030), {
      ...none,
      state: "failed",
      last,
      fail: { at: kst("12-17 17:12").toISOString(), reason: "folder_missing" },
    });
  });

  it("놓친 것은 예정 시각에서 30분이 지나야 말한다. 실패한 다음 날 놓쳐도 마지막으로 된 것을 댄다", async () => {
    await add(kst("12-14 17:12"), true, { size: 100 });
    await add(kst("12-15 17:12"), false, { reason: "folder_missing" });
    const state = async (now: string) => {
      const s = await autoBackupStatus(pool, kst(now), 1030);
      return [s.state, s.missed, s.last?.at];
    };
    const ok = kst("12-14 17:12").toISOString();
    assert.deepEqual(await state("12-16 17:39"), ["failed", null, ok]);
    assert.deepEqual(await state("12-16 17:40"), ["missed", kst("12-16 17:10").toISOString(), ok]);
    // 아침에 켜면 어제 것을 놓쳤다고 한다.
    assert.deepEqual(await state("12-17 09:00"), ["missed", kst("12-16 17:10").toISOString(), ok]);
  });

  it("한 번도 백업하지 못했으면, 설치한 뒤로 30분이 지나야 놓쳤다고 한다", async () => {
    const was = (await pool.query<{ version: string; applied_at: Date }>("SELECT version, applied_at FROM schema_migrations")).rows;
    const state = async (now: string) => (await autoBackupStatus(pool, kst(now), 1030)).state;
    try {
      await pool.query("UPDATE schema_migrations SET applied_at = $1", [kst("12-16 10:00")]);
      assert.deepEqual([await state("12-16 10:29"), await state("12-16 10:30")], ["none", "missed"]);
      assert.deepEqual([await state("12-16 17:30"), await state("12-16 17:40")], ["none", "missed"]);
    } finally {
      for (const m of was) await pool.query("UPDATE schema_migrations SET applied_at = $2 WHERE version = $1", [m.version, m.applied_at]);
    }
  });

  it("이미 지난 시각으로 막 바꿨을 때는 다음 확인을 기다리는 동안 놓쳤다고 하지 않는다", async () => {
    await add(kst("12-15 17:12"), true, { size: 100 });
    await set("09:00", kst("12-16 10:00"));
    assert.equal((await autoBackupStatus(pool, kst("12-16 10:05"), 120)).state, "ok");
    assert.equal((await autoBackupStatus(pool, kst("12-16 10:30"), 120)).state, "missed");
  });

  it("하는 중은 정말 돌고 있을 때만. 도중에 꺼져 남은 기록은 하는 중이 아니다", async () => {
    const now = kst("12-16 17:12");
    await add(kst("12-15 17:12"), true, { size: 100 });
    await add(now, null);
    assert.equal((await autoBackupStatus(pool, now, 1030)).state, "ok");
    let release = () => undefined as void;
    const hold = new Promise<void>((r) => (release = r));
    const p = runBackup(pool, fakeDump([Buffer.from("x")], "ok", { hold }), { dir, password: PASSWORD }, "nightly", now);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await autoBackupStatus(pool, now, 1030)).state, "running");
    release();
    assert.ok((await p).ok);
    assert.equal((await autoBackupStatus(pool, now, 1030)).state, "ok");
    // 직접 받는 백업은 자동 백업이 도는 것이 아니다.
    const hold2 = new Promise<void>((r) => (release = r));
    const m = runBackup(pool, fakeDump([Buffer.from("x")], "ok", { hold: hold2 }), { dir, password: PASSWORD }, "manual", now);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal((await autoBackupStatus(pool, now, 1030)).state, "ok");
    release();
    await m;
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

describe("오래된 자동 백업 정리", () => {
  const DAY = 86_400_000;
  /** 마지막 날부터 거꾸로 하루 하나씩. */
  const nights = (last: string, count: number) => Array.from({ length: count }, (_, i) => autoBackupFileName("nightly", new Date(at(last).getTime() - i * DAY)));
  const left = (names: string[], latest = names[0]!) => {
    const gone = new Set(nightlyToPrune(names, latest));
    return names.filter((n) => !gone.has(n));
  };

  it("최근 30일 치는 모두, 그 전은 열두 달까지 달마다 마지막 하나", () => {
    const all = nights("2026-12-28T17:00:00Z", 1100);
    const kept = left(all);
    assert.deepEqual(kept.slice(0, 30), all.slice(0, 30));
    assert.equal(kept[29], "foodbank-pos-nightly-20261130-0200.posbak");
    assert.deepEqual(
      kept.slice(30).map((n) => /(\d{8})/.exec(n)![1]),
      ["20261129", "20261031", "20260930", "20260831", "20260731", "20260630", "20260531", "20260430", "20260331", "20260228", "20260131", "20251231"],
    );
  });

  it("날마다 지워 가도 달마다 하나씩 남는다", () => {
    let files: string[] = [];
    for (let i = 0; i < 800; i++) {
      const name = autoBackupFileName("nightly", new Date(at("2025-01-01T17:00:00Z").getTime() + i * DAY));
      files = left([name, ...files]);
      assert.ok(files.length <= 42);
    }
    assert.equal(files.length, 42);
    assert.equal(new Set(files.slice(30).map((n) => /(\d{6})\d\d-/.exec(n)![1])).size, 12);
  });

  it("같은 날과 같은 분에 받은 것도 그날 치로 함께 둔다", () => {
    const day = ["foodbank-pos-nightly-20261229-0200.posbak", "foodbank-pos-nightly-20261229-0200-2.posbak", "foodbank-pos-nightly-20261229-1130.posbak"];
    const older = nights("2026-12-27T17:00:00Z", 60);
    const kept = left([...day, ...older], day[2]);
    assert.equal(kept.length, 3 + 29 + 2);
    // 한 달에 하나 남길 때는 같은 분이면 순번이 큰 것.
    const month = ["foodbank-pos-nightly-20261031-0200.posbak", "foodbank-pos-nightly-20261031-0200-10.posbak", "foodbank-pos-nightly-20261031-0200-9.posbak"];
    const recent = nights("2026-12-28T17:00:00Z", 30);
    assert.deepEqual(left([...recent, ...month]).slice(30), ["foodbank-pos-nightly-20261031-0200-10.posbak"]);
  });

  it("오래 꺼져 있었거나 시계가 앞으로 틀어져도 남는 양은 줄지 않는다", () => {
    const old = nights("2026-06-30T17:00:00Z", 400);
    const kept = left([autoBackupFileName("nightly", at("2039-01-01T17:00:00Z")), ...old]);
    assert.equal(kept.length, 30 + 12);
    assert.deepEqual(kept.slice(1, 30), old.slice(0, 29));
  });

  it("시계가 뒤로 틀어졌으면 뒤의 때가 적힌 백업을 세지도 지우지도 않는다", () => {
    const real = nights("2026-12-28T17:00:00Z", 400);
    assert.deepEqual(nightlyToPrune(["foodbank-pos-nightly-20200101-0200.posbak", ...real], "foodbank-pos-nightly-20200101-0200.posbak"), []);
    // 앞으로 틀어졌던 때의 파일이 남아 있어도 바로잡은 뒤의 정리는 그대로 된다.
    const ahead = "foodbank-pos-nightly-20390101-0200.posbak";
    const kept = left([ahead, ...real], real[0]);
    assert.equal(kept[0], ahead);
    assert.equal(kept.length, 1 + 30 + 12);
  });

  it("이름이 정확히 맞는 자동 백업만 고르고, 방금 만든 파일이 없으면 아무것도 고르지 않는다", () => {
    const all = nights("2026-12-28T17:00:00Z", 500);
    const others = [
      "foodbank-pos-update-20200101-0200.posbak",
      "foodbank-pos-manual-20200101-0200.posbak",
      "foodbank-pos-backup-20200101-0200.posbak",
      "foodbank-pos-nightly-20200101-0200.posbak.part",
      "foodbank-pos-nightly-20200101-0200 (1).posbak",
      "foodbank-pos-nightly-20200101-0200-1.posbak",
      "foodbank-pos-nightly-20201301-0200.posbak",
      "foodbank-pos-nightly-20200230-0200.posbak",
      "복사 foodbank-pos-nightly-20200101-0200.posbak",
      "방문기록.xlsx",
    ];
    const gone = nightlyToPrune([...others, ...all], all[0]!);
    assert.equal(gone.length, 500 - 42);
    assert.ok(!gone.some((n) => others.includes(n)));
    assert.deepEqual(nightlyToPrune(all.slice(1), all[0]!), []);
    assert.deepEqual(nightlyToPrune(all, "foodbank-pos-manual-20261229-0200.posbak"), []);
  });

  it("지우지 못하면 개수를 알리고, 다음에 다 지우면 알림을 닫는다", async () => {
    const names = nights("2026-12-28T17:00:00Z", 45);
    for (const n of names) fs.writeFileSync(path.join(dir, n), "x");
    const latest = path.join(dir, names[0]!);
    // 같은 이름의 폴더는 백업이 아니다.
    fs.mkdirSync(path.join(dir, "foodbank-pos-nightly-20200101-0200.posbak"));
    const denied = () => {
      throw Object.assign(new Error("no"), { code: "EPERM" });
    };
    const r = await pruneNightlyBackups(pool, latest, denied);
    assert.deepEqual(r, { removed: 0, failed: 14 });
    assert.equal(fs.readdirSync(dir).length, 46);
    let n = await notices("backup_prune_failed");
    assert.deepEqual(n.map((x) => x.detail), [{ count: 14 }]);

    // 방금 만든 파일이 보이지 않는 목록으로는 지우지도, 알림을 닫지도 않는다.
    assert.equal(await pruneNightlyBackups(pool, path.join(dir, "foodbank-pos-nightly-20261230-0200.posbak")), null);
    assert.equal((await notices("backup_prune_failed"))[0]!.resolved_at, null);

    assert.deepEqual(await pruneNightlyBackups(pool, latest), { removed: 14, failed: 0 });
    n = await notices("backup_prune_failed");
    assert.equal(n.length, 1);
    assert.notEqual(n[0]!.resolved_at, null);
    assert.equal(fs.readdirSync(dir).length, 32);

    assert.equal(await pruneNightlyBackups(pool, path.join(dir, "missing", names[0]!)), null);
  });

  it("예약된 백업이 성공한 뒤에만 정리하고, 실패하면 하나도 지우지 않는다", async () => {
    const names = nights("2026-12-27T17:00:00Z", 45);
    for (const n of names) fs.writeFileSync(path.join(dir, n), "x");
    const once = async (dump: DumpSource, now: string) => {
      const logs: string[] = [];
      const s = startBackupSchedule({ pool, dump, target: { dir, password: PASSWORD }, at: 120, log: (m) => logs.push(m), firstMs: 1, everyMs: 60_000, now: () => at(now) });
      for (let i = 0; i < 200 && !logs.length; i++) await new Promise((r) => setTimeout(r, 25));
      await new Promise((r) => setTimeout(r, 100));
      await s.stop();
      return logs;
    };
    assert.match((await once(fakeDump([]), "2026-12-28T17:01:00Z"))[0]!, /실패/);
    assert.equal(fs.readdirSync(dir).length, 45);
    const logs = await once(fakeDump([Buffer.from("x")]), "2026-12-29T17:01:00Z");
    assert.match(logs[1] ?? "", /오래된 자동 백업 15개를 지웠어요/);
    assert.equal(fs.readdirSync(dir).length, 31);
  });
});
