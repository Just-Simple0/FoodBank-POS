import { Router, type Request } from "express";
import { z } from "zod";
import { audit } from "../access.js";
import { chosungPattern } from "../chosung.js";
import { NAME_NORM_SQL, nameNormSql, normalizeName } from "../customer-data.js";
import { readSnapshot as snapshot, type Pool, type Queryable } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { idParam, rowIdText } from "../input.js";
import { addDays, businessDays, type HolidayCalendar } from "../holidays.js";
import { dayKey, kstDate, kstStartSql, monthRange } from "../kst.js";
import { handlerNameSql, listHandlers, waitingRequest } from "../provision-store.js";
import { text } from "../text.js";
import { monthNumbers } from "../today.js";
import { monthVisit } from "./customers.js";
import { escapeLike } from "./products.js";

/**
 * 통계(6단계). 예전 앱의 통계 화면과 같은 숫자·표를 낸다.
 * - 상단 숫자: 기준일(오늘 또는 바로 앞 영업일)의 방문 인원·제공 수량과 그 앞 영업일 비교, 그 달 방문 인원, 방문률.
 * - 표: 기간별 제공 내역, 기간별 고객 방문 일자, 분기별 생명사랑 제공.
 * 담당자는 지원 중인 고객의 기록만 본다(설계 3장). 합계 숫자는 사람을 드러내지 않으므로 모두 센다.
 */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "날짜가 잘못됐어요.");
const PAGE_SIZES = [10, 20, 50, 100] as const;
/** 엑셀로 한 번에 내려받을 수 있는 최대 줄 수(서버 메모리 보호). 제공 내역은 품목 줄과 소계 줄을 센다. */
export const EXPORT_MAX = 50_000;

const searchQuery = {
  q: text().pipe(z.string().trim().max(60)).default(""),
  /** 상세 검색: 고를 칸과 찾을 말. 정확히 일치는 모든 칸(q)과 고른 칸(fq)에 모두 쓴다. */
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
const visitQuery = z
  .object({ from: day, to: day, sort: z.enum(["name", "birth", "dates"]).default("name"), ...searchQuery })
  .refine((v) => v.from <= v.to, { message: "시작일이 끝일보다 늦어요.", path: ["to"] });
const visitDayQuery = z.object({ customerId: rowIdText, day });
const candidateQuery = z.object({ q: text().pipe(z.string().trim().min(1).max(30)) });
const lifeQuery = z.object({ quarter: z.string().regex(/^\d{4}-Q[1-4]$/), sort: z.enum(["date", "name", "birth"]).default("date"), ...searchQuery });
const monthQuery = z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) });

/**
 * 찾을 말 정리: 소문자, 공백·하이픈 없앰(예전 앱과 같음). 날짜를 '2026-12-16'·'2026.12.16' 어느 쪽으로 찾아도
 * 맞도록 점도 없앤다. SQL 쪽도 같은 정리.
 */
const norm = (s: string) => normalizeName(s).replaceAll(".", "");
const n = (col: string) => `replace(${nameNormSql(`coalesce(${col}, '')`)}, '.', '')`;
/** 날짜 칸의 SQL 쪽 정리(시각의 ':'도 뺀다). */
const nd = (col: string) => `replace(${n(col)}, ':', '')`;

/**
 * 날짜 칸에 쓰는 정리. 화면이 보여 주는 '1950. 1. 2.'처럼 한 자리 월·일도 두 자리로 맞춘다
 * (숫자와 구분 기호만 있고 숫자 묶음이 둘 이상일 때). 시각의 ':'도 뺀다. 나머지는 norm과 같다.
 */
function normDate(s: string): string {
  const groups = s.match(/\d+/g);
  if (!groups || groups.length < 2 || !/^[\d\s.\-/:]+$/.test(s.trim())) return norm(s).replaceAll(":", "");
  return groups.map((g, i) => (i > 0 || g.length !== 4) && g.length === 1 ? `0${g}` : g).join("");
}

type SearchParams = { q: string; field: string; fq: string; exact: "0" | "1" };

