import { randomBytes } from "node:crypto";
import pg from "pg";
import { isLocalDatabaseUrl } from "../../src/config.js";
import { createPool, type Pool } from "../../src/db.js";
import { migrate } from "../../src/migrate.js";

/**
 * 테스트마다 임시 DB를 만든다. TEST_DATABASE_URL은 DB를 만들 수 있는 로컬 계정이어야 한다.
 * 예: postgres://postgres@127.0.0.1:5432/postgres
 */
export async function createTestDb(): Promise<{ pool: Pool; url: string; drop: () => Promise<void> }> {
  const admin = process.env.TEST_DATABASE_URL;
  if (!admin) throw new Error("TEST_DATABASE_URL을 정하세요(로컬 PostgreSQL 관리자 접속 주소).");
  if (!isLocalDatabaseUrl(admin)) throw new Error("TEST_DATABASE_URL은 이 PC의 PostgreSQL만 쓸 수 있어요.");

  const name = `pos_test_${randomBytes(6).toString("hex")}`;
  const adminClient = new pg.Client({ connectionString: admin });
  await adminClient.connect();
  await adminClient.query(`CREATE DATABASE ${name}`);
  await adminClient.end();

  const u = new URL(admin);
  u.pathname = `/${name}`;
  const url = u.toString();
  const pool = createPool(url);
  await migrate(pool);

  return {
    pool,
    url,
    async drop() {
      await pool.end();
      const c = new pg.Client({ connectionString: admin });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
