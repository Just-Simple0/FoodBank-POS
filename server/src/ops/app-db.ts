import { runBackup } from "../auto-backup.js";
import { pgDumpSource } from "../backup.js";
import { loadConfig } from "../config.js";
import { createPool } from "../db.js";
import { createManager, listManagers } from "../manager.js";
import { migrate, newerDbProblem, pendingMigrations } from "../migrate.js";
import type { AppDb } from "./installer-steps.js";

/** 설치 마법사의 도우미가 쓰는 앱 DB. 다 쓰면 close. */
export function openAppDb(url: string): AppDb {
  // 쉬는 연결이 끊긴 것은 다음 요청에서 드러난다. 창이 없어 적을 곳도 없다.
  const pool = createPool(url, () => undefined);
  return {
    migrate: () => migrate(pool),
    newer: () => newerDbProblem(pool),
    backupBeforeMigrate: async (env) => {
      if (!(await pendingMigrations(pool)).length) return "none";
      const { rows: made } = await pool.query("SELECT 1 FROM schema_migrations LIMIT 1");
      if (!made.length || !(await pool.query("SELECT 1 FROM users LIMIT 1")).rows.length) return "none";
      const c = loadConfig(env);
      if (!c.backup) return { problem: "설정 파일에 백업 폴더(BACKUP_DIR)가 없어요." };
      const r = await runBackup(pool, pgDumpSource(url, c.pgDumpBin), c.backup, "update", new Date());
      return r.ok ? { file: r.file } : { problem: r.message };
    },
    createManager: (name, pin) => createManager(pool, name, pin),
    managers: () => listManagers(pool),
    close: () => pool.end(),
  };
}
