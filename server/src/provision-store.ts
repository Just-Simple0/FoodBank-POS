import type { Client } from "./db.js";
import { HttpError } from "./errors.js";
import { addDays } from "./holidays.js";
import { dayKey, kstDate, kstStartSql, monthRange, periodKey, quarterKey } from "./kst.js";
import { lifeloveInQuarter, monthVisit } from "./routes/customers.js";

/**
 * 제공 기록 고치기·지우기·생명사랑 표시 붙이기와 떼기(6단계, 통계 화면). 책임자가 바로 할 때와 담당자 요청을 승인할 때가 같은 함수를 쓴다.
 * 예전 앱처럼 고칠 수 있는 것은 고객과 처리자뿐이다. 제공일시·품목은 고치지 않는다(품목은 지우고 다시 등록).
 * 같은 달의 두 제공이 서로 고객이 뒤바뀌어 기록됐으면 한 번에 맞바꾼다(#21). 한쪽씩은 한 달 한 번에 걸려 옮길 수 없다.
 *
 * 잠금 순서: 고객 표(ROW EXCLUSIVE) → 고객 줄(id 순) → 제공 줄(맞바꿀 때는 둘을 id 순). 제공 등록·고객 지우기와 같은 순서라 서로 기다리다 멈추지 않는다.
 */

export const PROVISION_APPROVAL_TYPES = ["provision_update", "provision_delete", "lifelove_add", "lifelove_delete"] as const;

export interface ProvisionChanges {
  customerId?: { from: number | null; to: number };
  handledBy?: { from: string | null; to: string };
}

export interface ProvisionTarget {
  id: number;
  customer_id: number | null;
  customer_name: string;
  customer_birth: string | null;
  provided_at: Date;
  handled_by: string | null;
  lifelove: boolean;
  quarter_key: string | null;
  total: string;
  version: number;
}
/** 제공 기록의 처리자(계정 이름 글자)에 맞는 직원 이름. 맞는 계정이 없는 옛 기록이면 null이고, 화면은 적힌 글자를 그대로 보인다. */
export const handlerNameSql = (col: string) => `(SELECT NULLIF(hu.display_name, '') FROM users hu WHERE hu.tailscale_login = ${col})`;

export interface Handler {
  login: string;
  name: string;
}
/** 처리자로 고를 수 있는 직원: 지금 쓰는 직원 모두(담당자·책임자). 사용 중지한 직원과 옮겨 온 예전 계정은 뺀다. */
export async function listHandlers(db: Pick<Client, "query">): Promise<Handler[]> {
  const { rows } = await db.query<Handler>(
    `SELECT tailscale_login AS login, COALESCE(NULLIF(display_name, ''), tailscale_login) AS name FROM users
      WHERE status = 'active' AND tailscale_login IS NOT NULL
      ORDER BY COALESCE(NULLIF(display_name, ''), tailscale_login) COLLATE "C", id`,
  );
  return rows;
}
/** 바꿀 처리자는 직원 명단에 있어야 한다. */
export async function checkHandler(db: Pick<Client, "query">, login: string): Promise<Handler> {
  const found = (await listHandlers(db)).find((h) => h.login === login);
  if (!found) throw new HttpError(400, "HANDLER_NOT_FOUND", "처리자는 직원 명단에 있는 사람만 고를 수 있어요. 새로 고친 뒤 다시 골라 주세요.");
  return found;
}

const COLS = "id, customer_id, customer_name, customer_birth::text AS customer_birth, provided_at, handled_by, lifelove, quarter_key, total, version";

interface CustomerRef {
  id: number;
  name: string;
  birth: string | null;
  status: string;
}

export type ProductRef = { id: number; name: string; category: string; price: string };
/**
 * 상품 줄을 id 순서로 잠근다(FOR KEY SHARE: 지우기만 막고 고치기는 막지 않는다). 없는 상품은 결과에 없다.
 * 상품 지우기는 상품 줄을 먼저 잠근 뒤 그 상품을 담은 줄(제공 품목, 창구에 담은 물품)을 바꾸므로, 그런 줄을 지우거나 넣기 전에
 * 여기서 먼저 잠가야 잠금 순서가 같아져 교착이 생기지 않는다.
 */
export async function lockProductRows(c: Client, ids: readonly number[]): Promise<Map<number, ProductRef>> {
  if (ids.length === 0) return new Map();
  const { rows } = await c.query<ProductRef>("SELECT id, name, category, price FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR KEY SHARE", [ids]);
  return new Map(rows.map((r) => [r.id, r]));
}

