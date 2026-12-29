import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, Queryable } from "./db.js";

/** src/와 dist/ 어느 쪽에서 실행해도 server/migrations를 가리킨다. */
export const defaultMigrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "migrations");

// 여러 프로세스가 동시에 마이그레이션하지 않게 잡는 advisory lock 번호(임의 상수).
const LOCK_KEY = 4_270_331;

interface MigrationFile {
  version: string;
  file: string;
}

export function listMigrations(dir = defaultMigrationsDir): MigrationFile[] {
  const list = fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((f) => ({ version: f.slice(0, 3), file: path.join(dir, f) }));
  // 같은 번호가 둘이면 하나만 적용되고 다른 하나는 조용히 건너뛰게 되므로 시작부터 막는다.
  const seen = new Set<string>();
  for (const m of list) {
    if (seen.has(m.version)) throw new Error(`마이그레이션 번호 ${m.version}이 두 파일에 있어요. 번호를 하나씩만 쓰세요.`);
    seen.add(m.version);
  }
  return list;
}

async function ensureTable(pool: Queryable): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    text PRIMARY KEY,
    name       text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
}

async function appliedVersions(pool: Pool): Promise<Set<string>> {
  await ensureTable(pool);
  const { rows } = await pool.query<{ version: string }>("SELECT version FROM schema_migrations");
  return new Set(rows.map((r) => r.version));
}

export async function pendingMigrations(pool: Pool, dir = defaultMigrationsDir): Promise<MigrationFile[]> {
  const done = await appliedVersions(pool);
  return listMigrations(dir).filter((m) => !done.has(m.version));
}

/** DB에 이 프로그램이 모르는 변경이 있으면(더 새 버전이 쓰던 DB) 무엇을 하면 되는지, 없으면 null. 옛 프로그램으로 쓰면 기록이 어긋날 수 있다. */
export async function newerDbProblem(pool: Pool, dir = defaultMigrationsDir): Promise<string | null> {
  const known = new Set(listMigrations(dir).map((m) => m.version));
  const unknown = [...(await appliedVersions(pool))].filter((v) => !known.has(v)).sort();
  if (!unknown.length) return null;
  return `이 DB는 더 새 버전의 FoodBank POS가 쓰던 것이에요(모르는 DB 변경 ${unknown.join(", ")}). 이 버전으로는 열지 않아요. 새 버전 설치 파일로 다시 깔거나, 이 버전에서 받은 백업으로 되살리세요.`;
}

/** 아직 적용하지 않은 파일을 차례로 적용한다. 파일 하나는 한 트랜잭션. 적용한 버전 목록을 돌려준다. */
export async function migrate(pool: Pool, dir = defaultMigrationsDir): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await ensureTable(client);
    const { rows } = await client.query<{ version: string }>("SELECT version FROM schema_migrations");
    const done = new Set(rows.map((r) => r.version));
    for (const m of listMigrations(dir)) {
      if (done.has(m.version)) continue;
      const sql = fs.readFileSync(m.file, "utf8");
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(version, name) VALUES ($1, $2)", [
          m.version,
          path.basename(m.file),
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`마이그레이션 ${path.basename(m.file)} 실패: ${(err as Error).message}`);
      }
      applied.push(m.version);
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
  return applied;
}
