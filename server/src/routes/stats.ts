import { Router, type Request } from "express";
import { z } from "zod";
import { nameNormSql, normalizeName } from "../customer-data.js";
import type { Pool, Queryable } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { addDays, businessDays, type HolidayCalendar } from "../holidays.js";
import { dayKey, kstDate, monthRange } from "../kst.js";
import { text } from "../text.js";

/**
 * 통계(6단계). 예전 앱의 통계 화면과 같은 숫자·표를 낸다.
 * - 상단 숫자: 기준일(오늘 또는 바로 앞 영업일)의 방문 인원·제공 수량과 그 앞 영업일 비교, 그 달 방문 인원, 방문률.
 * - 표: 기간별 제공 내역, 회계연도별 고객 방문 일자, 분기별 생명사랑 제공.
 * 사무직은 지원 중인 고객의 기록만 본다(설계 3장). 합계 숫자는 사람을 드러내지 않으므로 모두 센다.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "날짜가 잘못됐어요.");
const PAGE_SIZES = [10, 20, 50, 100] as const;
/** 엑셀로 한 번에 내려받을 수 있는 최대 줄 수(서버 메모리 보호). */
export const EXPORT_MAX = 50_000;

const searchQuery = {
  q: text().pipe(z.string().trim().max(60)).default(""),
  /** 상세 검색: 고를 칸과 찾을 말. 정확히 일치는 상세 검색에만 쓴다(예전 앱과 같음). */
  field: z.string().max(20).default(""),
  fq: text().pipe(z.string().trim().max(60)).default(""),
  exact: z.enum(["0", "1"]).default("0"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().refine((n) => (PAGE_SIZES as readonly number[]).includes(n)).default(20),
};

const provisionQuery = z
  .object({ from: day, to: day, sort: z.enum(["date", "name", "handler"]).default("date"), ...searchQuery })
  .refine((v) => v.from <= v.to, { message: "시작일이 끝일보다 늦어요.", path: ["to"] });
const visitQuery = z.object({ fy: z.string().regex(/^\d{2}-\d{2}$/), sort: z.enum(["name", "birth", "dates"]).default("name"), ...searchQuery });
const lifeQuery = z.object({ quarter: z.string().regex(/^\d{4}-Q[1-4]$/), sort: z.enum(["date", "name", "birth"]).default("date"), ...searchQuery });
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

/**
 * 찾을 말 정리: 소문자, 공백·하이픈 없앰(예전 앱과 같음). 날짜를 '2026-12-16'·'2026.12.16' 어느 쪽으로 찾아도
 * 맞도록 점도 없앤다. SQL 쪽도 같은 정리.
 */
const norm = (s: string) => normalizeName(s).replaceAll(".", "");
const n = (col: string) => `replace(${nameNormSql(`coalesce(${col}, '')`)}, '.', '')`;

type SearchParams = { q: string; field: string; fq: string; exact: "0" | "1" };

/**
 * 통합 검색(모든 칸 중 하나라도 포함)과 상세 검색(고른 칸, 정확히 일치 또는 포함)을 WHERE 조각으로.
 * fields: 칸 이름 → 그 칸의 글자 식. 목록 칸(품목 이름, 방문일)은 배열 식이라 따로 받는다.
 */
function searchWhere(
  p: SearchParams,
  fields: Record<string, string>,
  arrays: Record<string, string>,
  params: unknown[],
): string {
  const parts: string[] = [];
  const q = norm(p.q);
  if (q) {
    params.push(q);
    const i = params.length;
    const ors = [
      ...Object.values(fields).map((e) => `strpos(${n(e)}, $${i}) > 0`),
      ...Object.values(arrays).map((e) => `EXISTS (SELECT 1 FROM unnest(${e}) AS x(v) WHERE strpos(${n("x.v")}, $${i}) > 0)`),
    ];
    parts.push(`(${ors.join(" OR ")})`);
  }
  const fq = norm(p.fq);
  if (fq && (p.field in fields || p.field in arrays)) {
    params.push(fq);
    const i = params.length;
    const test = (e: string) => (p.exact === "1" ? `${n(e)} = $${i}` : `strpos(${n(e)}, $${i}) > 0`);
    parts.push(p.field in fields ? test(fields[p.field]!) : `EXISTS (SELECT 1 FROM unnest(${arrays[p.field]}) AS x(v) WHERE ${test("x.v")})`);
  }
  return parts.length ? parts.join(" AND ") : "true";
}

const isManager = (req: Request) => req.access!.user.role === "manager";
/** 'YYYY-MM-DD' 0시(KST)의 시각 식. */
const kstStart = (i: number) => `($${i}::date)::timestamp AT TIME ZONE 'Asia/Seoul'`;
const dot = (col: string) => `to_char(${col}, 'YYYY.MM.DD')`;
const tooMany = () => new HttpError(413, "TOO_MANY_ROWS", `한 번에 ${EXPORT_MAX.toLocaleString("ko-KR")}건까지 내려받을 수 있어요. 기간을 줄여 주세요.`);

// ── 제공 내역 ─────────────────────────────────────────

interface ProvisionListRow {
  id: number;
  customer_id: number | null;
  customer_name: string;
  customer_birth: string | null;
  provided_at: Date;
  handled_by: string | null;
  total: string;
  lifelove: boolean;
  version: number;
  total_rows: number;
}

function provisionSql(req: Request, qy: z.infer<typeof provisionQuery>, paged: boolean): { sql: string; params: unknown[] } {
  const params: unknown[] = [qy.from, addDays(qy.to, 1)];
  const join = isManager(req) ? "" : "JOIN customers c ON c.id = p.customer_id AND c.status = '지원'";
  const where = searchWhere(
    qy,
    {
      date: "b.at_text",
      name: "b.customer_name",
      birth: "b.birth_text",
      handler: "b.handled_by",
    },
    { items: "b.item_names" },
    params,
  );
  const order = {
    date: `b.provided_at ${qy.dir}, b.id ${qy.dir}`,
    name: `b.customer_name COLLATE "C" ${qy.dir}, b.provided_at, b.id`,
    handler: `b.handled_by COLLATE "C" ${qy.dir} NULLS LAST, b.provided_at, b.id`,
  }[qy.sort];
  let limit = "";
  if (paged) {
    params.push(qy.pageSize, (qy.page - 1) * qy.pageSize);
    limit = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
  } else {
    limit = `LIMIT ${EXPORT_MAX + 1}`;
  }
  const sql = `
    WITH b AS (
      SELECT p.id, p.customer_id, p.customer_name, p.customer_birth::text AS customer_birth, p.provided_at, p.handled_by, p.total, p.lifelove, p.version,
             to_char(p.provided_at AT TIME ZONE 'Asia/Seoul', 'YYYY.MM.DD HH24:MI') AS at_text,
             ${dot("p.customer_birth")} AS birth_text,
             ARRAY(SELECT i.name FROM provision_items i WHERE i.provision_id = p.id ORDER BY i.id) AS item_names
        FROM provisions p ${join}
       WHERE p.provided_at >= ${kstStart(1)} AND p.provided_at < ${kstStart(2)}
    )
    SELECT b.id, b.customer_id, b.customer_name, b.customer_birth, b.provided_at, b.handled_by, b.total, b.lifelove, b.version,
           count(*) OVER () AS total_rows
      FROM b WHERE ${where}
     ORDER BY ${order}
     ${limit}`;
  return { sql, params };
}

async function provisionItems(db: Queryable, ids: number[]) {
  const m = new Map<number, { name: string; category: string; price: number; quantity: number }[]>();
  if (!ids.length) return m;
  const { rows } = await db.query<{ provision_id: number; name: string; category: string; price: string; quantity: number }>(
    "SELECT provision_id, name, category, price, quantity FROM provision_items WHERE provision_id = ANY($1::bigint[]) ORDER BY id",
    [ids],
  );
  for (const r of rows) {
    const list = m.get(r.provision_id) ?? [];
    list.push({ name: r.name, category: r.category, price: Number(r.price), quantity: r.quantity });
    m.set(r.provision_id, list);
  }
  return m;
}

async function provisionRows(db: Queryable, rows: ProvisionListRow[]) {
  const items = await provisionItems(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    customerId: r.customer_id,
    customerName: r.customer_name,
    customerBirth: r.customer_birth,
    providedAt: r.provided_at.toISOString(),
    handledBy: r.handled_by,
    total: Number(r.total),
    lifelove: r.lifelove,
    version: r.version,
    items: items.get(r.id) ?? [],
  }));
}