const provisionNotFound = () => new HttpError(404, "PROVISION_NOT_FOUND", "제공 기록을 찾지 못했어요.");
const customerNotFound = () => new HttpError(404, "CUSTOMER_NOT_FOUND", "고객을 찾지 못했어요.");
/** 맞바꿀 제공이 고른 뒤에 달라졌을 때. 담당자가 볼 수 없는 제공도 같은 답이라, 있는지 알 수 없다. */
const swapChanged = () => new HttpError(409, "SWAP_CHANGED", "맞바꿀 제공이 그사이 바뀌었거나 지워졌어요. 고객을 다시 골라 주세요.");
export const provisionStale = () => new HttpError(409, "STALE", "그사이 다른 자리에서 이 제공을 바꿨어요. 목록을 새로 불러와 주세요.");

const WAITING_FOR: Record<string, string> = {
  provision_update: "이 제공을 고치는",
  provision_delete: "이 제공을 지우는",
  lifelove_add: "이 제공에 생명사랑을 표시하는",
  lifelove_delete: "이 제공의 생명사랑 표시를 지우는",
};
/** 이 제공에 기다리는 승인 요청이 있으면(다른 제공과 맞바꾸는 요청에 끼었어도) 그 안내. 없으면 null. */
export async function waitingRequest(db: Pick<Client, "query">, id: number): Promise<string | null> {
  const { rows } = await db.query<{ type: string }>(
    `SELECT type FROM approvals
      WHERE type = ANY($1::text[]) AND (target_id = $2 OR payload->'swap'->>'id' = $2) AND status = 'pending' ORDER BY id LIMIT 1`,
    [[...PROVISION_APPROVAL_TYPES], String(id)],
  );
  return rows[0] ? `${WAITING_FOR[rows[0].type]} 승인 요청이 이미 기다리고 있어요.` : null;
}
/**
 * 담당자의 요청은 한 제공에 하나만 기다린다. 종류가 달라도 막는다: 하나를 승인하면 판(version)이 바뀌거나 제공이 지워져 다른 하나는 어차피 승인할 수 없다.
 * 같은 제공을 두 번 눌러 동시에 와도 하나만 남게 제공마다 차례로 본다. 맞바꾸는 요청은 두 제공을 모두 본다(id 순으로 잠근다).
 */
export async function refuseSecondRequest(c: Client, id: number, swapId?: number): Promise<void> {
  const ids = [id, ...(swapId === undefined ? [] : [swapId])].sort((a, b) => a - b);
  for (const x of ids) await c.query("SELECT pg_advisory_xact_lock(hashtext('provision-request:' || $1))", [String(x)]);
  const waiting = await waitingRequest(c, id);
  if (waiting) throw new HttpError(409, "ALREADY_REQUESTED", waiting);
  if (swapId !== undefined && (await waitingRequest(c, swapId))) {
    throw new HttpError(409, "ALREADY_REQUESTED", "맞바꿀 제공에 다른 승인 요청이 이미 기다리고 있어요.");
  }
}

/** 담당자는 지원 중인 고객의 기록만 다룬다(설계 3장). 고객이 지워진 기록은 책임자만. */
export function checkVisible(manager: boolean, target: ProvisionTarget, customers: Map<number, CustomerRef>) {
  if (manager) return;
  const cust = target.customer_id === null ? undefined : customers.get(target.customer_id);
  if (cust?.status !== "지원") throw provisionNotFound();
}

/** 옮겨 갈 고객: 있어야 하고 지원 중이어야 한다. 담당자에게는 지원 중이 아닌 고객이 있는지도 알리지 않는다. */
export function checkNewCustomer(manager: boolean, id: number, customers: Map<number, CustomerRef>): CustomerRef {
  const c = customers.get(id);
  if (!c || (!manager && c.status !== "지원")) throw customerNotFound();
  if (c.status !== "지원") throw new HttpError(409, "CUSTOMER_NOT_SUPPORTED", `지원 중인 고객이 아니에요(${c.status}).`);
  return c;
}

