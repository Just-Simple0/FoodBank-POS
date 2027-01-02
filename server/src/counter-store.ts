import { createHash } from "node:crypto";
import { z } from "zod";
import { categorySlots } from "./category-slots.js";
import type { Client, Pool, Queryable } from "./db.js";
import { readSnapshot, withTx } from "./db.js";
import { HttpError } from "./errors.js";
import { list, rowId } from "./input.js";
import { dayKey, kstDate } from "./kst.js";
import { fromTenths, toTenths } from "./points.js";
import { MAX_LINES, MAX_QTY, provisionNote } from "./provision-input.js";
import { lockProductRows } from "./provision-store.js";
import { monthVisit, provisionStatuses, type ProvisionStatus } from "./routes/customers.js";

/**
 * 창구 함께 보기: 대기 고객과 담은 물품을 접속한 모든 PC가 똑같이 본다(설계 1장 '창구 함께 보기').
 * 화면은 목록을 통째로 덮어쓰지 않고 작은 변경(op)을 보낸다. 대부분 더하고 빼는 것이라 둘이 동시에 해도 합쳐진다.
 *
 * 잠금 순서: 고객 줄(id 순) → 그날 줄(counter_days) → 상품 줄(id 순) → 대기 고객 줄 → 담은 줄.
 * - 고객 먼저: 제공 기록·고객 지우기·맞바꾸기는 고객 줄을 FOR UPDATE로 먼저 잡는다. 여기서는 FOR KEY SHARE로 잡아
 *   그 일이 끝나기를 기다릴 뿐, 다른 것을 쥔 채로 고객을 기다리지 않는다. 고객을 지우면 대기 고객 줄도 함께 지워지므로(CASCADE)
 *   그 고객의 대기 줄을 만지기 전에 꼭 고객부터 잡는다.
 * - 그날 줄: 하루의 모든 변경을 한 줄로 세운다. 이 줄을 쥐고 고객 줄을 새로 잡지 않는다.
 * - 상품은 담은 줄을 만지기 전에: 상품 지우기는 상품 줄을 잡은 뒤 담은 줄의 상품 번호를 비운다(SET NULL).
 * 읽기(GET)는 아무것도 잠그지 않는다.
 *
 * 남는 것: 대기는 기록이 아니라 그날 쓰는 메모다. 고객이 끝나면(기록·뺌) 담은 줄과 비고를 바로 지우고 누가 언제 끝냈는지만 남기며,
 * 지난 날의 것은 창구를 바꿀 때와 하루 몇 번의 정리 때, 백업을 만들기 전에 모두 지운다(전에 브라우저 임시 저장이 하던 것과 같다). 감사 기록에는 남기지 않는다.
 */

/** 한 번에 보낼 수 있는 변경 수. */
const MAX_OPS = 500;
/** 한꺼번에 기다릴 수 있는 고객 수. */
const MAX_WAITING = 200;
/** 최근에 끝난 고객을 몇 명까지 알려 주는지. */
const ENDED_SHOWN = 50;

const base = { opId: z.string().uuid().toLowerCase() };
/**
 * 누가 한 일인지. 화면은 바꾼 것을 모았다가 뒤에서 보내므로, 그사이 이 브라우저에서 다른 직원이 들어왔을 수 있다.
 * 지금 세션의 직원과 다르면 그 사람 이름으로 반영하지 않고 돌려보낸다(OTHER_STAFF).
 */