// ── 방문 일자 ─────────────────────────────────────────

interface VisitRow {
  key: string;
  customer_id: number | null;
  name: string | null;
  birth: string | null;
  dates: string[];
  total_rows: number;
}

function visitSql(req: Request, qy: z.infer<typeof visitQuery>, paged: boolean) {
  const params: unknown[] = [qy.fy];
  // 지워진 고객의 방문은 이름 없이(예전 앱의 '-') 예전 고객 번호별로 묶는다. 사무직에게는 보이지 않는다.
  const join = isManager(req) ? "LEFT JOIN customers c ON c.id = v.customer_id" : "JOIN customers c ON c.id = v.customer_id AND c.status = '지원'";
  const where = searchWhere(qy, { name: "g.name", birth: "g.birth_text" }, { dates: "g.date_texts" }, params);
  const order = {
    name: `g.name COLLATE "C" ${qy.dir} NULLS LAST, g.birth, g.key`,
    birth: `g.birth ${qy.dir} NULLS LAST, g.name COLLATE "C", g.key`,
    dates: `g.last_date ${qy.dir}, g.name COLLATE "C", g.key`,
  }[qy.sort];
  let limit = `LIMIT ${EXPORT_MAX + 1}`;
  if (paged) {
    params.push(qy.pageSize, (qy.page - 1) * qy.pageSize);
    limit = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
  }
  const sql = `
    WITH g AS (
      SELECT COALESCE('c' || v.customer_id, 'l' || v.legacy_customer_id, 'v' || v.id) AS key,
             v.customer_id, max(c.name) AS name, max(c.birth)::text AS birth, ${dot("max(c.birth)")} AS birth_text,
             array_agg(DISTINCT v.visit_date::text ORDER BY v.visit_date::text) AS dates,
             array_agg(DISTINCT ${dot("v.visit_date")}) AS date_texts,
             max(v.visit_date) AS last_date
        FROM visits v ${join}
       WHERE v.period_key = $1
       GROUP BY 1, 2
    )
    SELECT g.key, g.customer_id, g.name, g.birth, g.dates, count(*) OVER () AS total_rows
      FROM g WHERE ${where}
     ORDER BY ${order}
     ${limit}`;
  return { sql, params };
}

