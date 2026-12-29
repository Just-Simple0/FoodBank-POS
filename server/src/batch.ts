import { z } from "zod";
import type { Client, Queryable } from "./db.js";
import { HttpError } from "./errors.js";
import { list } from "./input.js";

/** 여러 건 이어서 추가(#38) 한 번에 받는 건수. 화면(web/src/lib/addMany.ts)도 같은 수에서 막는다. */
export const MAX_BATCH = 50;

/** 한 번에 넣을 줄들. 줄마다 따로 읽어, 틀리면 몇 번째 줄인지 알려 준다. */
export const batchRows = list(z.unknown(), 1, MAX_BATCH);
/** 화면이 저장 한 번에 하나씩 붙이는 번호. 응답을 못 받아 같은 것을 다시 보내도 두 번 넣지 않는다. */
export const batchRequestId = z.string().uuid();

/** 막힌 줄. row는 보낸 순서로 1부터. 개인정보는 넣지 않는다. */
export interface BlockedRow {
  row: number;
  code: string;
  [detail: string]: unknown;
}

/** 하나라도 막히면 아무것도 저장하지 않고 막힌 줄을 모두 알려 준다. */
export function assertNoBlocked(rows: readonly BlockedRow[], status = 409) {
  if (rows.length) throw new HttpError(status, "BATCH_BLOCKED", "살펴볼 줄이 있어서 아직 하나도 저장하지 않았어요.", { rows: [...rows] });
}

export function parseBatch<S extends z.ZodType>(schema: S, rows: readonly unknown[]): z.output<S>[] {
  const blocked: BlockedRow[] = [];
  const out: z.output<S>[] = [];
  rows.forEach((raw, i) => {
    const r = schema.safeParse(raw);
    if (r.success) out.push(r.data);
    else blocked.push({ row: i + 1, code: "BAD_INPUT", fields: [...new Set(r.error.issues.map((x) => String(x.path[0] ?? "")).filter(Boolean))] });
  });
  assertNoBlocked(blocked, 400);
  return out;
}

/**
 * 같은 요청 번호를 이미 처리했으면 그때 만든 번호들을, 처음이면 null. 처음이면 이 번호를 트랜잭션 끝까지 잠가,
 * 같은 요청이 동시에 와도 하나만 처리한다(다른 잠금보다 먼저 잡는다). 만든 번호는 건마다의 감사 기록(request_id)에서 찾는다.
 */
export async function batchDone(c: Client, requestId: string, actor: string, type: string, idKey: string): Promise<number[] | null> {
  await c.query("SELECT pg_advisory_xact_lock(hashtext('batch-request:' || $1))", [requestId]);
  const { rows } = await (c as Queryable).query<{ id: number }>(
    `SELECT (data->>$4)::bigint AS id FROM audit_logs
      WHERE type = $1 AND actor = $2 AND created_at > now() - interval '7 days' AND data->>'request_id' = $3 ORDER BY id`,
    [type, actor, requestId, idKey],
  );
  return rows.length ? rows.map((r) => r.id) : null;
}