/**
 * 제공 줄(맞바꿀 때는 상대 제공도)과 관련 고객 줄을 잠근다. lock이 false면 잠그지 않고 읽기만 한다(담당자의 요청 만들기).
 * 고객 줄을 먼저 잡아야 해서 제공의 고객 번호를 먼저 읽고, 잠근 뒤에 바뀌었으면 STALE로 알린다.
 * 잠그지 않을 때는 그사이 바뀌었으면 다시 읽는다(담당자에게 볼 수 없는 기록의 STALE이 나가지 않게).
 */
interface LoadOptions {
  newCustomerId?: number;
  /** 고객을 맞바꿀 상대 제공. 없으면 other를 비워 돌려주고 checkSwap이 막는다(이 제공을 볼 수 있는지 먼저 보게). */
  swapId?: number;
  lock: boolean;
}
interface Loaded {
  target: ProvisionTarget;
  other?: ProvisionTarget;
  customers: Map<number, CustomerRef>;
}
export async function loadTarget(c: Client, id: number, opts: LoadOptions): Promise<Loaded> {
  for (let tries = 0; ; tries++) {
    const r = await loadOnce(c, id, opts);
    if (r) return r;
    if (opts.lock || tries >= 2) throw provisionStale();
  }
}

async function loadOnce(c: Client, id: number, opts: LoadOptions): Promise<Loaded | null> {
  const pids = [id, ...(opts.swapId === undefined ? [] : [opts.swapId])];
  const pre = new Map(
    (await c.query<{ id: number; customer_id: number | null }>("SELECT id, customer_id FROM provisions WHERE id = ANY($1::bigint[])", [pids])).rows.map((r) => [r.id, r.customer_id]),
  );
  if (!pre.has(id)) throw provisionNotFound();
  const ids = [...new Set([...pre.values(), opts.newCustomerId].filter((x): x is number => x != null))].sort((a, b) => a - b);
  const customers = new Map<number, CustomerRef>();
  if (ids.length) {
    if (opts.lock) await c.query("LOCK TABLE customers IN ROW EXCLUSIVE MODE");
    const { rows } = await c.query<CustomerRef>(
      `SELECT id, name, birth::text AS birth, status FROM customers WHERE id = ANY($1::bigint[]) ORDER BY id${opts.lock ? " FOR UPDATE" : ""}`,
      [ids],
    );
    for (const r of rows) customers.set(r.id, r);
  }
  const { rows } = await c.query<ProvisionTarget>(`SELECT ${COLS} FROM provisions WHERE id = ANY($1::bigint[]) ORDER BY id${opts.lock ? " FOR UPDATE" : ""}`, [pids]);
  const target = rows.find((r) => r.id === id);
  if (!target) throw provisionNotFound();
  const other = opts.swapId === undefined ? undefined : rows.find((r) => r.id === opts.swapId);
  // 상대 제공의 고객이 그사이 바뀐 것은 판(또는 빈 고객)으로 checkSwap이 알아본다.
  if (target.customer_id !== pre.get(id)) return null;
  return { target, ...(other ? { other } : {}), customers };
}

/**
 * 두 제공의 고객을 맞바꿀 수 있는지 본다(#21). 고객이 서로 다르고, 같은 달(제공일시 기준, KST)에 받았고, 두 고객 모두 지원 중이어야 한다.
 * 한 달 한 번은 보지 않는다: 같은 달 안에서 하나씩 맞바꾸면 두 고객이 그달에 받은 횟수가 그대로다.
 */
export function checkSwap(
  manager: boolean,
  target: ProvisionTarget,
  other: ProvisionTarget | undefined,
  otherVersion: number,
  customers: Map<number, CustomerRef>,
): { other: ProvisionTarget; from: CustomerRef; to: CustomerRef } {
  if (!other) throw swapChanged();
  const to = other.customer_id === null ? undefined : customers.get(other.customer_id);
  if (!manager && to?.status !== "지원") throw swapChanged();
  if (other.version !== otherVersion || !to || to.id === target.customer_id) throw swapChanged();
  const from = target.customer_id === null ? undefined : customers.get(target.customer_id);
  if (!from) throw new HttpError(409, "SWAP_NOT_POSSIBLE", "고객이 지워진 제공은 맞바꿀 수 없어요.");
  if (monthRange(kstDate(target.provided_at)).start !== monthRange(kstDate(other.provided_at)).start) {
    throw new HttpError(409, "SWAP_NOT_POSSIBLE", "같은 달에 받은 제공끼리만 맞바꿀 수 있어요.");
  }
  for (const x of [from, to]) if (x.status !== "지원") throw new HttpError(409, "CUSTOMER_NOT_SUPPORTED", `${x.name} 고객은 지원 중이 아니에요(${x.status}).`);
  return { other, from, to };
}