/** 찾을 수 있는 칸. date가 참이면 날짜 칸(normDate로 정리). exact는 정확히 일치에 쓸 다른 식(제공일시의 날짜만 등). */
interface SearchField {
  expr: string;
  array?: boolean;
  date?: boolean;
  /** 이름 칸(고객·상품·직원). 초성으로도 찾는다(#104). */
  name?: boolean;
  exact?: string;
}

/**
 * 통합 검색(모든 칸 중 하나라도 포함, 정확히 일치면 하나라도 같음)과 상세 검색(고른 칸, 정확히 일치 또는 포함)을 WHERE 조각으로.
 * 목록 칸(품목 이름, 방문일)은 배열 식이라 unnest로 본다. 칸 이름은 이 목록에 있는 것만 받는다.
 */
function searchWhere(p: SearchParams, fields: Record<string, SearchField>, params: unknown[]): string {
  const parts: string[] = [];
  // 쓰는 값만, 같은 값은 한 번만 넣는다(쓰지 않는 자리가 있으면 PostgreSQL이 형을 몰라 오류를 낸다).
  const at = new Map<string, string>();
  const param = (v: string) => {
    if (!at.has(v)) at.set(v, `$${params.push(v)}`);
    return at.get(v)!;
  };
  const onField = (f: SearchField, cond: (e: string) => string) =>
    f.array ? `EXISTS (SELECT 1 FROM unnest(${f.expr}) AS x(v) WHERE ${cond("x.v")})` : cond(f.expr);
  /** 한 칸이 찾을 말과 맞는지: 정확히 일치 또는 포함. 이름 칸은 초성으로도 본다(적힌 글자 그대로도 맞는다). */
  const match = (f: SearchField, q: string) => {
    const initials = f.name ? chosungPattern(norm(q)) : null;
    if (initials) {
      const re = param(p.exact === "1" ? `^${initials}$` : initials);
      return onField(f, (e) => `${n(e)} ~ ${re}`);
    }
    const ne = f.date ? nd : n;
    const i = param(f.date ? normDate(q) : norm(q));
    return p.exact === "1"
      ? onField(f, (e) => (f.exact ? `(${ne(e)} = ${i} OR ${ne(f.exact)} = ${i})` : `${ne(e)} = ${i}`))
      : onField(f, (e) => `strpos(${ne(e)}, ${i}) > 0`);
  };
  if (norm(p.q)) parts.push(`(${Object.values(fields).map((f) => match(f, p.q)).join(" OR ")})`);
  const f = Object.hasOwn(fields, p.field) ? fields[p.field] : undefined;
  if (f && (f.date ? normDate(p.fq) : norm(p.fq))) parts.push(match(f, p.fq));
  return parts.length ? parts.join(" AND ") : "true";
}

const provisionNotFound = () => new HttpError(404, "PROVISION_NOT_FOUND", "제공 기록을 찾지 못했어요.");
/** 고객 찾기 목록의 최대 줄 수(창구의 고객 찾기와 같다). */
const CANDIDATE_MAX = 20;

const isManager = (req: Request) => req.access!.user.role === "manager";
/** 'YYYY-MM-DD' 0시(KST)의 시각 식. */
const dot = (col: string) => `to_char(${col}, 'YYYY.MM.DD')`;
const tooMany = (max: number, unit: string, hint: string) =>
  new HttpError(413, "TOO_MANY_ROWS", `한 번에 ${max.toLocaleString("ko-KR")}${unit}까지 내려받을 수 있어요. ${hint}`);


// ── 제공 내역 ─────────────────────────────────────────

interface ProvisionListRow {
  id: number;
  customer_id: number | null;
  customer_name: string;
  customer_birth: string | null;
  provided_at: Date;
  handled_by: string | null;
  handler_name: string | null;
  total: string;
  lifelove: boolean;
  version: number;
  note: string;
}
interface ProvisionPageRow extends ProvisionListRow {
  item_count: number;
  total_rows: number;
}

