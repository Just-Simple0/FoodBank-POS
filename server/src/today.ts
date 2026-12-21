import type { UserRow } from "./access.js";
import type { Queryable } from "./db.js";
import { kstDate, monthRange, quarterKey } from "./kst.js";
import { LAST_VISIT_SQL } from "./routes/customers.js";

/** 오늘 화면의 카드(#48 요청·알림, #49 더 볼 카드와 직원마다의 배치). */

/** 늘 보이는 여섯 카드, 처음 자리 순서. */
export const TODAY_CARDS = ["visit", "give", "req", "recent", "exp", "noti"] as const;
/** 오늘 설정에서 켜는 카드. */
export const TODAY_EXTRAS = ["month", "idle", "life"] as const;
type TodayCard = (typeof TODAY_CARDS)[number];
type TodayExtra = (typeof TODAY_EXTRAS)[number];

export interface TodaySettings {
  order: TodayCard[];
  extras: TodayExtra[];
}

/** 아는 이름만 한 번씩 남기고, 빠진 것은 뒤에 채운다(카드가 늘거나 준 뒤의 옛 설정도 그대로 열리게). */
export function readOrder(saved: readonly string[]): TodayCard[] {
  const known = TODAY_CARDS.filter((k) => saved.includes(k)).sort((a, b) => saved.indexOf(a) - saved.indexOf(b));
  return [...known, ...TODAY_CARDS.filter((k) => !saved.includes(k))];
}

export async function todaySettings(db: Queryable, userId: number): Promise<TodaySettings> {
  const { rows } = await db.query<{ card_order: string[]; extras: string[] }>("SELECT card_order, extras FROM today_settings WHERE user_id = $1", [userId]);
  const extras = rows[0]?.extras ?? [];
  return {
    order: readOrder(rows[0]?.card_order ?? []),
    extras: TODAY_EXTRAS.filter((k) => extras.includes(k)).sort((a, b) => extras.indexOf(a) - extras.indexOf(b)),
  };
}

/** 준 것만 바꾼다. 카드를 옮기는 저장이 다른 창에서 켠 카드를 되돌리지 않게. */
export async function saveTodaySettings(db: Queryable, userId: number, patch: Partial<TodaySettings>): Promise<TodaySettings> {
  await db.query(
    `INSERT INTO today_settings(user_id, card_order, extras) VALUES ($1, COALESCE($2::text[], '{}'), COALESCE($3::text[], '{}'))
     ON CONFLICT (user_id) DO UPDATE SET card_order = COALESCE($2::text[], today_settings.card_order),
                                         extras = COALESCE($3::text[], today_settings.extras), updated_at = now()`,
    [userId, patch.order ?? null, patch.extras ?? null],
  );
  return todaySettings(db, userId);
}

// ── 요청 카드와 알림 카드 ──

/**
 * 요청 a의 대상 이름(카드 한 줄용). 요청 내용 전체 대신 이름과 줄 수만 꺼낸다.
 * 담당자에게는 지금 지원 중인 고객의 이름만(내 정보의 '내가 보낸 승인 요청'과 같은 규칙), 아니면 요청할 때 적힌 이름.
 */
const targetCols = (manager: boolean) => {
  const visible = manager ? "tc.id IS NOT NULL" : "tc.status = '지원'";
  return `CASE WHEN a.type = 'customer_add' THEN a.payload->'customer'->>'name'
               WHEN a.type IN ('customer_update', 'customer_delete') THEN CASE WHEN ${visible} THEN tc.name ELSE a.payload->>'name' END
               WHEN a.type = 'product_delete' THEN a.payload->>'name'
               WHEN a.type IN ('provision_update', 'provision_delete', 'lifelove_delete') THEN a.payload->'summary'->>'customerName' END AS target_name,
          (tc.id IS NOT NULL AND (${visible}) IS NOT TRUE) AS target_hidden,
          CASE WHEN a.type = 'customer_bulk_upload' AND jsonb_typeof(a.payload->'rows') = 'array' THEN jsonb_array_length(a.payload->'rows') END AS row_count`;
};
const TARGET_JOIN = "LEFT JOIN customers tc ON a.type IN ('customer_update', 'customer_delete') AND tc.id::text = a.target_id";

interface TargetRow {
  target_name: string | null;
  target_hidden: boolean;
  row_count: number | null;
}
const targetView = (r: TargetRow) => ({ target: r.target_name || null, targetHidden: r.target_hidden, rowCount: r.row_count });

