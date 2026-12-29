import pg from "pg";

// bigint(int8)와 count(*)를 JS 숫자로 받는다. id와 건수 모두 2^53보다 훨씬 작다.
pg.types.setTypeParser(20, (v) => Number.parseInt(v, 10));
pg.types.setTypeParser(1016 as typeof pg.types.TypeId.INT8, (v) => JSON.parse(`[${v.slice(1, -1)}]`) as number[]); // bigint[]
// date는 'YYYY-MM-DD' 문자열 그대로 받는다(Date로 바꾸면 메인 PC 시간대에 따라 하루가 밀릴 수 있다).
pg.types.setTypeParser(1082, (v) => v);

export type Pool = pg.Pool;
export type Client = pg.PoolClient;
/** 풀이나 트랜잭션 안의 클라이언트 어느 쪽이든 쿼리할 수 있는 것. */
export type Queryable = Pick<pg.Pool, "query">;

export function createPool(databaseUrl: string, onIdleError: (err: Error) => void = (e) => console.error("DB 연결 오류:", e.message)): Pool {
  // 세션 시간대를 UTC로 고정. 날짜 판단은 쿼리에서 Asia/Seoul로 바꿔서 한다.
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10, options: "-c TimeZone=UTC" });
  // 쉬고 있던 연결이 끊기면(PostgreSQL 재시작 등) 풀이 'error'를 낸다. 듣는 곳이 없으면 프로세스가 죽는다.
  // 끊긴 연결은 풀이 버리고 다음 요청에 새로 연결하므로 기록만 남긴다.
  pool.on("error", onIdleError);
  return pool;
}

/**
 * 기록(로그)에 남겨도 되는 오류. PostgreSQL의 오류에는 넣으려던 줄이 통째로(detail), 때로는 메시지에도 값이 적혀 있어
 * 고객 정보가 로그에 남는다. 종류와 자리(표, 제약 조건, 부른 곳)만 남긴다. 다른 오류는 그대로 돌려준다.
 */
export function safeError(err: unknown): unknown {
  if (!(err instanceof pg.DatabaseError)) return err;
  const at = [err.table, err.column, err.constraint].filter(Boolean).join(" ");
  // 22…(값이 틀림)의 메시지는 받은 값을 그대로 적는다.
  const said = err.code?.startsWith("22") ? "" : `: ${err.message}`;
  const safe = new Error(`DB 오류 ${err.code}${at && ` (${at})`}${said}`);
  safe.stack = [safe.message, ...(err.stack ?? "").replace(err.message, "").split("\n").filter((l) => /^\s+at /.test(l))].join("\n");
  return safe;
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

/**
 * 여러 번 읽는 것을 한 시점의 데이터로 읽는다(목록과 품목 사이에 교환·삭제가 끼어도 어긋나지 않게). 읽기만 한다.
 */
export async function readSnapshot<T>(pool: Pool, fn: (c: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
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
