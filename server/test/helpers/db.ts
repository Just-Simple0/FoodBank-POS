import { randomBytes } from "node:crypto";
import pg from "pg";
import { isLocalDatabaseUrl } from "../../src/config.js";
import { createPool, type Pool } from "../../src/db.js";
import { migrate } from "../../src/migrate.js";

/** 감사 기록의 data에서 어느 PC의 어느 세션인지(모든 기록에 붙는다)를 뺀 것. */
export const AUDIT_DATA = "data - '{shared_device_id,pin_session_id}'::text[] AS data";

/**
 * 테스트마다 임시 DB를 만든다. TEST_DATABASE_URL은 DB를 만들 수 있는 로컬 계정이어야 한다.
 * 예: postgres://postgres@127.0.0.1:5432/postgres
 */
export async function createTestDb(suffix = "", migrationsDir?: string): Promise<{ pool: Pool; url: string; drop: () => Promise<void> }> {
  const admin = process.env.TEST_DATABASE_URL;
  if (!admin) throw new Error("TEST_DATABASE_URL을 정하세요(로컬 PostgreSQL 관리자 접속 주소).");
  if (!isLocalDatabaseUrl(admin)) throw new Error("TEST_DATABASE_URL은 이 PC의 PostgreSQL만 쓸 수 있어요.");

  const name = `pos_test_${randomBytes(6).toString("hex")}${suffix}`;
  const adminQuery = async (sql: string) => {
    const c = new pg.Client({ connectionString: admin });
    try {
      await c.connect();
      await c.query(sql);
    } finally {
      await c.end().catch(() => undefined);
    }
  };
  await adminQuery(`CREATE DATABASE ${name}`);

  const u = new URL(admin);
  u.pathname = `/${name}`;
  const url = u.toString();
  const pool = createPool(url);
  const drop = async () => {
    await pool.end().catch(() => undefined);
    await adminQuery(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  };
  try {
    await migrate(pool, migrationsDir);
  } catch (err) {
    // 마이그레이션이 실패해도 임시 DB를 남기지 않는다.
    await drop().catch(() => undefined);
    throw err;
  }

  return { pool, url, drop };
}
