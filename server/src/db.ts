import pg from "pg";

// bigint(int8)와 count(*)를 JS 숫자로 받는다. id와 건수 모두 2^53보다 훨씬 작다.
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));

export type Pool = pg.Pool;
export type Client = pg.PoolClient;
/** 풀이나 트랜잭션 안의 클라이언트 어느 쪽이든 쿼리할 수 있는 것. */
export type Queryable = Pick<pg.Pool, "query">;

export function createPool(databaseUrl: string): Pool {
  // 세션 시간대를 UTC로 고정. 날짜 판단은 쿼리에서 Asia/Seoul로 바꿔서 한다.
  return new pg.Pool({ connectionString: databaseUrl, max: 10, options: "-c TimeZone=UTC" });
}

export async function withTx<T>(pool: Pool, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
