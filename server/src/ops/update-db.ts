import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { runBackup } from "../auto-backup.js";
import { createDecryptor, pgDumpEnv, type DumpSource } from "../backup.js";
import { withTx, type Pool } from "../db.js";
import { newerDbProblem, pendingMigrations } from "../migrate.js";
import type { DbRestore } from "./update.js";

/**
 * 업데이트가 실패해 이전 버전으로 되돌린 뒤의 DB. 새 버전이 구조를 바꿔 놓았으면 이전 버전은 그 DB를 열지 않으므로(newerDbProblem),
 * 앱을 멈춘 뒤에 받은 업데이트 전 백업으로 되살린다.
 *
 * - 되살리기 전에 새 버전이 바꾼 DB도 백업해 둔다. 그 백업을 받지 못하면 아무것도 바꾸지 않는다.
 * - 지금 표들은 다른 이름(HELD)으로 옮겨 두고 새로 되살린 뒤, 이전 버전이 열 수 있는지 확인하고 나서 지운다. 실패하면 도로 옮긴다.
 *   도중에 PC가 꺼져 옮겨 둔 것이 남아 있으면 먼저 도로 옮기고 처음부터 다시 한다.
 */
const HELD = "pos_before_restore";

export interface UpdateDbDeps {
  pool: Pool;
  dump: DumpSource;
  target: { dir: string; password: string };
  databaseUrl: string;
  pgRestoreBin: string;
  now: () => Date;
  migrationsDir?: string;
}

/** 옮겨 둔 표들을 도로 놓는다(남아 있을 때만). */
async function putBack(pool: Pool): Promise<void> {
  await withTx(pool, async (c) => {
    if (!(await c.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [HELD])).rows.length) return;
    await c.query("DROP SCHEMA IF EXISTS public CASCADE");
    await c.query(`ALTER SCHEMA ${HELD} RENAME TO public`);
  });
}

/** 암호화한 백업을 풀면서 바로 pg_restore에 넣는다. 풀어 낸 고객 정보를 디스크에 쓰지 않는다. */
async function restoreFrom(file: string, d: UpdateDbDeps): Promise<void> {
  const env = pgDumpEnv(d.databaseUrl);
  const child = spawn(d.pgRestoreBin, ["--single-transaction", "--exit-on-error", "--no-owner", "--no-password", "--dbname", env.PGDATABASE ?? ""], {
    env,
    stdio: ["pipe", "ignore", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  child.stderr.on("data", (b: Buffer) => {
    if (stderr.length < 4000) stderr += b.toString("utf8");
  });
  const done = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`pg_restore가 실패했어요(${code}): ${stderr.trim().slice(-500)}`))));
  });
  done.catch(() => undefined);
  // pg_restore가 먼저 끝나 통로가 끊긴 것보다 pg_restore가 말한 까닭이 먼저다.
  const fed = pipeline(fs.createReadStream(file), createDecryptor(d.target.password), child.stdin).then(
    () => null,
    (e: Error) => {
      child.kill();
      return e;
    },
  );
  await done;
  const e = await fed;
  if (e) throw e;
}

export async function restoreIfNewer(backupFile: string, d: UpdateDbDeps): Promise<DbRestore> {
  try {
    await putBack(d.pool);
    if (!(await newerDbProblem(d.pool, d.migrationsDir))) return { state: "same" };
    const kept = await runBackup(d.pool, d.dump, d.target, "update", d.now());
    if (!kept.ok) return { state: "failed", message: `새 버전이 바꾼 DB를 먼저 백업하지 못했어요: ${kept.message}` };
    await withTx(d.pool, async (c) => {
      await c.query(`ALTER SCHEMA public RENAME TO ${HELD}`);
      await c.query("CREATE SCHEMA public");
    });
    try {
      await restoreFrom(backupFile, d);
      const newer = await newerDbProblem(d.pool, d.migrationsDir);
      if (newer) throw new Error(newer);
      if ((await pendingMigrations(d.pool, d.migrationsDir)).length) throw new Error("되살린 DB의 구조가 이전 버전과 달라요.");
      await d.pool.query(`DROP SCHEMA ${HELD} CASCADE`);
    } catch (err) {
      await putBack(d.pool);
      throw err;
    }
    return { state: "restored", kept: path.basename(kept.file) };
  } catch (err) {
    return { state: "failed", message: err instanceof Error ? err.message : String(err) };
  }
}