const CARD_REQUESTS = 3;
const CARD_NOTICES = 2;
/** 묶어 볼 때 읽는 내 요청의 최대 수. 카드에는 앞 세 줄만 쓴다. */
const GROUP_SCAN = 200;
/** 앞 고객 등록과 이만큼 안에 이어 보낸 고객 등록은 함께 보낸 것으로 본다. */
const TOGETHER_MS = 10 * 60_000;

interface RequestRow extends TargetRow {
  id: number;
  type: string;
  requested_at: Date;
  requested_by_name: string;
}

/** 기다리는 요청 수와 가장 오래 기다린 세 줄. 책임자는 모든 요청, 담당자는 자기 요청만(이어 보낸 고객 등록은 한 줄로). */
export async function pendingRequests(db: Queryable, user: UserRow) {
  const manager = user.role === "manager";
  const mine = manager ? "" : "AND a.requested_by = $1";
  const params = manager ? [] : [user.tailscale_login];
  const total = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM approvals a WHERE a.status = 'pending' ${mine}`, params);
  const { rows } = await db.query<RequestRow>(
    `SELECT a.id, a.type, a.requested_at, COALESCE(NULLIF(ru.display_name, ''), a.requested_by) AS requested_by_name, ${targetCols(manager)}
       FROM approvals a LEFT JOIN users ru ON ru.tailscale_login = a.requested_by ${TARGET_JOIN}
      WHERE a.status = 'pending' ${mine}
      ORDER BY a.requested_at, a.id LIMIT ${manager ? CARD_REQUESTS : GROUP_SCAN}`,
    params,
  );
  const lines: { row: RequestRow; more: number; last: number }[] = [];
  for (const row of rows) {
    const prev = lines.at(-1);
    const at = row.requested_at.getTime();
    if (!manager && prev && row.type === "customer_add" && prev.row.type === "customer_add" && at - prev.last <= TOGETHER_MS) {
      prev.more++;
      prev.last = at;
    } else if (lines.length === CARD_REQUESTS) break;
    else lines.push({ row, more: 0, last: at });
  }
  return {
    count: total.rows[0]!.n,
    oldest: lines.map(({ row, more }) => ({
      id: row.id,
      type: row.type,
      requestedAt: row.requested_at.toISOString(),
      ...(manager ? { requestedBy: row.requested_by_name } : {}),
      ...targetView(row),
      more,
    })),
  };
}

/** 책임자가 확인하지 않은 알림 수와 최근 두 건(직원 앞으로 온 알림은 빼고). who는 알림에 적힌 계정의 이름. */
export async function managerNotices(db: Queryable) {
  const total = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE user_id IS NULL AND resolved_at IS NULL");
  const { rows } = await db.query<{ id: number; kind: string; detail: Record<string, unknown>; created_at: Date; who: string | null }>(
    `SELECT n.id, n.kind, n.detail, n.created_at, COALESCE(NULLIF(u.display_name, ''), u.tailscale_login) AS who
       FROM notifications n LEFT JOIN users u ON u.id::text = COALESCE(n.detail->>'user_id', n.detail->>'userId')
      WHERE n.user_id IS NULL AND n.resolved_at IS NULL
      ORDER BY n.created_at DESC, n.id DESC LIMIT ${CARD_NOTICES}`,
  );
  return {
    count: total.rows[0]!.n,
    recent: rows.map((n) => ({ id: n.id, kind: n.kind, detail: n.detail, createdAt: n.created_at.toISOString(), who: n.who })),
  };
}

/** 내가 보낸 요청의 승인·거부 소식 가운데 확인하지 않은 수와 최근 두 건(#47). */
export async function myNotices(db: Queryable, user: UserRow) {
  const total = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND resolved_at IS NULL", [user.id]);
  const { rows } = await db.query<TargetRow & { id: number; approval_id: number; approved: boolean; type: string; has_note: boolean; created_at: Date }>(
    `SELECT n.id, (n.detail->>'approvalId')::bigint AS approval_id, n.kind = 'request_approved' AS approved, n.detail->>'type' AS type,
            COALESCE((n.detail->>'hasNote')::boolean, false) AS has_note, n.created_at, ${targetCols(user.role === "manager")}
       FROM notifications n LEFT JOIN approvals a ON a.id = (n.detail->>'approvalId')::bigint ${TARGET_JOIN}
      WHERE n.user_id = $1 AND n.resolved_at IS NULL
      ORDER BY n.created_at DESC, n.id DESC LIMIT ${CARD_NOTICES}`,
    [user.id],
  );
  return {
    count: total.rows[0]!.n,
    recent: rows.map((n) => ({
      id: n.id,
      approvalId: n.approval_id,
      result: n.approved ? ("approved" as const) : ("rejected" as const),
      type: n.type,
      hasNote: n.has_note,
      createdAt: n.created_at.toISOString(),
      ...targetView(n),
    })),
  };
}

/** 마지막 자동 백업이 이보다 오래됐으면 '지난밤' 것이 아니다(하루에 한 번이라 조금 넉넉히). */
const LAST_NIGHT_MS = 25 * 60 * 60_000;

/** 결과가 나온 마지막 자동 백업. 한 번도 없으면 null. */
export async function lastNightlyBackup(db: Queryable, now: Date) {
  const { rows } = await db.query<{ started_at: Date; ok: boolean; size: number | null; reason: string | null }>(
    "SELECT started_at, ok, size, reason FROM backup_runs WHERE kind = 'nightly' AND ok IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 1",
  );
  const b = rows[0];
  return b
    ? { at: b.started_at.toISOString(), ok: b.ok, size: b.size, reason: b.reason, lastNight: now.getTime() - b.started_at.getTime() < LAST_NIGHT_MS }
    : null;
}

// ── 더 볼 카드 ──

/** 기준일이 든 달의 방문 수와 지원 고객 수(방문률의 분모). 기록 탭의 월간 카드와 같은 숫자. */
export async function monthNumbers(db: Queryable, refDay: string): Promise<{ month: string; visitors: number; supportCustomers: number }> {
  const { start, end } = monthRange({ year: Number(refDay.slice(0, 4)), month: Number(refDay.slice(5, 7)), day: 1 });
  const { rows } = await db.query<{ visitors: number; support: number }>(
    `SELECT (SELECT count(*) FROM visits WHERE visit_date >= $1::date AND visit_date < $2::date)::int AS visitors,
            (SELECT count(*) FROM customers WHERE status = '지원')::int AS support`,
    [start, end],
  );
  return { month: refDay.slice(0, 7), visitors: rows[0]!.visitors, supportCustomers: rows[0]!.support };
}

const IDLE_NAMES = 3;

/** 지원 중인데 마지막 방문(없으면 등록일)이 3개월을 넘은 고객 수와, 가장 오래 안 온 세 명의 이름. */
async function idleCustomers(db: Queryable, today: string) {
  const { rows } = await db.query<{ name: string; total: number }>(
    `SELECT c.name, count(*) OVER ()::int AS total
       FROM customers c LEFT JOIN LATERAL (${LAST_VISIT_SQL}) lv ON true
      WHERE c.status = '지원'
        AND COALESCE(lv.last_visit, (c.created_at AT TIME ZONE 'Asia/Seoul')::date) < ($1::date - interval '3 months')::date
      ORDER BY COALESCE(lv.last_visit, (c.created_at AT TIME ZONE 'Asia/Seoul')::date), c.name COLLATE "C", c.id LIMIT ${IDLE_NAMES}`,
    [today],
  );
  return { count: rows[0]?.total ?? 0, names: rows.map((r) => r.name) };
}

/** 이번 분기(오늘이 든 달력 분기)에 생명사랑을 받은 고객 수. 지워진 고객도 제공마다 한 명으로 센다. */
async function lifeloveCustomers(db: Queryable, now: Date) {
  const quarter = quarterKey(kstDate(now));
  const { rows } = await db.query<{ n: number }>(
    `SELECT count(DISTINCT COALESCE('c' || customer_id, 'l' || legacy_customer_id, 'p' || id))::int AS n
       FROM provisions WHERE lifelove AND quarter_key = $1`,
    [quarter],
  );
  return { quarter, customers: rows[0]!.n };
}

/** 켠 카드의 숫자만 센다. */
export async function extraCards(db: Queryable, on: readonly TodayExtra[], days: { refDay: string; today: string }, now: Date) {
  return {
    ...(on.includes("month") ? { month: await monthNumbers(db, days.refDay) } : {}),
    ...(on.includes("idle") ? { idle: await idleCustomers(db, days.today) } : {}),
    ...(on.includes("life") ? { life: await lifeloveCustomers(db, now) } : {}),
  };
}