const by = rowId.optional();
export function checkSameStaff(sent: number | undefined, me: number): void {
  if (sent !== undefined && sent !== me) throw new HttpError(409, "OTHER_STAFF", "그사이 다른 직원이 들어왔어요. 앞 직원이 담던 것은 반영하지 않았어요.");
}
const onVisitor = { ...base, visitorId: rowId };
const key = z.string().regex(/^p\d{1,16}$/);
const opSchema = z.discriminatedUnion("type", [
  /** day는 넣을 때 화면이 보던 창구의 날. 답을 못 받아 자정을 넘겨 다시 온 것을 새 날의 대기로 만들지 않는다. 싣지 않으면(옛 화면) 받은 날에 넣는다. */
  z.object({ ...base, type: z.literal("add_visitor"), customerId: rowId, lifelove: z.boolean().default(false), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
  /** version을 보내면 그 뒤 바뀐 것이 있을 때 빼지 않고 돌려준다(남이 담은 것을 모르고 빼지 않게). */
  z.object({ ...onVisitor, type: z.literal("remove_visitor"), version: z.number().int().min(0).optional() }),
  z.object({ ...onVisitor, type: z.literal("set_lifelove"), value: z.boolean() }),
  /** from은 고치기 전에 본 비고. 비고 규칙은 반영할 때 본다(한 줄이 틀려도 나머지 변경은 되게). */
  z.object({ ...onVisitor, type: z.literal("set_note"), note: z.string().max(2000), from: z.string().max(2000) }),
  z.object({ ...onVisitor, type: z.literal("add_line"), productId: rowId, delta: z.number().int().min(1).max(MAX_QTY) }),
  z.object({ ...onVisitor, type: z.literal("change_qty"), key, delta: z.number().int().min(-MAX_QTY).max(MAX_QTY).refine((n) => n !== 0) }),
  z.object({ ...onVisitor, type: z.literal("remove_line"), key }),
  /** 줄이거나 뺀 것을 되돌리기. 뺀 줄이면 제자리로 돌아온다. */
  z.object({ ...onVisitor, type: z.literal("restore_line"), key, quantity: z.number().int().min(1).max(MAX_QTY) }),
]);
export const counterOps = z.object({
  ops: list(opSchema, 1, MAX_OPS),
  by,
  /** 지금 담는 칸에 연 대기 고객. 쉬지 않고 담는 동안에는 읽기가 끼지 못하므로 여기에도 싣는다. null이면 아무도 열지 않음. */
  on: rowId.nullish(),
});
type Op = z.infer<typeof opSchema>;

interface Person {
  id: number;
  name: string;
}
interface CounterActor extends Person {
  manager: boolean;
}

/** 반영한 것의 값: 넣은 고객, 만진 줄과 실제로 바뀐 수량(되돌릴 때 쓴다). counter_ops에도 이대로 남는다. */
interface Done {
  visitorId?: number;
  /** 이미 기다리고 있어 새로 넣지 않았다. */
  existed?: true;
  key?: string;
  delta?: number;
}
type Ended = { reason: "recorded" | "removed"; by: Person; at: string } | { reason: "missing" };
/** 반영하지 못한 까닭. */
type NotDone =
  /** 그사이 기록했거나 뺐거나(누가, 언제), 오늘 대기에 없는 고객. */
  | ({ status: "gone"; visitorId: number } & Ended)
  /** 보고 고친 값이 그사이 바뀌었다. 지금 값을 돌려준다. */
  | { status: "conflict"; note?: string; version?: number }
  /** 할 수 없는 변경. 다시 보내도 같다. */
  | { status: "refused"; code: string; message: string; visitDate?: string; max?: number };
type OpResult = { opId: string } & (({ status: "applied" | "duplicate" } & Done) | NotDone);

const lineKey = (productId: number) => `p${productId}`;
const nameSql = (alias: string) => `COALESCE(${alias}.display_name, '')`;

// ── 읽기 ────────────────────────────────────────────────

interface LineView {
  key: string;
  /** 지워진 상품이면 null. 빼야 기록할 수 있다. */
  productId: number | null;
  name: string;
  category: string;
  price: number;
  quantity: number;
}

/** 담은 줄. 상품이 있으면 담을 때가 아니라 지금 상품의 이름·분류·점수다(기록할 때도 지금 값으로 적는다). */
async function loadLines(c: Client, visitorIds: readonly number[]): Promise<Map<number, LineView[]>> {
  const out = new Map<number, LineView[]>(visitorIds.map((v) => [v, []]));
  if (!visitorIds.length) return out;
  const { rows } = await c.query<{ visitor_id: number; key: string; product_id: number | null; name: string; category: string; price: string; quantity: number }>(
    `SELECT l.visitor_id, l.key, p.id AS product_id, COALESCE(p.name, l.name) AS name, COALESCE(p.category, l.category) AS category,
            COALESCE(p.price, l.price) AS price, l.quantity
       FROM counter_lines l LEFT JOIN products p ON p.id = l.product_id
      WHERE l.visitor_id = ANY($1::bigint[]) AND l.quantity > 0 ORDER BY l.visitor_id, l.seq, l.key`,
    [visitorIds],
  );
  for (const l of rows) {
    out.get(l.visitor_id)!.push({ key: l.key, productId: l.product_id, name: l.name, category: l.category, price: Number(l.price), quantity: l.quantity });
  }
  return out;
}

interface VisitorView {
  id: number;
  customerId: number;
  version: number;
  lifelove: boolean;
  note: string;
  addedBy: Person;
  addedAt: string;
  /** GET /api/customers/:id/provision-status와 같은 모양. 담당자가 볼 수 없게 된 고객이면 null이고 물품과 비고도 비어 있다. */
  info: ProvisionStatus | null;
  lines: LineView[];
  /** 분류마다 색을 쓸 자리(category-slots.ts). 비어 있는 자리는 "". */
  categories: readonly string[];
}

interface CounterState {
  day: string;
  rev: number;
  visitors: VisitorView[];
  /** total과 count는 기록한 제공의 점수와 개수(뺐거나 그 제공이 지워졌으면 null). */
  ended: { visitorId: number; state: "recorded" | "removed"; by: Person; at: string; provisionId: number | null; total: number | null; count: number | null }[];
}

/** 오늘 창구의 지금 모습. 한 시점에서 읽는다. */
export async function readCounter(pool: Pool, manager: boolean, at: Date): Promise<CounterState> {
  const day = dayKey(kstDate(at));
  return readSnapshot(pool, async (c) => {
    const { rows: days } = await c.query<{ rev: number }>("SELECT rev FROM counter_days WHERE day = $1", [day]);
    const { rows } = await c.query<{ id: number; customer_id: number; version: number; lifelove: boolean; note: string; category_slots: string[]; added_by: number; added_name: string; added_at: Date }>(
      `SELECT v.id, v.customer_id, v.version, v.lifelove, v.note, v.category_slots, v.added_by, ${nameSql("u")} AS added_name, v.added_at
         FROM counter_visitors v JOIN users u ON u.id = v.added_by
        WHERE v.day = $1 AND v.state = 'waiting' ORDER BY v.id`,
      [day],
    );
    const info = await provisionStatuses(c, rows.map((v) => v.customer_id), at);
    const lines = await loadLines(c, rows.map((v) => v.id));
    const { rows: ended } = await c.query<{ id: number; state: "recorded" | "removed"; ended_by: number; ended_name: string; ended_at: Date; provision_id: number | null; total: string | null; count: number | null }>(
      `SELECT v.id, v.state, v.ended_by, ${nameSql("u")} AS ended_name, v.ended_at, v.provision_id, p.total,
              (SELECT sum(i.quantity)::int FROM provision_items i WHERE i.provision_id = p.id) AS count
         FROM counter_visitors v JOIN users u ON u.id = v.ended_by LEFT JOIN provisions p ON p.id = v.provision_id
        WHERE v.day = $1 AND v.state <> 'waiting' ORDER BY v.ended_at DESC, v.id DESC LIMIT $2`,
      [day, ENDED_SHOWN],
    );
    return {
      day,
      rev: days[0]?.rev ?? 0,
      visitors: rows.map((v) => {
        const s = info.get(v.customer_id);
        // 넣을 때는 지원 고객이었는데 그사이 지원이 멈췄으면, 담당자에게는 자리만 보인다(뺄 수는 있다).
        const seen = s !== undefined && (manager || s.customer.status === "지원");
        return {
          id: v.id,
          customerId: v.customer_id,
          version: v.version,
          lifelove: v.lifelove,
          note: seen ? v.note : "",
          addedBy: { id: v.added_by, name: v.added_name },
          addedAt: v.added_at.toISOString(),
          info: seen ? s : null,
          lines: seen ? lines.get(v.id)! : [],
          // 담아 둔 사이 상품의 분류가 바뀌었을 수 있어 지금 분류로 맞춘다.
          categories: seen ? categorySlots(v.category_slots, lines.get(v.id)!.map((l) => l.category)) : [],
        };
      }),
      ended: ended.map((v) => ({ visitorId: v.id, state: v.state, by: { id: v.ended_by, name: v.ended_name }, at: v.ended_at.toISOString(), provisionId: v.provision_id, total: v.total === null ? null : Number(v.total), count: v.count })),
    };
  });
}

/**
 * 보이는 내용의 지문. rev는 창구에서 한 변경만 세지만, 고객 정보나 상품 점수를 다른 화면에서 고치거나 지워도 창구에 보이는 것이 달라진다.
 * 그래서 '그대로인지'는 rev가 아니라 이것으로 본다.
 */
export function counterTag(s: CounterState): string {
  return createHash("sha256").update(JSON.stringify(s)).digest("base64url").slice(0, 22);
}

// ── 바꾸기 ──────────────────────────────────────────────

/** 그날 줄을 잡는다(없으면 만든다). 고객 줄을 잡은 뒤, 상품·대기 줄을 잡기 전에. */
async function lockDay(c: Client, day: string) {
  await c.query("INSERT INTO counter_days(day) VALUES ($1) ON CONFLICT (day) DO UPDATE SET rev = counter_days.rev", [day]);
}

/** 바꾼 것이 있는 트랜잭션의 끝에 한 번. rev를 올리고 지난 날의 것을 지운다. */
async function finishDay(c: Client, day: string) {
  await c.query("UPDATE counter_days SET rev = rev + 1 WHERE day = $1", [day]);
  await deletePast(c, day);
}

/**
 * 지난 날의 대기와 담은 것을 지운다. 자정 앞뒤로 어제 것을 아직 쥔 트랜잭션이나 고객·상품 지우기와 겹치면
 * 그 줄은 기다리지 않고 건너뛴다(다음 차례에 지운다).
 */
async function deletePast(c: Client, day: string) {
  await c.query(
    `DELETE FROM counter_lines WHERE (visitor_id, key) IN (
       SELECT l.visitor_id, l.key FROM counter_lines l JOIN counter_visitors v ON v.id = l.visitor_id WHERE v.day < $1 FOR UPDATE OF l SKIP LOCKED)`,
    [day],
  );
  await c.query(
    `DELETE FROM counter_visitors WHERE id IN (
       SELECT v.id FROM counter_visitors v WHERE v.day < $1 AND NOT EXISTS (SELECT 1 FROM counter_lines l WHERE l.visitor_id = v.id) FOR UPDATE SKIP LOCKED)`,
    [day],
  );
  await c.query("DELETE FROM counter_ops WHERE day < $1", [day]);
  await c.query("DELETE FROM counter_days WHERE day IN (SELECT day FROM counter_days WHERE day < $1 FOR UPDATE SKIP LOCKED)", [day]);
}

/** 지금 창구에서 기다리는 고객 수. */
export async function countWaiting(db: Queryable, at: Date): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM counter_visitors WHERE day = $1 AND state = 'waiting'", [dayKey(kstDate(at))]);
  return rows[0]!.n;
}

/** 창구를 쓰지 않아도 지난 날의 것이 남지 않게, 정리 때마다(cli.ts)와 백업을 만들기 바로 전에 부른다. */
export async function clearPastCounter(pool: Pool, at: Date): Promise<void> {
  await withTx(pool, (c) => deletePast(c, dayKey(kstDate(at))));
}

/** 대기 고객을 끝낸다. 담은 줄과 비고는 남기지 않는다. 담은 줄의 상품을 먼저 잡고 부른다. */
async function endVisitor(c: Client, visitorId: number, state: "recorded" | "removed", by: number, at: Date, provisionId: number | null = null) {
  await c.query("UPDATE counter_visitors SET state = $2, ended_by = $3, ended_at = $4, provision_id = $5, note = '' WHERE id = $1", [visitorId, state, by, at, provisionId]);
  await c.query("DELETE FROM counter_lines WHERE visitor_id = $1", [visitorId]);
}

interface VisitorRow {
  id: number;
  customer_id: number;
  version: number;
  lifelove: boolean;
  note: string;
  category_slots: readonly string[];
  state: "waiting" | "recorded" | "removed";
  ended_by: number | null;
  ended_name: string;
  ended_at: Date | null;
}
async function loadVisitors(c: Client, day: string, ids: readonly number[]): Promise<Map<number, VisitorRow>> {
  if (!ids.length) return new Map();
  const { rows } = await c.query<VisitorRow>(
    `SELECT v.id, v.customer_id, v.version, v.lifelove, v.note, v.category_slots, v.state, v.ended_by, ${nameSql("u")} AS ended_name, v.ended_at
       FROM counter_visitors v LEFT JOIN users u ON u.id = v.ended_by WHERE v.day = $1 AND v.id = ANY($2::bigint[])`,
    [day, ids],
  );
  return new Map(rows.map((v) => [v.id, v]));
}
const endedOf = (v: VisitorRow | undefined): Ended =>
  !v || v.state === "waiting" ? { reason: "missing" } : { reason: v.state, by: { id: v.ended_by!, name: v.ended_name }, at: v.ended_at!.toISOString() };

/** 변경을 반영하는 동안 들고 있는 대기 고객. 담은 줄은 수량 0(뺀 줄)도 들어 있다. */
interface Working {
  row: VisitorRow;
  /** 이 직원이 볼 수 없게 된 고객(담당자에게 지원 중이 아닌 고객). 뺄 수만 있다. */
  hidden: boolean;
  lines: Map<string, WorkingLine>;
  dirty: boolean;
}
interface WorkingLine {
  productId: number | null;
  name: string;
  category: string;
  price: string;
  quantity: number;
  seq: number;
  dirty: boolean;
}

type Outcome = { status: "applied"; done: Done } | NotDone;
const applied = (done: Done = {}): Outcome => ({ status: "applied", done });
const refused = (code: string, message: string, details: { visitDate?: string; max?: number } = {}): NotDone => ({ status: "refused", code, message, ...details });
const hiddenCustomer = () => refused("CUSTOMER_NOT_FOUND", "고객을 찾지 못했어요.");
const productGone = () => refused("PRODUCT_GONE", "지워진 상품이라 담을 수 없어요.");
const lineGone = () => refused("LINE_GONE", "그사이 다른 자리에서 뺀 물품이에요.");
const dayChanged = () => refused("DAY_CHANGED", "날이 바뀌어 대기에 넣지 않았어요. 드릴 고객은 다시 넣어 주세요.");
const qtyOver = () => refused("QTY_OVER", `한 상품은 ${MAX_QTY}개까지만 담을 수 있어요.`, { max: MAX_QTY });
const linesOver = () => refused("LINES_OVER", `한 고객에게 ${MAX_LINES}가지까지만 담을 수 있어요.`, { max: MAX_LINES });

/**
 * 변경을 차례로 한 트랜잭션에서 반영한다. 하나가 안 돼도(이미 끝난 고객, 충돌, 한도) 나머지는 그대로 한다.
 * 이미 반영한 번호(opId)는 다시 하지 않고 그때 결과를 돌려준다. 반영하지 못한 것은 번호를 남기지 않아, 다시 오면 지금 모습으로 다시 본다.
 */
export async function applyCounterOps(pool: Pool, me: CounterActor, ops: readonly Op[], at: Date): Promise<OpResult[]> {
  const day = dayKey(kstDate(at));
  return withTx(pool, async (c) => {
    const visitorIds = [...new Set(ops.flatMap((o) => ("visitorId" in o ? [o.visitorId] : [])))];

    // 1. 고객 줄. 만질 대기 줄의 고객과 새로 넣을 고객을 id 순으로.
    const { rows: pre } = await c.query<{ customer_id: number }>("SELECT customer_id FROM counter_visitors WHERE id = ANY($1::bigint[])", [visitorIds]);
    const customerIds = [...new Set([...pre.map((v) => v.customer_id), ...ops.flatMap((o) => (o.type === "add_visitor" ? [o.customerId] : []))])];
    const { rows: customers } = await c.query<{ id: number; status: string }>(
      "SELECT id, status FROM customers WHERE id = ANY($1::bigint[]) ORDER BY id FOR KEY SHARE",
      [customerIds],
    );
    const statusOf = new Map(customers.map((x) => [x.id, x.status]));

    // 2. 그날 줄. 여기서부터는 그날의 다른 변경이 끼어들지 않는다.
    await lockDay(c, day);
    const { rows: seen } = await c.query<{ op_id: string; result: Done }>("SELECT op_id, result FROM counter_ops WHERE op_id = ANY($1::uuid[])", [ops.map((o) => o.opId)]);
    const doneOps = new Map(seen.map((r) => [r.op_id, r.result]));
    const rows = await loadVisitors(c, day, visitorIds);

    // 3. 상품 줄. 만질 고객이 담은 것과 새로 담을 것 모두. 줄은 상품을 잡은 뒤에 읽는다(그사이 지워진 상품이 보이게).
    const waiting = [...rows.values()].filter((v) => v.state === "waiting").map((v) => v.id);
    const { rows: held } = await c.query<{ product_id: number }>(
      "SELECT DISTINCT product_id FROM counter_lines WHERE visitor_id = ANY($1::bigint[]) AND product_id IS NOT NULL",
      [waiting],
    );
    const products = await lockProductRows(c, [...new Set([...held.map((l) => l.product_id), ...ops.flatMap((o) => (o.type === "add_line" ? [o.productId] : []))])]);
    const { rows: lineRows } = await c.query<{ visitor_id: number; key: string; product_id: number | null; name: string; category: string; price: string; quantity: number; seq: number }>(
      "SELECT visitor_id, key, product_id, name, category, price, quantity, seq FROM counter_lines WHERE visitor_id = ANY($1::bigint[])",
      [waiting],
    );
    const working = new Map<number, Working>();
    for (const vid of waiting) {
      const row = rows.get(vid)!;
      working.set(vid, { row, hidden: !me.manager && statusOf.get(row.customer_id) !== "지원", lines: new Map(), dirty: false });
    }
    for (const l of lineRows) {
      working.get(l.visitor_id)!.lines.set(l.key, { productId: l.product_id, name: l.name, category: l.category, price: l.price, quantity: l.quantity, seq: l.seq, dirty: false });
    }

    async function addVisitor(op: Extract<Op, { type: "add_visitor" }>): Promise<Outcome> {
      if (op.day !== undefined && op.day !== day) return dayChanged();
      const status = statusOf.get(op.customerId);
      // 담당자에게는 지원 중이 아닌 고객이 있는지도 알리지 않는다(설계 3장).
      if (status === undefined || (status !== "지원" && !me.manager)) return hiddenCustomer();
      const { rows: now } = await c.query<{ id: number }>("SELECT id FROM counter_visitors WHERE day = $1 AND customer_id = $2 AND state = 'waiting'", [day, op.customerId]);
      if (now[0]) return applied({ visitorId: now[0].id, existed: true });
      if (status !== "지원") return refused("CUSTOMER_NOT_SUPPORTED", `지원 중인 고객이 아니에요(${status}).`);
      const visitDate = await monthVisit(c, op.customerId, at);
      if (visitDate) return refused("MONTHLY_LIMIT", "이번 달에 이미 받아 간 고객이에요.", { visitDate });
      const { rows: n } = await c.query<{ n: number }>("SELECT count(*) AS n FROM counter_visitors WHERE day = $1 AND state = 'waiting'", [day]);
      if (n[0]!.n >= MAX_WAITING) return refused("QUEUE_FULL", `한꺼번에 ${MAX_WAITING}명까지만 기다릴 수 있어요.`, { max: MAX_WAITING });
      const { rows: ins } = await c.query<{ id: number }>(
        "INSERT INTO counter_visitors(day, customer_id, lifelove, added_by, added_at) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [day, op.customerId, op.lifelove, me.id, at],
      );
      return applied({ visitorId: ins[0]!.id });
    }

    /** 물품·비고·생명사랑이 실제로 바뀌었을 때만 판을 올린다. */
    function touch(v: Working) {
      v.row.version += 1;
      v.dirty = true;
    }
    function setQty(v: Working, k: string, l: WorkingLine, quantity: number): Outcome {
      const delta = quantity - l.quantity;
      l.quantity = quantity;
      l.dirty = true;
      const held = [...v.lines.values()].filter((x) => x.quantity > 0).sort((a, b) => a.seq - b.seq);
      v.row.category_slots = categorySlots(v.row.category_slots, held.map((x) => products.get(x.productId ?? 0)?.category ?? x.category));
      touch(v);
      return applied({ key: k, delta });
    }
    const lineCount = (v: Working) => [...v.lines.values()].filter((l) => l.quantity > 0).length;

    async function run(op: Op): Promise<Outcome> {
      if (op.type === "add_visitor") return addVisitor(op);
      const v = working.get(op.visitorId);
      if (!v || v.row.state !== "waiting") return { status: "gone", visitorId: op.visitorId, ...endedOf(rows.get(op.visitorId)) };
      if (op.type === "remove_visitor") {
        if (op.version !== undefined && op.version !== v.row.version) return { status: "conflict", version: v.row.version };
        await endVisitor(c, v.row.id, "removed", me.id, at);
        Object.assign(v.row, { state: "removed", ended_by: me.id, ended_name: me.name, ended_at: at });
        return applied();
      }
      if (v.hidden) return hiddenCustomer();
      switch (op.type) {
        case "set_lifelove":
          if (v.row.lifelove !== op.value) {
            v.row.lifelove = op.value;
            touch(v);
          }
          return applied();
        case "set_note": {
          const next = provisionNote.safeParse(op.note);
          if (!next.success) return refused("BAD_NOTE", next.error.issues[0]!.message);
          if (next.data === v.row.note) return applied();
          const from = provisionNote.safeParse(op.from);
          if (!from.success || from.data !== v.row.note) return { status: "conflict", note: v.row.note };
          v.row.note = next.data;
          touch(v);
          return applied();
        }
        case "add_line": {
          const p = products.get(op.productId);
          if (!p) return productGone();
          const k = lineKey(p.id);
          const had = v.lines.get(k);
          if ((had?.quantity ?? 0) + op.delta > MAX_QTY) return qtyOver();
          if (had && had.quantity > 0) return setQty(v, k, had, had.quantity + op.delta);
          if (lineCount(v) >= MAX_LINES) return linesOver();
          // 새로 담은 줄은 맨 뒤로. 전에 뺀 상품을 다시 담아도 마찬가지다.
          const seq = Math.max(0, ...[...v.lines.values()].map((l) => l.seq)) + 1;
          const line: WorkingLine = { productId: p.id, name: p.name, category: p.category, price: p.price, quantity: 0, seq, dirty: true };
          v.lines.set(k, line);
          return setQty(v, k, line, op.delta);
        }
        case "change_qty": {
          const l = v.lines.get(op.key);
          if (!l || l.quantity === 0) return lineGone();
          if (op.delta > 0 && l.productId === null) return productGone();
          if (l.quantity + op.delta > MAX_QTY) return qtyOver();
          return setQty(v, op.key, l, Math.max(0, l.quantity + op.delta));
        }
        case "remove_line": {
          const l = v.lines.get(op.key);
          return !l || l.quantity === 0 ? lineGone() : setQty(v, op.key, l, 0);
        }
        case "restore_line": {
          const l = v.lines.get(op.key);
          if (!l) return lineGone();
          if (l.productId === null) return productGone();
          if (l.quantity + op.quantity > MAX_QTY) return qtyOver();
          if (l.quantity === 0 && lineCount(v) >= MAX_LINES) return linesOver();
          return setQty(v, op.key, l, l.quantity + op.quantity);
        }
      }
    }

    const results: OpResult[] = [];
    const fresh: { opId: string; done: Done }[] = [];
    for (const op of ops) {
      const { opId } = op;
      const before = doneOps.get(opId);
      if (before) {
        results.push({ opId, status: "duplicate", ...before });
        continue;
      }
      const r = await run(op);
      if (r.status !== "applied") {
        results.push({ opId, ...r });
        continue;
      }
      doneOps.set(opId, r.done);
      fresh.push({ opId, done: r.done });
      results.push({ opId, status: "applied", ...r.done });
    }
    if (!fresh.length) return results;

    for (const v of [...working.values()].sort((a, b) => a.row.id - b.row.id)) if (v.dirty && v.row.state === "waiting") await saveVisitor(c, v);
    await c.query("INSERT INTO counter_ops(op_id, day, result) SELECT o, $2, r FROM unnest($1::uuid[], $3::jsonb[]) AS t(o, r)", [
      fresh.map((f) => f.opId),
      day,
      fresh.map((f) => JSON.stringify(f.done)),
    ]);
    await finishDay(c, day);
    return results;
  });
}

async function saveVisitor(c: Client, v: Working) {
  await c.query("UPDATE counter_visitors SET version = $2, lifelove = $3, note = $4, category_slots = $5 WHERE id = $1", [v.row.id, v.row.version, v.row.lifelove, v.row.note, v.row.category_slots]);
  const lines = [...v.lines].filter(([, l]) => l.dirty);
  if (!lines.length) return;
  await c.query(
    `INSERT INTO counter_lines(visitor_id, key, product_id, name, category, price, quantity, seq)
     SELECT $1, * FROM unnest($2::text[], $3::bigint[], $4::text[], $5::text[], $6::numeric[], $7::int[], $8::int[])
     ON CONFLICT (visitor_id, key) DO UPDATE
       SET name = EXCLUDED.name, category = EXCLUDED.category, price = EXCLUDED.price, quantity = EXCLUDED.quantity, seq = EXCLUDED.seq`,
    [
      v.row.id,
      lines.map(([k]) => k),
      lines.map(([, l]) => l.productId),
      lines.map(([, l]) => l.name),
      lines.map(([, l]) => l.category),
      lines.map(([, l]) => l.price),
      lines.map(([, l]) => l.quantity),
      lines.map(([, l]) => l.seq),
    ],
  );
}

// ── 제공 기록(routes/provisions.ts) ─────────────────────────────

/** 창구에서 기록할 때 화면이 보고 있던 것. total은 화면에 보인 합계. */
export const counterSeen = z.object({ visitorId: rowId, version: z.number().int().min(0), total: z.number().min(0).optional(), by });
type CounterSeen = z.infer<typeof counterSeen>;

interface RecordSlot {
  visitorId: number;
  /** 기록할 물품과 생명사랑이 모두가 보는 것과 같은지. 다르면 CART_CHANGED. */
  check(sent: { quantities: ReadonlyMap<number, number>; lifelove: boolean; totalTenths: number }): Promise<void>;
  /** 제공을 넣은 뒤 대기를 끝낸다. */
  finish(provisionId: number): Promise<void>;
}

/**
 * 제공을 기록하기 전에 그 고객의 대기를 잡는다. 고객 줄을 FOR UPDATE로 잡은 뒤, 상품을 잡기 전에 부른다(위의 잠금 순서).
 * - seen이 있으면(새 화면) 아직 기다리는 고객이고 본 뒤로 바뀐 것이 없어야 한다: ALREADY_HANDLED, CART_CHANGED.
 * - 없으면(옛 화면) 그냥 기록하되, 같은 고객이 기다리고 있었으면 그 대기도 끝낸다. 기다리지 않았으면 null.
 * productIds는 기록할 상품. 대기에 담긴 상품과 함께 여기서 한꺼번에 id 순으로 잡는다.
 */
export async function openRecordSlot(
  c: Client,
  opts: { customerId: number; seen: CounterSeen | undefined; productIds: readonly number[]; by: number; at: Date },
): Promise<RecordSlot | null> {
  const { customerId, seen, by, at } = opts;
  const day = dayKey(kstDate(at));
  let visitorId = seen?.visitorId;
  if (visitorId === undefined) {
    // 고객 줄을 쥐고 있어 이 고객이 그사이 대기에 들어오거나 끝나지 않는다.
    const { rows } = await c.query<{ id: number }>("SELECT id FROM counter_visitors WHERE day = $1 AND customer_id = $2 AND state = 'waiting'", [day, customerId]);
    if (!rows[0]) return null;
    visitorId = rows[0].id;
  }
  await lockDay(c, day);
  const v = (await loadVisitors(c, day, [visitorId])).get(visitorId);
  if (v && v.customer_id !== customerId) throw new HttpError(400, "COUNTER_MISMATCH", "대기 고객과 기록할 고객이 달라요. 새로 고친 뒤 다시 해 주세요.");
  if (!v || v.state !== "waiting") {
    const e = endedOf(v);
    const message =
      e.reason === "missing"
        ? "오늘 대기에 없는 고객이에요. 대기에 다시 넣어 주세요."
        : e.reason === "recorded"
          ? `${e.by.name} 님이 이미 기록했어요.`
          : `${e.by.name} 님이 대기에서 뺐어요.`;
    throw new HttpError(409, "ALREADY_HANDLED", message, { visitorId, ...e });
  }
  const { rows: held } = await c.query<{ product_id: number }>("SELECT product_id FROM counter_lines WHERE visitor_id = $1 AND product_id IS NOT NULL", [visitorId]);
  await lockProductRows(c, [...new Set([...opts.productIds, ...held.map((l) => l.product_id)])]);

  const changed = async (reason: "version" | "items" | "price") => {
    const lines = (await loadLines(c, [v.id])).get(v.id)!;
    return new HttpError(409, "CART_CHANGED", "그사이 담은 내용이 바뀌었어요. 확인하고 다시 기록해 주세요.", {
      reason,
      visitor: { id: v.id, version: v.version, lifelove: v.lifelove, note: v.note, lines },
    });
  };
  if (seen && seen.version !== v.version) throw await changed("version");
  return {
    visitorId,
    async check(sent) {
      if (!seen) return;
      const lines = (await loadLines(c, [v.id])).get(v.id)!;
      // 판이 같은데 다르면 화면이 아직 보내지 않은 변경이 있다는 뜻이다. 다른 PC가 못 본 것을 기록하지 않는다.
      const same = lines.length === sent.quantities.size && lines.every((l) => l.productId !== null && sent.quantities.get(l.productId) === l.quantity);
      if (!same || sent.lifelove !== v.lifelove) throw await changed("items");
      if (seen.total !== undefined && toTenths(seen.total) !== sent.totalTenths) throw await changed("price");
    },
    async finish(provisionId) {
      await endVisitor(c, v.id, "recorded", by, at, provisionId);
      await finishDay(c, day);
    },
  };
}

// ── 누가 어느 고객을 보고 있는지 ─────────────────────────────────

/** 마지막으로 알린 뒤 이만큼 '보고 있음'으로 친다. 화면은 1.2초쯤마다 알린다. */
const PRESENCE_MS = 10_000;

interface PresenceView {
  visitorId: number;
  user: Person;
  device: Person;
}

/** DB에 쓰지 않고 메모리에만 둔다(서버를 다시 켜면 몇 초 안에 다시 찬다). 기기마다 하나라, 같은 직원이 두 PC에서 열어도 따로 보인다. */
export class CounterPresence {
  private readonly seen = new Map<number, PresenceView & { at: number }>();

  /** 이 기기가 지금 보고 있는 고객. 아무도 보지 않으면 null. */
  mark(device: Person, user: Person, visitorId: number | null, at: Date) {
    if (visitorId === null) this.seen.delete(device.id);
    else this.seen.set(device.id, { visitorId, user, device, at: at.getTime() });
  }

  /** 다른 기기에서 보고 있는 것. 지금 이 직원에게 보이는 고객만. */
  others(deviceId: number, visible: ReadonlySet<number>, at: Date): PresenceView[] {
    const now = at.getTime();
    for (const [k, p] of this.seen) if (now - p.at > PRESENCE_MS) this.seen.delete(k);
    return [...this.seen.values()]
      .filter((p) => p.device.id !== deviceId && visible.has(p.visitorId))
      .sort((a, b) => a.device.id - b.device.id)
      .map(({ visitorId, user, device }) => ({ visitorId, user, device }));
  }
}