/** 엑셀에서 제공 한 건이 차지하는 줄: 품목마다 한 줄(없으면 빈 줄 하나)과 소계 줄. */
const provisionSheetLines = (rows: { item_count: number }[]) => rows.reduce((n, r) => n + Math.max(r.item_count, 1) + 1, 0);

function provisionSql(req: Request, qy: z.infer<typeof provisionQuery>, paged: boolean, max = EXPORT_MAX): { sql: string; params: unknown[] } {
  const params: unknown[] = [qy.from, addDays(qy.to, 1)];
  const join = isManager(req) ? "" : "JOIN customers c ON c.id = p.customer_id AND c.status = '지원'";
  const where = searchWhere(
    qy,
    {
      date: { expr: "b.at_text", date: true, exact: "b.day_text" },
      name: { expr: "b.customer_name", name: true },
      birth: { expr: "b.birth_text", date: true },
      items: { expr: "b.item_names", array: true, name: true },
      // 화면에 보이는 이름으로도, 적힌 계정으로도 찾는다.
      handler: { expr: "ARRAY[b.handler_name, b.handled_by]", array: true, name: true },
    },
    params,
  );
  const order = {
    date: `b.provided_at ${qy.dir}, b.id ${qy.dir}`,
    name: `b.customer_name COLLATE "C" ${qy.dir}, b.provided_at, b.id`,
    handler: `COALESCE(b.handler_name, b.handled_by) COLLATE "C" ${qy.dir} NULLS LAST, b.provided_at, b.id`,
  }[qy.sort];
  let limit = "";
  if (paged) {
    params.push(qy.pageSize, (qy.page - 1) * qy.pageSize);
    limit = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
  } else {
    limit = `LIMIT ${max + 1}`;
  }
  const sql = `
    WITH b AS (
      SELECT p.id, p.customer_id, p.customer_name, p.customer_birth::text AS customer_birth, p.provided_at, p.handled_by, ${handlerNameSql("p.handled_by")} AS handler_name, p.total, p.lifelove, p.version, p.note,
             to_char(p.provided_at AT TIME ZONE 'Asia/Seoul', 'YYYY.MM.DD HH24:MI') AS at_text,
             to_char(p.provided_at AT TIME ZONE 'Asia/Seoul', 'YYYY.MM.DD') AS day_text,
             ${dot("p.customer_birth")} AS birth_text,
             ARRAY(SELECT i.name FROM provision_items i WHERE i.provision_id = p.id ORDER BY i.id) AS item_names
        FROM provisions p ${join}
       WHERE p.provided_at >= ${kstStartSql(1)} AND p.provided_at < ${kstStartSql(2)}
    )
    SELECT b.id, b.customer_id, b.customer_name, b.customer_birth, b.provided_at, b.handled_by, b.handler_name, b.total, b.lifelove, b.version, b.note,
           cardinality(b.item_names) AS item_count, count(*) OVER () AS total_rows
      FROM b WHERE ${where}
     ORDER BY ${order}
     ${limit}`;
  return { sql, params };
}

