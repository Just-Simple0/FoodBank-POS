import { parseBirth, tidyName } from "../customer-data.js";
import type { Pool } from "../db.js";
import { checkExportDir, cleanText, itemQty, itemsSum, kstDay, legacyPerson, legacyUid, num, productPrice, provisionTooBig, provisionTotal, readCollection, str, tenth, when, type LegacyDoc } from "./data.js";

/**
 * 옮긴 뒤 내보내기 폴더와 DB를 맞춰 본다. 결과에는 개수·합계·새 DB 번호·맞음/다름만 있고 개인정보는 없다.
 * '참고'는 예전 앱의 캐시나 오류 때문에 달라도 될 수 있는 항목이라 실패로 세지 않는다.
 */

export interface VerifyCheck {
  name: string;
  ok: boolean;
  detail: string;
  /** 달라도 실패로 세지 않는 참고 항목. */
  info?: boolean;
}

export async function verifyLegacy(pool: Pool, dir: string, opts: { sample: number; random?: () => number; now: Date }): Promise<VerifyCheck[]> {
  checkExportDir(dir);
  const out: VerifyCheck[] = [];
  const check = (name: string, ok: boolean, detail: string, info = false) => out.push({ name, ok, detail, ...(info ? { info } : {}) });
  const one = async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0] as T;
  const legacyIds = async (table: string) =>
    new Set((await pool.query<{ legacy_id: string }>(`SELECT legacy_id FROM ${table} WHERE legacy_id IS NOT NULL`)).rows.map((r) => r.legacy_id));

  const ex = {
    customers: readCollection(dir, "customers"),
    products: readCollection(dir, "products"),
    provisions: readCollection(dir, "provisions"),
    users: readCollection(dir, "users"),
    approvals: readCollection(dir, "approvals"),
    customerLogs: readCollection(dir, "customerLogs"),
    adminActions: readCollection(dir, "adminActions"),
    statsDaily: readCollection(dir, "stats_daily"),
  };
  const provAt = (p: LegacyDoc) => when(p.timestamp) ?? when(p.createdAt) ?? when(p.updatedAt);
  const validProducts = ex.products.filter((p) => productPrice(p.price) !== null);
  const validProvisions = ex.provisions.filter((p) => provAt(p) && !provisionTooBig(p));

  // 1) 건수와 문서마다 옮겨졌는지
  const same = async (label: string, table: string, docs: LegacyDoc[], skipped: number) => {
    const ids = await legacyIds(table);
    const missing = docs.filter((d) => !ids.has(d._id)).length;
    check(`${label} 건수`, ids.size === docs.length && missing === 0, `옮길 것 ${docs.length}${skipped ? `(못 옮김 ${skipped}건 제외)` : ""} / DB ${ids.size}, 빠진 것 ${missing}`);
  };
  await same("고객", "customers", ex.customers, 0);
  await same("상품", "products", validProducts, ex.products.length - validProducts.length);
  await same("제공 기록", "provisions", validProvisions, ex.provisions.length - validProvisions.length);
  await same("승인 요청", "approvals", ex.approvals, 0);
  {
    const { n } = await one<{ n: number }>("SELECT count(*)::int AS n FROM users WHERE legacy_uid IS NOT NULL");
    const uids = new Set(ex.users.map(legacyUid)).size;
    check("예전 계정 건수", n === uids, `내보낸 ${uids}${uids < ex.users.length ? `(같은 uid ${ex.users.length - uids}건 제외)` : ""} / DB ${n}`);
    const { n: logs } = await one<{ n: number }>("SELECT count(*)::int AS n FROM audit_logs WHERE source LIKE 'legacy%'");
    const exLogs = ex.customerLogs.length + ex.adminActions.length;
    check("예전 기록 건수", logs === exLogs, `내보낸 ${exLogs} / DB ${logs}`);
  }

  // 2) 점수 합계, 품목 수량 합계(예전 문서마다 소수 첫째 자리로)
  {
    const itemsOf = (p: LegacyDoc) => (Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : []);
    const qtyOf = (it: Record<string, unknown>) => itemQty(it && typeof it === "object" ? it : {}).quantity;
    const sumOf = (p: LegacyDoc) => itemsSum(p.items);
    let exTotal = 0;
    let exQty = 0;
    for (const p of validProvisions) {
      const t = provisionTotal(p.total);
      exTotal += t === null ? sumOf(p) : tenth(t);
      exQty += itemsOf(p).reduce((s, it) => s + qtyOf(it), 0);
    }
    const r = await one<{ t: string; q: number }>(
      `SELECT COALESCE(sum(total), 0)::text AS t,
              (SELECT COALESCE(sum(i.quantity), 0)::int FROM provision_items i JOIN provisions p ON p.id = i.provision_id WHERE p.legacy_id IS NOT NULL) AS q
         FROM provisions WHERE legacy_id IS NOT NULL`,
    );
    check("제공 점수 합계", Math.abs(Number(r.t) - exTotal) < 0.05, `내보낸 ${tenth(exTotal)} / DB ${Number(r.t)}`);
    check("제공 품목 수량 합계", r.q === exQty, `내보낸 ${exQty} / DB ${r.q}`);
  }

  // 3) 달마다 제공 건수(KST)
  {
    const exMonths = new Map<string, number>();
    for (const p of validProvisions) {
      const m = kstDay(provAt(p)!).slice(0, 7);
      exMonths.set(m, (exMonths.get(m) ?? 0) + 1);
    }
    const { rows } = await pool.query<{ m: string; n: number }>(
      "SELECT to_char(provided_at AT TIME ZONE 'Asia/Seoul', 'YYYY-MM') AS m, count(*)::int AS n FROM provisions WHERE legacy_id IS NOT NULL GROUP BY 1",
    );
    const dbMonths = new Map(rows.map((r) => [r.m, r.n]));
    const months = [...new Set([...exMonths.keys(), ...dbMonths.keys()])].sort();
    const bad = months.filter((m) => exMonths.get(m) !== dbMonths.get(m));
    check("달마다 제공 건수", bad.length === 0, bad.length ? `다른 달: ${bad.join(", ")}` : `${months.length}개월 같음`);
  }

  // 4) 방문: 고객이 있는 제공 기록마다 그날 방문이 있는지
  {
    const { n } = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM provisions p
        WHERE p.legacy_id IS NOT NULL AND p.customer_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.customer_id = p.customer_id
                            AND v.visit_date = (p.provided_at AT TIME ZONE 'Asia/Seoul')::date)`,
    );
    check("제공한 날마다 방문 기록", n === 0, `방문 없는 제공 ${n}건`);
  }

  // 5) 예전 일별 방문자 수(stats_daily 캐시)와 비교 — 예전 캐시가 틀렸을 수 있어 참고
  {
    const { rows } = await pool.query<{ d: string; n: number }>("SELECT to_char(visit_date, 'YYYYMMDD') AS d, count(*)::int AS n FROM visits GROUP BY 1");
    const dbDays = new Map(rows.map((r) => [r.d, r.n]));
    let match = 0;
    const diff: string[] = [];
    for (const s of ex.statsDaily) {
      const old = num(s.uniqueVisitors);
      if (old === null) continue;
      if ((dbDays.get(s._id) ?? 0) === old) match++;
      else diff.push(s._id);
    }
    check("날마다 방문자 수(예전 캐시와, 참고)", diff.length === 0, `같음 ${match}일, 다름 ${diff.length}일${diff.length ? ` 예: ${diff.slice(0, 10).join(", ")}` : ""}`, true);
  }

  // 전화와 비고는 모든 고객을 본다. 읽지 못한 글이 비고에라도 남았는지까지.
  {
    const today = kstDay(opts.now);
    const { rows } = await pool.query<{ id: number; legacy_id: string; phone_primary: string | null; phone_secondary: string | null; note: string }>(
      "SELECT id, legacy_id, phone_primary, phone_secondary, note FROM customers WHERE legacy_id IS NOT NULL",
    );
    const byId = new Map(rows.map((r) => [r.legacy_id, r]));
    const wrong: number[] = [];
    for (const c of ex.customers) {
      const r = byId.get(c._id);
      if (!r) continue; // 없는 고객은 위에서 센다
      const want = legacyPerson(c, today);
      if (r.phone_primary !== want.phones.primary || r.phone_secondary !== want.phones.secondary || r.note !== want.note) wrong.push(Number(r.id));
    }
    check("고객마다 전화번호와 비고", wrong.length === 0, wrong.length ? `다른 고객 ${wrong.length}명, 번호: ${wrong.slice(0, 20).join(", ")}` : "모두 같음");
  }

  // 6) 고객 표본: 칸마다 같은지만
  {
    const rand = opts.random ?? Math.random;
    const pool2 = [...ex.customers];
    for (let i = pool2.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [pool2[i], pool2[j]] = [pool2[j]!, pool2[i]!];
    }
    const sample = pool2.slice(0, Math.max(0, opts.sample));
    const today = kstDay(opts.now);
    const wrongIds: number[] = [];
    let missing = 0;
    for (const c of sample) {
      const r = await one<{ id: number; name: string; birth: string | null; phone_primary: string | null; user_type: string; category: string } | undefined>(
        "SELECT id, name, birth::text AS birth, phone_primary, user_type, category FROM customers WHERE legacy_id = $1",
        [c._id],
      );
      if (!r) {
        missing++;
        continue;
      }
      const birthRaw = str(c.birth).trim();
      const ok =
        r.name === tidyName(cleanText(c.name).v) &&
        r.birth === (birthRaw ? parseBirth(birthRaw, today) : null) &&
        r.phone_primary === legacyPerson(c, today).phones.primary &&
        r.user_type === cleanText(c.type ?? c.userType).v &&
        r.category === cleanText(c.category).v;
      if (!ok) wrongIds.push(Number(r.id));
    }
    check(
      `고객 표본 ${sample.length}명 칸 비교`,
      wrongIds.length === 0 && missing === 0,
      wrongIds.length || missing ? `다른 고객 번호: ${wrongIds.slice(0, 20).join(", ") || "-"}, 없는 고객 ${missing}명` : "모두 같음",
    );
  }

  // 7) 같은 달 두 번 이상 방문한 고객(예전 앱의 고객 바꾸기 등으로 생길 수 있어 참고)
  {
    const { n } = await one<{ n: number }>(
      `SELECT count(*)::int AS n FROM (SELECT customer_id FROM visits WHERE customer_id IS NOT NULL
         GROUP BY customer_id, date_trunc('month', visit_date) HAVING count(*) > 1) x`,
    );
    check("같은 달 두 번 방문한 고객(참고)", n === 0, `${n}건`, true);
  }
  return out;
}