const visitView = (r: VisitRow) => ({ key: r.key, customerId: r.customer_id, name: r.name, birth: r.birth, dates: r.dates });

// ── 생명사랑 ─────────────────────────────────────────

interface LifeRow {
  id: number;
  customer_id: number | null;
  provided_at: Date;
  name: string;
  birth: string | null;
  gender: string | null;
  user_type: string | null;
  category: string | null;
  version: number;
  total_rows: number;
}

function lifeSql(req: Request, qy: z.infer<typeof lifeQuery>, paged: boolean) {
  const manager = isManager(req);
  const params: unknown[] = [qy.quarter];
  const join = manager ? "LEFT JOIN customers c ON c.id = p.customer_id" : "JOIN customers c ON c.id = p.customer_id AND c.status = '지원'";
  // 사무직은 이용자구분·분류를 보지 않는다(설계 3장). 검색에서도 뺀다.
  const fields: Record<string, string> = { name: "l.name", birth: "l.birth_text", gender: "l.gender" };
  if (manager) Object.assign(fields, { userType: "l.user_type", category: "l.category" });
  const where = searchWhere(qy, fields, {}, params);
  const order = {
    date: `l.provided_at ${qy.dir}, l.id ${qy.dir}`,
    name: `l.name COLLATE "C" ${qy.dir}, l.provided_at, l.id`,
    birth: `l.birth ${qy.dir} NULLS LAST, l.provided_at, l.id`,
  }[qy.sort];
  let limit = `LIMIT ${EXPORT_MAX + 1}`;
  if (paged) {
    params.push(qy.pageSize, (qy.page - 1) * qy.pageSize);
    limit = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
  }
  // 이름·생년월일은 지금 고객 정보를 먼저, 고객이 지워졌으면 제공 당시 기록을 쓴다(예전 앱과 같음).
  const sql = `
    WITH l AS (
      SELECT p.id, p.customer_id, p.provided_at, p.version,
             COALESCE(c.name, p.customer_name) AS name,
             COALESCE(c.birth, p.customer_birth)::text AS birth,
             ${dot("COALESCE(c.birth, p.customer_birth)")} AS birth_text,
             c.gender, c.user_type, c.category
        FROM provisions p ${join}
       WHERE p.lifelove AND p.quarter_key = $1
    )
    SELECT l.id, l.customer_id, l.provided_at, l.name, l.birth, l.gender, l.user_type, l.category, l.version, count(*) OVER () AS total_rows
      FROM l WHERE ${where}
     ORDER BY ${order}
     ${limit}`;
  return { sql, params };
}