/** 조건에 맞는 제공 몇 건(한 건 보기, 방문한 날 보기). 담당자는 지원 중인 고객 것만. */
function fewProvisionsSql(req: Request, where: string): string {
  const join = isManager(req) ? "" : "JOIN customers c ON c.id = p.customer_id AND c.status = '지원'";
  return `
    SELECT p.id, p.customer_id, p.customer_name, p.customer_birth::text AS customer_birth, p.provided_at, p.handled_by, ${handlerNameSql("p.handled_by")} AS handler_name, p.total, p.lifelove, p.version, p.note
      FROM provisions p ${join}
     WHERE ${where}
     ORDER BY p.provided_at, p.id`;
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
    handlerName: r.handler_name,
    total: Number(r.total),
    lifelove: r.lifelove,
    version: r.version,
    note: r.note,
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

function visitSql(req: Request, qy: z.infer<typeof visitQuery>, paged: boolean, max = EXPORT_MAX) {
  const params: unknown[] = [qy.from, qy.to];
  // 지워진 고객의 방문은 이름 없이(예전 앱의 '-') 지우기 전 고객 번호(옮겨 온 기록은 예전 앱 고객 번호)별로 묶는다. 담당자에게는 보이지 않는다.
  const join = isManager(req) ? "LEFT JOIN customers c ON c.id = v.customer_id" : "JOIN customers c ON c.id = v.customer_id AND c.status = '지원'";
  const where = searchWhere(qy, { name: { expr: "g.name", name: true }, birth: { expr: "g.birth_text", date: true }, dates: { expr: "g.date_texts", array: true, date: true } }, params);
  const order = {
    name: `g.name COLLATE "C" ${qy.dir} NULLS LAST, g.birth, g.key`,
    birth: `g.birth ${qy.dir} NULLS LAST, g.name COLLATE "C", g.key`,
    dates: `g.last_date ${qy.dir}, g.name COLLATE "C", g.key`,
  }[qy.sort];
  let limit = `LIMIT ${max + 1}`;
  if (paged) {
    params.push(qy.pageSize, (qy.page - 1) * qy.pageSize);
    limit = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
  }
  const sql = `
    WITH g AS (
      SELECT COALESCE('c' || v.customer_id, 'f' || v.former_customer_id, 'l' || v.legacy_customer_id, 'v' || v.id) AS key,
             v.customer_id, max(c.name) AS name, max(c.birth)::text AS birth, ${dot("max(c.birth)")} AS birth_text,
             array_agg(DISTINCT v.visit_date::text ORDER BY v.visit_date::text) AS dates,
             array_agg(DISTINCT ${dot("v.visit_date")}) AS date_texts,
             max(v.visit_date) AS last_date
        FROM visits v ${join}
       WHERE v.visit_date >= $1::date AND v.visit_date <= $2::date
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

function lifeSql(req: Request, qy: z.infer<typeof lifeQuery>, paged: boolean, max = EXPORT_MAX) {
  const manager = isManager(req);
  const params: unknown[] = [qy.quarter];
  const join = manager ? "LEFT JOIN customers c ON c.id = p.customer_id" : "JOIN customers c ON c.id = p.customer_id AND c.status = '지원'";
  // 담당자는 이용자구분·분류를 보지 않는다(설계 3장). 검색에서도 뺀다.
  const fields: Record<string, SearchField> = { name: { expr: "l.name", name: true }, birth: { expr: "l.birth_text", date: true }, date: { expr: "l.at_text", date: true, exact: "l.day_text" }, gender: { expr: "l.gender" } };
  if (manager) Object.assign(fields, { userType: { expr: "l.user_type" }, category: { expr: "l.category" } });
  const where = searchWhere(qy, fields, params);
  const order = {
    date: `l.provided_at ${qy.dir}, l.id ${qy.dir}`,
    name: `l.name COLLATE "C" ${qy.dir}, l.provided_at, l.id`,
    birth: `l.birth ${qy.dir} NULLS LAST, l.provided_at, l.id`,
  }[qy.sort];
  let limit = `LIMIT ${max + 1}`;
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
             to_char(p.provided_at AT TIME ZONE 'Asia/Seoul', 'YYYY.MM.DD HH24:MI') AS at_text,
             to_char(p.provided_at AT TIME ZONE 'Asia/Seoul', 'YYYY.MM.DD') AS day_text,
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
              WHERE p.provided_at >= ${kstStartSql(1)} AND p.provided_at < ${kstStartSql(2)}) AS items`,
    [d, addDays(d, 1)],
  );
  return { visitors: rows[0]!.visitors, items: Number(rows[0]!.items ?? 0) };
}