/**
 * 맞바꾸면 분기 생명사랑이 새로 겹치는지. 한쪽만 생명사랑일 때, 그 제공을 받을 고객이 그 분기에 이미 받았으면 확인을 받는다.
 * 둘 다 생명사랑이거나 둘 다 아니면 두 고객이 받은 횟수가 그대로라 묻지 않는다.
 */
export async function checkSwapLifelove(
  c: Client,
  target: ProvisionTarget,
  other: ProvisionTarget,
  who: { from: CustomerRef; to: CustomerRef },
  confirmed: boolean,
): Promise<{ lifeloveRepeat: string | null }> {
  if (target.lifelove === other.lifelove) return { lifeloveRepeat: null };
  const quarter = (target.lifelove ? target : other).quarter_key;
  const gets = target.lifelove ? who.to : who.from;
  if (quarter === null || !(await lifeloveInQuarter(c, gets.id, quarter))) return { lifeloveRepeat: null };
  if (!confirmed) {
    throw new HttpError(409, "CONFIRM_REQUIRED", "확인이 필요한 내용이 있어요.", { violations: [], lifeloveRepeat: { quarter, customerName: gets.name } });
  }
  return { lifeloveRepeat: quarter };
}

/** 처리자는 비우면 그대로 둔다(예전 앱과 같음). 바뀌는 것만 모은다. */
export function planChanges(target: ProvisionTarget, body: { customerId?: number; handledBy?: string }): ProvisionChanges {
  const changes: ProvisionChanges = {};
  if (body.customerId !== undefined && body.customerId !== target.customer_id) changes.customerId = { from: target.customer_id, to: body.customerId };
  const h = body.handledBy?.trim() ?? "";
  if (h && h !== (target.handled_by ?? "")) changes.handledBy = { from: target.handled_by, to: h };
  if (!changes.customerId && !changes.handledBy) throw new HttpError(400, "NO_CHANGES", "바뀐 내용이 없어요.");
  return changes;
}


/**
 * 그날(KST) 이 고객의 다른 제공이 없으면 방문 기록을 지운다.
 * 예전 앱은 다른 제공이 있어도 지워서 방문 인원이 줄었다(고친 버그).
 */
async function dropVisitIfLast(c: Client, customerId: number, providedAt: Date, exceptId: number) {
  const day = dayKey(kstDate(providedAt));
  const other = await c.query(
    `SELECT 1 FROM provisions WHERE customer_id = $1 AND id <> $2 AND provided_at >= ${kstStartSql(3)} AND provided_at < ${kstStartSql(4)} LIMIT 1`,
    [customerId, exceptId, day, addDays(day, 1)],
  );
  if (!other.rowCount) await c.query("DELETE FROM visits WHERE customer_id = $1 AND visit_date = $2::date", [customerId, day]);
}

/**
 * 제공을 다른 고객으로 옮길 때 새 고객의 한도(기능 추가 13, 예전 앱에는 없던 검사).
 * - 한 달 한 번: 이 제공의 달(제공일시 기준, KST)에 새 고객의 다른 방문이나 제공이 있으면 막는다(새 제공과 같이 확인으로 넘길 수 없음).
 * - 분기 생명사랑: 이 제공이 생명사랑이고 새 고객이 같은 분기에 다른 생명사랑 제공을 받았으면, 새 제공처럼 확인을 받는다.
 * 옮기는 제공은 아직 옛 고객 것이라 새 고객의 기록에 끼지 않는다.
 */
export async function checkNewCustomerLimits(
  c: Client,
  target: ProvisionTarget,
  newCustomerId: number,
  confirmLifelove: boolean,
): Promise<{ lifeloveRepeat: string | null }> {
  const visited = await monthVisit(c, newCustomerId, target.provided_at);
  if (visited) {
    const [, m, d] = visited.split("-").map(Number);
    throw new HttpError(409, "MONTHLY_LIMIT", `이 제공의 달에 이미 받아 간 고객이에요(${m}월 ${d}일).`, { visitDate: visited });
  }
  const quarter = target.lifelove ? target.quarter_key : null;
  const repeat = quarter !== null && (await lifeloveInQuarter(c, newCustomerId, quarter)) ? quarter : null;
  if (repeat !== null && !confirmLifelove) {
    throw new HttpError(409, "CONFIRM_REQUIRED", "확인이 필요한 내용이 있어요.", { violations: [], lifeloveRepeat: { quarter: repeat } });
  }
  return { lifeloveRepeat: repeat };
}