function lifeView(r: LifeRow, manager: boolean) {
  return {
    id: r.id,
    customerId: r.customer_id,
    providedAt: r.provided_at.toISOString(),
    name: r.name,
    birth: r.birth,
    gender: r.gender,
    version: r.version,
    ...(manager ? { userType: r.user_type ?? "", category: r.category ?? "" } : {}),
  };
}

// ── 날짜별 숫자 ─────────────────────────────────────────

async function dayNumbers(db: Queryable, d: string): Promise<{ visitors: number; items: number }> {
  const { rows } = await db.query<{ visitors: number; items: string | null }>(
    `SELECT (SELECT count(*) FROM visits WHERE visit_date = $1::date)::int AS visitors,
            (SELECT sum(i.quantity) FROM provisions p JOIN provision_items i ON i.provision_id = p.id
              WHERE p.provided_at >= ${kstStart(1)} AND p.provided_at < ${kstStart(2)}) AS items`,
    [d, addDays(d, 1)],
  );
  return { visitors: rows[0]!.visitors, items: Number(rows[0]!.items ?? 0) };
}

export function statsRouter(pool: Pool, deps: AccessDeps, now: () => Date, holidays: HolidayCalendar): Router {
  const r = Router();
  r.use(requireAccess(deps));

  // 상단 숫자. 방문 인원은 고객마다 하루 한 번(방문 기록), 월 방문은 그 달 날마다의 방문 인원을 더한 것(예전 앱과 같음).
  r.get("/overview", async (_req, res) => {
    const today = dayKey(kstDate(now()));
    const { refDay, prevDay, fallback } = await businessDays(holidays, today);
    const { start, end } = monthRange({ year: Number(refDay.slice(0, 4)), month: Number(refDay.slice(5, 7)), day: 1 });
    const [ref, prev, month] = await Promise.all([
      dayNumbers(pool, refDay),
      dayNumbers(pool, prevDay),
      pool.query<{ visitors: number; support: number }>(
        `SELECT (SELECT count(*) FROM visits WHERE visit_date >= $1::date AND visit_date < $2::date)::int AS visitors,
                (SELECT count(*) FROM customers WHERE status = '지원')::int AS support`,
        [start, end],
      ),
    ]);
    res.json({
      refDay,
      prevDay,
      // 공휴일을 받지 못해 주말·근로자의 날만 뺐을 때.
      holidaysUnknown: fallback,
      daily: { visitors: ref.visitors, prevVisitors: prev.visitors, items: ref.items, prevItems: prev.items },
      month: { month: refDay.slice(0, 7), visitors: month.rows[0]!.visitors },
      supportCustomers: month.rows[0]!.support,
    });
  });

  // 그 달 날마다의 방문 인원(모든 날짜, 없으면 0).
  r.get("/month", async (req, res) => {
    const { month } = monthQuery.parse(req.query);
    const { start, end } = monthRange({ year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)), day: 1 });
    const { rows } = await pool.query<{ day: string; visitors: number }>(
      `SELECT d::date::text AS day, (SELECT count(*) FROM visits v WHERE v.visit_date = d::date)::int AS visitors
         FROM generate_series($1::date, $2::date - 1, interval '1 day') AS d
        ORDER BY d`,
      [start, end],
    );
    res.json({ month, days: rows, total: rows.reduce((s, x) => s + x.visitors, 0) });
  });

  r.get("/provisions", async (req, res) => {
    const qy = provisionQuery.parse(req.query);
    const { sql, params } = provisionSql(req, qy, true);
    const { rows } = await pool.query<ProvisionListRow>(sql, params);
    res.json({ provisions: await provisionRows(pool, rows), total: rows[0]?.total_rows ?? (await countOnly(pool, sql, params)), page: qy.page, pageSize: qy.pageSize });
  });

  r.get("/provisions/export", async (req, res) => {
    const qy = provisionQuery.parse(req.query);
    const { sql, params } = provisionSql(req, qy, false);
    const { rows } = await pool.query<ProvisionListRow>(sql, params);
    if (rows.length > EXPORT_MAX) throw tooMany();
    res.json({ provisions: await provisionRows(pool, rows) });
  });

  r.get("/visits", async (req, res) => {
    const qy = visitQuery.parse(req.query);
    const { sql, params } = visitSql(req, qy, true);
    const { rows } = await pool.query<VisitRow>(sql, params);
    res.json({ visits: rows.map(visitView), total: rows[0]?.total_rows ?? (await countOnly(pool, sql, params)), page: qy.page, pageSize: qy.pageSize });
  });

  r.get("/visits/export", async (req, res) => {
    const qy = visitQuery.parse(req.query);
    const { sql, params } = visitSql(req, qy, false);
    const { rows } = await pool.query<VisitRow>(sql, params);
    if (rows.length > EXPORT_MAX) throw tooMany();
    res.json({ visits: rows.map(visitView) });
  });

  r.get("/lifelove", async (req, res) => {
    const qy = lifeQuery.parse(req.query);
    const { sql, params } = lifeSql(req, qy, true);
    const { rows } = await pool.query<LifeRow>(sql, params);
    res.json({
      lifelove: rows.map((x) => lifeView(x, isManager(req))),
      total: rows[0]?.total_rows ?? (await countOnly(pool, sql, params)),
      page: qy.page,
      pageSize: qy.pageSize,
    });
  });

  r.get("/lifelove/export", async (req, res) => {
    const qy = lifeQuery.parse(req.query);
    const { sql, params } = lifeSql(req, qy, false);
    const { rows } = await pool.query<LifeRow>(sql, params);
    if (rows.length > EXPORT_MAX) throw tooMany();
    res.json({ lifelove: rows.map((x) => lifeView(x, isManager(req))) });
  });

  return r;
}

/** 보던 쪽이 끝보다 뒤라 줄이 하나도 없을 때 전체 건수만 다시 센다(화면이 마지막 쪽으로 옮겨 갈 수 있게). */
async function countOnly(db: Queryable, pagedSql: string, params: unknown[]): Promise<number> {
  const inner = pagedSql.replace(/\s+LIMIT \$\d+ OFFSET \$\d+\s*$/, "");
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${inner}) t`, params.slice(0, -2));
  return rows[0]?.n ?? 0;
}