export function statsRouter(pool: Pool, deps: AccessDeps, now: () => Date, holidays: HolidayCalendar, exportMax = EXPORT_MAX): Router {
  const r = Router();
  r.use(requireAccess(deps));

  /** 엑셀로 한꺼번에 내려받은 것을 감사 기록에 남긴다: 누가, 어느 기간을, 몇 건. 찾은 말은 고객 이름일 수 있어 적지 않는다. */
  const exported = (req: Request, type: string, data: { count: number; [period: string]: unknown }) => audit(pool, type, req.access!.user.tailscale_login, data);

  /** 방문 일자의 기간. 오늘 뒤는 받지 않는다. */
  const visitRange = (req: Request) => {
    const qy = visitQuery.parse(req.query);
    if (qy.to > dayKey(kstDate(now()))) throw new HttpError(400, "FUTURE_DAY", "오늘 뒤의 날짜는 고를 수 없어요.");
    return qy;
  };

  // 상단 숫자. 방문 인원은 고객마다 하루 한 번(방문 기록), 월 방문은 그 달 날마다의 방문 인원을 더한 것(예전 앱과 같음).
  r.get("/overview", async (_req, res) => {
    const today = dayKey(kstDate(now()));
    const { refDay, prevDay, fallback } = await businessDays(holidays, today);
    const [ref, prev, month] = await Promise.all([
      dayNumbers(pool, refDay),
      dayNumbers(pool, prevDay),
      monthNumbers(pool, refDay),
    ]);
    res.json({
      refDay,
      prevDay,
      // 공휴일을 받지 못해 주말·근로자의 날만 뺐을 때.
      holidaysUnknown: fallback,
      daily: { visitors: ref.visitors, prevVisitors: prev.visitors, items: ref.items, prevItems: prev.items },
      month: { month: month.month, visitors: month.visitors },
      supportCustomers: month.supportCustomers,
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
    const out = await snapshot(pool, async (c) => {
      const { rows } = await c.query<ProvisionPageRow>(sql, params);
      return { provisions: await provisionRows(c, rows), total: rows[0]?.total_rows ?? (await countOnly(c, sql, params)) };
    });
    res.json({ ...out, page: qy.page, pageSize: qy.pageSize });
  });

  r.get("/provisions/export", async (req, res) => {
    const qy = provisionQuery.parse(req.query);
    const { sql, params } = provisionSql(req, qy, false, exportMax);
    const provisions = await snapshot(pool, async (c) => {
      const { rows } = await c.query<ProvisionPageRow>(sql, params);
      // 품목을 읽기 전에 엑셀 줄 수로 막는다(제공 한 건이 품목 줄과 소계 줄로 펼쳐진다).
      if (rows.length > exportMax || provisionSheetLines(rows) > exportMax) throw tooMany(exportMax, "줄", "기간을 줄이거나 검색으로 좁혀 주세요.");
      return provisionRows(c, rows);
    });
    await exported(req, "provision_export", { from: qy.from, to: qy.to, count: provisions.length });
    res.json({ provisions });
  });

  // 제공 한 건(주소로 바로 연 판, 방문 일자에서 연 제공).
  // 처리자를 고를 직원 명단(제공 내역 고치기). 이름은 기록에 이미 보이는 것이라 담당자도 본다.
  r.get("/handlers", async (_req, res) => {
    res.json({ handlers: await listHandlers(pool) });
  });

  r.get("/provisions/:id", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const out = await snapshot(pool, async (c) => {
      const { rows } = await c.query<ProvisionListRow>(fewProvisionsSql(req, "p.id = $1"), [id]);
      const provision = (await provisionRows(c, rows))[0];
      if (!provision) throw provisionNotFound();
      const cust = await c.query<{ id: number; gender: string | null; phone: string | null }>("SELECT id, gender, phone_primary AS phone FROM customers WHERE id = $1", [provision.customerId]);
      // 담당자가 헛걸음하지 않게, 기다리는 승인 요청이 있으면 판을 열 때 알린다.
      const waiting = isManager(req) ? null : await waitingRequest(c, id);
      return { provision, customer: cust.rows[0] ?? null, waiting };
    });
    res.json(out);
  });

  // 이 제공을 옮겨 줄 고객 찾기: 이름 앞부분으로 지원 중인 고객만. 이 제공의 달에 이미 받은 고객은 그 날짜(receivedOn)와,
  // 고객을 맞바꿀 수 있는 그달의 제공(swaps)을 함께 준다. 이 제공의 고객이 지워졌거나 지원 중이 아니면 맞바꿀 수 없어 비운다.
  r.get("/provisions/:id/candidates", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { q } = candidateQuery.parse(req.query);
    const name = normalizeName(q);
    const customers = await snapshot(pool, async (c) => {
      const target = (await c.query<ProvisionListRow>(fewProvisionsSql(req, "p.id = $1"), [id])).rows[0];
      if (!target) throw provisionNotFound();
      if (!name) return [];
      const { rows } = await c.query<{ id: number; name: string; birth: string | null; gender: string | null; phone: string | null }>(
        `SELECT id, name, birth::text AS birth, gender, phone_primary AS phone
           FROM customers
          WHERE status = '지원' AND id IS DISTINCT FROM $3 AND ${NAME_NORM_SQL} LIKE $1 || '%'
          ORDER BY ${NAME_NORM_SQL} = $2 DESC, name COLLATE "C", birth NULLS LAST, id
          LIMIT ${CANDIDATE_MAX}`,
        [escapeLike(name), name, target.customer_id],
      );
      const out = [];
      // 저장할 때와 같은 규칙(checkNewCustomerLimits)으로 본다.
      for (const x of rows) out.push({ ...x, receivedOn: await monthVisit(c, x.id, target.provided_at) });
      const giver = await c.query("SELECT 1 FROM customers WHERE id = $1 AND status = '지원'", [target.customer_id]);
      const month = monthRange(kstDate(target.provided_at));
      const theirs = giver.rowCount
        ? await provisionRows(
            c,
            (
              await c.query<ProvisionListRow>(
                fewProvisionsSql(req, `p.customer_id = ANY($1::bigint[]) AND p.provided_at >= ${kstStartSql(2)} AND p.provided_at < ${kstStartSql(3)}`),
                [out.filter((x) => x.receivedOn !== null).map((x) => x.id), month.start, month.end],
              )
            ).rows,
          )
        : [];
      return out.map((x) => ({
        ...x,
        swaps: theirs.filter((p) => p.customerId === x.id).map((p) => ({ id: p.id, version: p.version, providedAt: p.providedAt, lifelove: p.lifelove, total: p.total, items: p.items.map(({ name, quantity }) => ({ name, quantity })) })),
      }));
    });
    res.json({ customers });
  });

  r.get("/visits", async (req, res) => {
    const qy = visitRange(req);
    const { sql, params } = visitSql(req, qy, true);
    const { rows } = await pool.query<VisitRow>(sql, params);
    res.json({ visits: rows.map(visitView), total: rows[0]?.total_rows ?? (await countOnly(pool, sql, params)), page: qy.page, pageSize: qy.pageSize });
  });

  // 그 고객이 그날 받은 제공(시각 순). 하루에 둘이면 모두, 없으면 빈 목록. 담당자에게 지원 중이 아닌 고객은 없는 고객과 똑같이 빈 목록.
  r.get("/visits/day", async (req, res) => {
    const qy = visitDayQuery.parse(req.query);
    const provisions = await snapshot(pool, async (c) => {
      const where = `p.customer_id = $1 AND p.provided_at >= ${kstStartSql(2)} AND p.provided_at < ${kstStartSql(3)}`;
      const { rows } = await c.query<ProvisionListRow>(fewProvisionsSql(req, where), [qy.customerId, qy.day, addDays(qy.day, 1)]);
      return provisionRows(c, rows);
    });
    res.json({ provisions });
  });

  r.get("/visits/export", async (req, res) => {
    const qy = visitRange(req);
    const { sql, params } = visitSql(req, qy, false, exportMax);
    const { rows } = await pool.query<VisitRow>(sql, params);
    if (rows.length > exportMax) throw tooMany(exportMax, "명", "기간을 줄이거나 검색으로 좁혀 주세요.");
    await exported(req, "visit_export", { from: qy.from, to: qy.to, count: rows.length });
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
    const { sql, params } = lifeSql(req, qy, false, exportMax);
    const { rows } = await pool.query<LifeRow>(sql, params);
    if (rows.length > exportMax) throw tooMany(exportMax, "건", "검색으로 좁혀 주세요.");
    await exported(req, "lifelove_export", { quarter: qy.quarter, count: rows.length });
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