/** 제공 한 줄의 고객(제공 당시 이름·생년월일도)·처리자를 바꾸고 새 판 번호를 돌려준다. 방문 기록은 moveVisits로 옮긴다. */
async function rewrite(c: Client, p: ProvisionTarget, next: CustomerRef | undefined, handledBy: string | null, actor: string, at: Date): Promise<number> {
  const { rows } = await c.query<{ version: number }>(
    `UPDATE provisions
        SET customer_id = COALESCE($2, customer_id), customer_name = COALESCE($3, customer_name),
            customer_birth = CASE WHEN $2::bigint IS NULL THEN customer_birth ELSE $4::date END,
            handled_by = COALESCE($5, handled_by), updated_at = $6, updated_by = $7, version = version + 1
      WHERE id = $1 RETURNING version`,
    [p.id, next?.id ?? null, next?.name ?? null, next?.birth ?? null, handledBy, at, actor],
  );
  return rows[0]!.version;
}

/** 제공을 옮긴 뒤 방문 기록을 맞춘다. 옛 고객 것을 모두 거둔 다음에 새 고객 것을 넣는다(같은 날 맞바꿔도 남게). */
async function moveVisits(c: Client, moves: { p: ProvisionTarget; to: CustomerRef }[], actor: string, at: Date) {
  for (const { p } of moves) if (p.customer_id !== null) await dropVisitIfLast(c, p.customer_id, p.provided_at, p.id);
  for (const { p, to } of moves) {
    const kd = kstDate(p.provided_at);
    await c.query(
      `INSERT INTO visits(customer_id, visit_date, period_key, created_at, created_by, source)
       VALUES ($1, $2, $3, $4, $5, 'app')
       ON CONFLICT (customer_id, visit_date) WHERE customer_id IS NOT NULL DO NOTHING`,
      [to.id, dayKey(kd), periodKey(kd), at, actor],
    );
  }
}

type EditResult = {
  provisionId: number;
  version: number;
  fromCustomerId?: number | null;
  toCustomerId?: number;
  /** 고객을 맞바꾼 상대 제공. */
  swappedProvisionId?: number;
  handledBy?: true;
  lifeloveRepeat?: true;
};

/** 고객·처리자를 바꾼다. 고객이 바뀌면 제공 당시 이름·생년월일도 새 고객 것으로, 방문 기록도 옮긴다(예전 앱과 같음). */
export async function applyEdit(
  c: Client,
  target: ProvisionTarget,
  customers: Map<number, CustomerRef>,
  changes: ProvisionChanges,
  actor: string,
  at: Date,
  opts: { confirmLifelove: boolean; swap?: { other: ProvisionTarget | undefined; version: number } },
): Promise<EditResult> {
  const done = (version: number, extra: Partial<EditResult>, repeat: string | null): EditResult => ({
    provisionId: target.id,
    version,
    ...extra,
    ...(changes.handledBy ? { handledBy: true as const } : {}),
    // 감사 기록에 '분기 생명사랑 중복을 확인하고 옮김'을 남긴다.
    ...(repeat !== null ? { lifeloveRepeat: true as const } : {}),
  });
  const handler = changes.handledBy?.to ?? null;
  if (opts.swap) {
    const who = checkSwap(true, target, opts.swap.other, opts.swap.version, customers);
    const { other } = who;
    const { lifeloveRepeat } = await checkSwapLifelove(c, target, other, who, opts.confirmLifelove);
    const version = await rewrite(c, target, who.to, handler, actor, at);
    await rewrite(c, other, who.from, null, actor, at);
    await moveVisits(c, [{ p: target, to: who.to }, { p: other, to: who.from }], actor, at);
    return done(version, { fromCustomerId: who.from.id, toCustomerId: who.to.id, swappedProvisionId: other.id }, lifeloveRepeat);
  }
  const next = changes.customerId ? checkNewCustomer(true, changes.customerId.to, customers) : undefined;
  const limits = next ? await checkNewCustomerLimits(c, target, next.id, opts.confirmLifelove) : { lifeloveRepeat: null };
  const version = await rewrite(c, target, next, handler, actor, at);
  if (next) await moveVisits(c, [{ p: target, to: next }], actor, at);
  return done(version, next ? { fromCustomerId: target.customer_id, toCustomerId: next.id } : {}, limits.lifeloveRepeat);
}

