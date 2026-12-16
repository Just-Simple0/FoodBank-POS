import { Router } from "express";
import { z } from "zod";
import type { Pool, Queryable } from "../db.js";
import { HttpError } from "../errors.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { kstDate, monthRange, quarterKey } from "../kst.js";
import { escapeLike, text } from "./products.js";

/** 이름 비교용: 소문자, 공백·하이픈 없앰(예전 앱과 같음). */
export const NAME_NORM_SQL = "regexp_replace(lower(name), '[[:space:]-]', '', 'g')";
export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/[\s-]/g, "");
}

const searchQuery = z.object({ q: text().pipe(z.string().trim().min(1).max(30)) });
const idParam = z.object({ id: z.coerce.number().int().positive() });

interface CustomerRow {
  id: number;
  name: string;
  birth: string | null;
  gender: string | null;
  status: string;
  region1: string;
  phone_primary: string | null;
  note: string;
}

/** 이번 달 방문(제공) 여부. 옛 기록은 방문표에만 있거나 제공표에만 있을 수 있어 둘 다 본다. */
export async function monthVisit(db: Queryable, customerId: number, now: Date): Promise<string | null> {
  const { start, end } = monthRange(kstDate(now));
  const { rows } = await db.query<{ day: string }>(
    `SELECT day FROM (
        SELECT visit_date AS day FROM visits WHERE customer_id = $1 AND visit_date >= $2::date AND visit_date < $3::date
        UNION ALL
        SELECT (provided_at AT TIME ZONE 'Asia/Seoul')::date FROM provisions
         WHERE customer_id = $1
           AND provided_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Seoul'
           AND provided_at <  ($3::date)::timestamp AT TIME ZONE 'Asia/Seoul'
     ) v ORDER BY day LIMIT 1`,
    [customerId, start, end],
  );
  return rows[0]?.day ?? null;
}

export async function lifeloveInQuarter(db: Queryable, customerId: number, quarter: string): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM provisions WHERE customer_id = $1 AND lifelove AND quarter_key = $2 LIMIT 1", [
    customerId,
    quarter,
  ]);
  return rows.length > 0;
}

export function customersRouter(pool: Pool, deps: AccessDeps, now: () => Date): Router {
  const r = Router();
  r.use(requireAccess(deps));

  // 물품 제공용 고객 찾기: 지원 중인 고객만, 이름 앞부분으로. 동명이인은 화면에서 생년월일·전화로 고른다.
  r.get("/search", async (req, res) => {
    const { q } = searchQuery.parse(req.query);
    const norm = normalizeName(q);
    if (!norm) {
      res.json({ customers: [] });
      return;
    }
    const { rows } = await pool.query<CustomerRow>(
      `SELECT id, name, birth, gender, status, region1, phone_primary, note
         FROM customers
        WHERE status = '지원' AND ${NAME_NORM_SQL} LIKE $1 || '%'
        ORDER BY ${NAME_NORM_SQL} = $2 DESC, name COLLATE "C", birth NULLS LAST, id
        LIMIT 20`,
      [escapeLike(norm), norm],
    );
    res.json({ customers: rows.map(searchView) });
  });

  // 제공 화면에 띄울 고객 정보와 이번 달 방문·이번 분기 생명사랑 여부.
  r.get("/:id/provision-status", async (req, res) => {
    const { id } = idParam.parse(req.params);
    const { rows } = await pool.query<CustomerRow>(
      "SELECT id, name, birth, gender, status, region1, phone_primary, note FROM customers WHERE id = $1",
      [id],
    );
    const c = rows[0];
    // 사무직은 지원 중인 고객만 본다(설계 3장).
    if (!c || (c.status !== "지원" && req.access!.user.role !== "manager")) {
      throw new HttpError(404, "CUSTOMER_NOT_FOUND", "고객을 찾지 못했어요.");
    }
    const at = now();
    const quarter = quarterKey(kstDate(at));
    const [visitedOn, lifelove, last] = await Promise.all([
      monthVisit(pool, id, at),
      lifeloveInQuarter(pool, id, quarter),
      pool.query<{ provided_at: Date; total: string }>(
        "SELECT provided_at, total FROM provisions WHERE customer_id = $1 ORDER BY provided_at DESC LIMIT 1",
        [id],
      ),
    ]);
    const lastRow = last.rows[0];
    res.json({
      // 이용자구분·분류는 사무직에게 숨기는 열이라 여기서는 내보내지 않는다.
      customer: { ...searchView(c), status: c.status, note: c.note },
      visitedThisMonth: visitedOn,
      lifeloveThisQuarter: lifelove,
      quarter,
      lastProvision: lastRow ? { providedAt: lastRow.provided_at.toISOString(), total: Number(lastRow.total) } : null,
    });
  });

  return r;
}

function searchView(c: CustomerRow) {
  return { id: c.id, name: c.name, birth: c.birth, gender: c.gender, region1: c.region1, phone: c.phone_primary };
}
