import { Router } from "express";
import { autoBackupStatus } from "../auto-backup.js";
import { readSnapshot, type Pool } from "../db.js";
import { requireAccess, type AccessDeps } from "../gate.js";
import { addDays, businessDays, recentBusinessDays, type HolidayCalendar } from "../holidays.js";
import { dayKey, kstDate, kstStartSql } from "../kst.js";
import { extraCards, managerNotices, pendingRequests, todaySettings } from "../today.js";

/**
 * 대시보드(8단계). 예전 앱의 첫 화면 카드 넷 가운데 서버가 세는 셋을 한 번에 준다.
 * - 이용 고객 수: 최근 10영업일의 날마다 방문 인원(그래프)과 마지막 영업일(기준일)·그 앞 영업일 비교.
 * - 오늘 제공된 물품: 기준일과 그 앞 영업일의 제공 수량 합, 기준일에 많이 나간 품목 3개(품목 이름별).
 * - 최근 상품 내역: 최근에 추가·수정된 상품 6개.
 * - 요청 카드(#48): 책임자는 처리할 모든 요청, 담당자는 자기 요청만. 알림과 백업 결과는 책임자에게만(담당자 알림은 /api/me/notifications).
 * - 그 직원의 카드 자리와, 켠 더 볼 카드의 숫자(#49).
 * 임박 기준일 카드는 날짜 계산뿐이라 화면이 한다. 날짜는 모두 한국 시간.
 * 숫자는 사람을 드러내지 않으므로 담당자도 모든 고객을 센다(통계 상단 숫자와 같음).
 */
const DASHBOARD_DAYS = 10;
const TOP_ITEMS = 3;
const RECENT_PRODUCTS = 6;

/** 'YYYY-MM-DD' 0시(KST)의 시각 식. */
const ITEMS_SQL = `SELECT sum(i.quantity) FROM provisions p JOIN provision_items i ON i.provision_id = p.id
                    WHERE p.provided_at >= ${kstStartSql(1)} AND p.provided_at < ${kstStartSql(2)}`;

export function dashboardRouter(pool: Pool, deps: AccessDeps, now: () => Date, holidays: HolidayCalendar, autoBackupAt?: number): Router {
  const r = Router();
  r.use(requireAccess(deps));

  r.get("/", async (req, res) => {
    const user = req.access!.user;
    const at = now();
    const today = dayKey(kstDate(at));
    const [{ refDay, prevDay, fallback: f1 }, { days, fallback: f2 }] = await Promise.all([
      businessDays(holidays, today),
      recentBusinessDays(holidays, today, DASHBOARD_DAYS),
    ]);
    const out = await readSnapshot(pool, async (c) => {
      const visits = await c.query<{ day: string; visitors: number }>(
        `SELECT visit_date::text AS day, count(*)::int AS visitors FROM visits WHERE visit_date = ANY($1::date[]) GROUP BY visit_date`,
        [[...new Set([...days, refDay, prevDay])]],
      );
      const byDay = new Map(visits.rows.map((v) => [v.day, v.visitors]));
      const totals = async (d: string) => Number((await c.query<{ sum: string | null }>(ITEMS_SQL, [d, addDays(d, 1)])).rows[0]!.sum ?? 0);
      const top = await c.query<{ name: string; qty: string }>(
        `SELECT i.name, sum(i.quantity) AS qty FROM provisions p JOIN provision_items i ON i.provision_id = p.id
          WHERE p.provided_at >= ${kstStartSql(1)} AND p.provided_at < ${kstStartSql(2)}
          GROUP BY i.name ORDER BY sum(i.quantity) DESC, i.name COLLATE "C" LIMIT ${TOP_ITEMS}`,
        [refDay, addDays(refDay, 1)],
      );
      const recent = await c.query<{ id: number; name: string; updated_at: Date }>(
        `SELECT id, name, updated_at FROM products ORDER BY updated_at DESC, id DESC LIMIT ${RECENT_PRODUCTS}`,
      );
      const settings = await todaySettings(c, user.id);
      return {
        settings,
        extras: await extraCards(c, settings.extras, { refDay, today }, at),
        requests: await pendingRequests(c, user),
        ...(user.role === "manager" ? { notices: await managerNotices(c), autoBackup: await autoBackupStatus(c, at, autoBackupAt) } : {}),
        visits: days.map((d) => ({ day: d, visitors: byDay.get(d) ?? 0 })),
        visitors: byDay.get(refDay) ?? 0,
        prevVisitors: byDay.get(prevDay) ?? 0,
        items: await totals(refDay),
        prevItems: await totals(prevDay),
        topItems: top.rows.map((t) => ({ name: t.name, qty: Number(t.qty) })),
        recentProducts: recent.rows.map((p) => ({ id: p.id, name: p.name, updatedAt: p.updated_at.toISOString() })),
      };
    });
    res.json({ refDay, prevDay, holidaysUnknown: f1 || f2, ...out });
  });

  return r;
}