/** 제공 기록을 지운다(품목·교환 기록도 함께). 그날 이 고객의 다른 제공이 없을 때만 방문 기록도 지운다. 요청 번호는 남긴다. */
export async function applyDelete(c: Client, target: ProvisionTarget, at: Date): Promise<{ provisionId: number; customerId: number | null; total: number }> {
  const del = await c.query<{ request_id: string | null }>("DELETE FROM provisions WHERE id = $1 RETURNING request_id", [target.id]);
  // 요청 번호를 남겨, 응답을 못 받은 첫 창이 다시 보내도 지운 제공을 되살리지 않게 한다.
  const req = del.rows[0]?.request_id;
  if (req) await c.query("INSERT INTO deleted_provision_requests(request_id, deleted_at) VALUES ($1, $2) ON CONFLICT DO NOTHING", [req, at]);
  if (target.customer_id !== null) await dropVisitIfLast(c, target.customer_id, target.provided_at, target.id);
  return { provisionId: target.id, customerId: target.customer_id, total: Number(target.total) };
}

/** 생명사랑 표시만 뗀다(예전 앱과 같음). */
export async function applyLifeloveCancel(c: Client, target: ProvisionTarget, actor: string, at: Date): Promise<{ provisionId: number; quarter: string | null; version: number }> {
  if (!target.lifelove) throw new HttpError(409, "NOT_LIFELOVE", "생명사랑으로 제공한 기록이 아니에요.");
  const { rows } = await c.query<{ version: number }>(
    "UPDATE provisions SET lifelove = false, updated_at = $2, updated_by = $3, version = version + 1 WHERE id = $1 RETURNING version",
    [target.id, at, actor],
  );
  return { provisionId: target.id, quarter: target.quarter_key, version: rows[0]!.version };
}

/**
 * 창구에서 빠뜨린 생명사랑 표시만 붙인다(#110). 분기는 붙이는 날이 아니라 제공한 날로 정한다.
 * 그 고객이 그 분기에 다른 생명사랑을 받았으면 창구처럼 확인을 받는다. 고객이 지워진 기록은 견줄 고객이 없어 묻지 않는다.
 */
export async function checkLifeloveAdd(c: Client, target: ProvisionTarget, confirmed: boolean): Promise<{ quarter: string; lifeloveRepeat: string | null }> {
  if (target.lifelove) throw new HttpError(409, "ALREADY_LIFELOVE", "이미 생명사랑으로 표시한 제공이에요.");
  const quarter = quarterKey(kstDate(target.provided_at));
  const repeat = target.customer_id !== null && (await lifeloveInQuarter(c, target.customer_id, quarter));
  if (repeat && !confirmed) {
    throw new HttpError(409, "CONFIRM_REQUIRED", "확인이 필요한 내용이 있어요.", { violations: [], lifeloveRepeat: { quarter } });
  }
  return { quarter, lifeloveRepeat: repeat ? quarter : null };
}

export async function applyLifeloveAdd(
  c: Client,
  target: ProvisionTarget,
  actor: string,
  at: Date,
  confirmed: boolean,
): Promise<{ provisionId: number; customerId: number | null; quarter: string; version: number; lifeloveRepeat?: true }> {
  const { quarter, lifeloveRepeat } = await checkLifeloveAdd(c, target, confirmed);
  const { rows } = await c.query<{ version: number }>(
    "UPDATE provisions SET lifelove = true, quarter_key = $2, updated_at = $3, updated_by = $4, version = version + 1 WHERE id = $1 RETURNING version",
    [target.id, quarter, at, actor],
  );
  return { provisionId: target.id, customerId: target.customer_id, quarter, version: rows[0]!.version, ...(lifeloveRepeat !== null ? { lifeloveRepeat: true as const } : {}) };
}

/** 승인 요청 반영. 요청 뒤 제공이 바뀌었으면(버전) 반영하지 않는다. */
export async function applyProvisionApproval(
  c: Client,
  a: { type: string; target_id: string | null; payload: unknown; changes: unknown },
  actor: string,
  at: Date,
): Promise<Record<string, unknown>> {
  const id = Number(a.target_id);
  const p = a.payload as { version: number; confirm?: { lifeloveRepeat?: boolean }; swap?: { id: number; version: number } };
  const changes = (a.changes ?? {}) as ProvisionChanges;
  let loaded;
  try {
    loaded = await loadTarget(c, id, { newCustomerId: changes.customerId?.to, swapId: p.swap?.id, lock: true });
  } catch (err) {
    if (err instanceof HttpError && err.code === "PROVISION_NOT_FOUND") throw targetGone();
    throw err;
  }
  const { target, other, customers } = loaded;
  if (target.version !== p.version) throw provisionStale();
  switch (a.type) {
    case "provision_update":
      if (changes.handledBy) await checkHandlerStays(c, changes.handledBy.to);
      try {
        // 요청 뒤에 새 고객의 기록이 생겼을 수 있어 승인할 때 다시 본다. 요청할 때 확인받은 생명사랑 중복은 그대로 넘긴다.
        return await applyEdit(c, target, customers, changes, actor, at, {
          confirmLifelove: p.confirm?.lifeloveRepeat === true,
          ...(p.swap ? { swap: { other, version: p.swap.version } } : {}),
        });
      } catch (err) {
        if (err instanceof HttpError && err.code === "SWAP_CHANGED") throw swapGone();
        if (err instanceof HttpError && err.code === "SWAP_NOT_POSSIBLE") throw new HttpError(409, "SWAP_NOT_POSSIBLE", `${err.message} 거부해 주세요.`);
        // 이 검사보다 먼저 남은 요청은 요청할 때 보지 않았으니 '요청 뒤에 생겼다'고 단정하지 않는다.
        if (err instanceof HttpError && err.code === "MONTHLY_LIMIT") {
          throw new HttpError(409, "MONTHLY_LIMIT", `승인하려고 다시 보니, 바꿀 고객은 ${err.message} 거부해 주세요.`, err.details);
        }
        throw lateRepeat(err, "바꿀 고객이");
      }
    case "provision_delete":
      return applyDelete(c, target, at);
    case "lifelove_add":
      try {
        // 요청 뒤에 그 분기의 생명사랑이 생겼을 수 있어 다시 본다. 요청할 때 확인받은 것은 그대로 넘긴다.
        return await applyLifeloveAdd(c, target, actor, at, p.confirm?.lifeloveRepeat === true);
      } catch (err) {
        throw lateRepeat(err, "이 고객이");
      }
    case "lifelove_delete":
      return applyLifeloveCancel(c, target, actor, at);
    default:
      throw new HttpError(400, "UNSUPPORTED_APPROVAL", "이 화면에서 처리할 수 없는 요청이에요.");
  }
}

/** 승인할 때 확인받지 않은 분기 생명사랑 중복이 나왔으면 거부하라는 안내로 바꾼다. 다른 오류는 그대로. */
function lateRepeat(err: unknown, who: string): unknown {
  if (!(err instanceof HttpError) || err.code !== "CONFIRM_REQUIRED") return err;
  const { quarter: q = "", customerName } = (err.details?.lifeloveRepeat ?? {}) as { quarter?: string; customerName?: string };
  return new HttpError(
    409,
    "LIFELOVE_REPEAT",
    `승인하려고 다시 보니, ${customerName ? `${customerName} 고객이` : who} 이 제공의 분기(${q})에 이미 생명사랑을 받았어요. 거부하고, 확인한 뒤 다시 요청하게 해 주세요.`,
    err.details,
  );
}

/** 바꿀 처리자가 지금도 사용 중인 직원인지. 직원 줄은 잡지 않는다(직원 삭제와 잠그는 순서가 달라 서로 기다리다 멈출 수 있다). */
async function checkHandlerStays(c: Client, login: string): Promise<void> {
  const { rows } = await c.query("SELECT 1 FROM users WHERE tailscale_login = $1 AND status = 'active'", [login]);
  if (!rows.length) throw new HttpError(409, "HANDLER_GONE", "바꿀 처리자가 그사이 삭제하거나 중지한 직원이에요. 거부하고 다시 요청받아 주세요.");
}

const targetGone = () => new HttpError(409, "TARGET_GONE", "요청한 제공 기록이 이미 지워졌어요. 거부해 주세요.");
const swapGone = () => new HttpError(409, "SWAP_CHANGED", "요청한 뒤에 맞바꿀 제공이 바뀌었거나 지워졌어요. 거부하고, 바뀐 내용을 보고 다시 요청하게 해 주세요.");
