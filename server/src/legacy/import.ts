import { hasRrn, normalizeName, parseBirth, parseGender, parseStatus, pickPhones, stripRrn, tidyName } from "../customer-data.js";
import type { Client, Pool } from "../db.js";
import { withTx } from "../db.js";
import { quarterKey, kstDate } from "../kst.js";
import { POINT_LIMIT } from "../points.js";
import { isPrice, tidyBarcode } from "../product-data.js";
import {
  checkExportDir,
  email,
  IMPORTED_FILES,
  kstDay,
  LegacyImportError,
  legacyDay,
  nextDay,
  num,
  periodOfDay,
  readCollection,
  Report,
  SKIPPED_FILES,
  str,
  strOrNull,
  tenth,
  unknownFiles,
  utcDay,
  when,
  type LegacyDoc,
} from "./data.js";

/**
 * 예전 앱 내보내기 폴더 → 이 PC의 DB(설계 7장 10단계).
 * - 한 트랜잭션. 중간에 실패하면 아무것도 들어가지 않는다.
 * - 고객·상품·제공·방문·승인 요청·분류 정책이 하나라도 있는 DB에는 넣지 않는다(지우고 다시 넣는 기능은 없다).
 *   pos setup이 만든 관리직 계정은 그대로 둔다.
 * - 예전 계정은 Tailscale 계정이 없어 접속할 수 없으므로 '사용 중지'로 넣고, 사용자 목록에는 보이지 않는다.
 *   제공·교환·로그인 기록이 누구의 것인지 잇는 데만 쓴다.
 * - 예전 승인 요청과 기록은 새 앱과 모양이 달라 종류 이름에 legacy_를 붙인다. 예전 앱은 처리한 요청을 지웠으므로
 *   남은 요청은 모두 처리 안 된 것이고, '취소됨'으로 넣는다(새 앱에서 잘못 승인되지 않게).
 * - 보고서에는 개수와 새 DB 번호(들어가지 않은 것은 파일 줄 번호)만 남는다.
 */

export interface LegacyImportResult {
  importedAt: string;
  counts: Record<string, number>;
  issues: Report["issues"];
  /** 폴더에 있었지만 가져오기가 모르는 컬렉션 파일. */
  unknownFiles: string[];
}

/** 이미 데이터가 있으면 멈춘다. */
async function requireEmpty(c: Client): Promise<void> {
  // 확인한 뒤 넣는 사이에 앱이 쓰지 못하게, 넣을 표를 트랜잭션 끝까지 잡는다(읽기는 된다).
  await c.query("LOCK TABLE customers, products, category_policies, provisions, visits, approvals IN EXCLUSIVE MODE");
  const { rows } = await c.query<{ busy: string[] | null }>(
    `SELECT array_remove(ARRAY[
       CASE WHEN EXISTS (SELECT 1 FROM customers) THEN '고객' END,
       CASE WHEN EXISTS (SELECT 1 FROM products) THEN '상품' END,
       CASE WHEN EXISTS (SELECT 1 FROM category_policies) THEN '분류 정책' END,
       CASE WHEN EXISTS (SELECT 1 FROM provisions) THEN '제공 기록' END,
       CASE WHEN EXISTS (SELECT 1 FROM visits) THEN '방문 기록' END,
       CASE WHEN EXISTS (SELECT 1 FROM approvals) THEN '승인 요청' END,
       CASE WHEN EXISTS (SELECT 1 FROM users WHERE legacy_uid IS NOT NULL) THEN '옮겨 온 예전 계정' END,
       CASE WHEN EXISTS (SELECT 1 FROM audit_logs WHERE source LIKE 'legacy%') THEN '옮겨 온 예전 기록' END
     ], NULL) AS busy`,
  );
  const busy = rows[0]?.busy ?? [];
  if (busy.length) {
    throw new LegacyImportError(
      `이 DB에는 이미 ${busy.join("·")}이(가) 있어 넣지 않아요. 새로 만든(pos setup 직후) DB에만 넣을 수 있어요.`,
    );
  }
}

/** 예전 제공 품목 한 줄. */
interface LegacyLine {
  productId: number | null;
  legacyProductId: string | null;
  name: string;
  category: string;
  price: number;
  quantity: number;
}

function lineOf(raw: unknown, productMap: Map<string, number>, R: Report, where: string): LegacyLine {
  const it = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const legacyProductId = strOrNull(it.id ?? it.productId);
  const qRaw = num(it.quantity ?? it.qty ?? 1);
  let quantity = qRaw === null ? 1 : Math.round(qRaw);
  if (quantity < 1) {
    R.issue("items.bad_quantity_set_to_1", where);
    quantity = 1;
  }
  const p = num(it.price);
  if (p === null || p < 0) R.issue("items.bad_price_set_to_0", where);
  const price = p === null || p < 0 ? 0 : p;
  if (!isPrice(price)) R.issue("items.price_not_half_point", where);
  return {
    productId: legacyProductId ? productMap.get(legacyProductId) ?? null : null,
    legacyProductId,
    name: tidyName(str(it.name)),
    category: tidyName(str(it.category)),
    price: tenth(price),
    quantity,
  };
}

const sumLines = (lines: LegacyLine[]) => tenth(lines.reduce((s, l) => s + l.price * l.quantity, 0));
/** 교환 기록의 품목 모양(새 앱의 교환 기록과 같게). */
const lineView = (l: LegacyLine) => ({ productId: l.productId, name: l.name, category: l.category, price: l.price, quantity: l.quantity });

export async function importLegacy(pool: Pool, dir: string, now: Date): Promise<LegacyImportResult> {
  checkExportDir(dir);
  const read = (name: (typeof IMPORTED_FILES)[number]) => readCollection(dir, name);
  const data = Object.fromEntries(IMPORTED_FILES.map((n) => [n, read(n)])) as Record<(typeof IMPORTED_FILES)[number], LegacyDoc[]>;
  const R = new Report();
  const today = kstDay(now);

  await withTx(pool, async (c) => {
    await requireEmpty(c);
    const q = (sql: string, params: unknown[]) => c.query(sql, params);
    const insertId = async (sql: string, params: unknown[]) => Number((await c.query<{ id: string }>(sql, params)).rows[0]!.id);

    // ---------- 예전 계정 ----------
    const userByUid = new Map<string, number>();
    const userByEmail = new Map<string, number>();
    const emailByUid = new Map<string, string>();
    for (const u of data.users) {
      const uid = strOrNull(u.uid) ?? u._id;
      const mail = email(u.email);
      const oldRole = str(u.role) || "(없음)";
      const role = oldRole === "admin" || oldRole === "manager" ? "manager" : "staff";
      const id = await insertId(
        `INSERT INTO users(tailscale_login, email, display_name, role, status, created_at, last_seen_at, legacy_uid)
         VALUES (NULL, $1, $2, $3, 'disabled', $4, $5, $6) RETURNING id`,
        [mail, tidyName(str(u.name ?? u.displayName)), role, when(u.createdAt) ?? now, when(u.lastLoginAt), uid],
      );
      userByUid.set(uid, id);
      if (mail) {
        if (userByEmail.has(mail)) R.issue("users.same_email", id);
        else userByEmail.set(mail, id);
        emailByUid.set(uid, mail);
      }
      R.add("users");
      R.add(`users.old_role.${oldRole.slice(0, 20)}`);
    }
    const userOf = (v: unknown) => {
      const m = email(v);
      return m ? userByEmail.get(m) ?? null : null;
    };
    for (const l of data.users__logins) {
      const at = when(l.at);
      if (!at) {
        R.issue("login_events.no_time_skipped");
        continue;
      }
      const providers = Array.isArray(l.provider) ? l.provider.map(str).filter(Boolean) : strOrNull(l.provider) ? [str(l.provider)] : null;
      await q("INSERT INTO login_events(user_id, at, ip, providers, legacy_id) VALUES ($1, $2, $3, $4, $5)", [
        userByUid.get(str(l._parentId)) ?? null,
        at,
        strOrNull(l.ip),
        providers,
        l._id,
      ]);
      R.add("login_events");
    }

    // ---------- 상품 ----------
    const productMap = new Map<string, number>();
    const barcodes = new Set<string>();
    for (const [i, p] of data.products.entries()) {
      const price = num(p.price);
      if (price === null || price < 0) {
        R.issue("products.bad_price_skipped", `products:${i + 1}`);
        continue;
      }
      const barcode = tidyBarcode(str(p.barcode));
      const createdAt = when(p.createdAt) ?? when(p.lastestAt) ?? now;
      const id = await insertId(
        `INSERT INTO products(name, category, price, barcode, created_at, updated_at, legacy_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [tidyName(str(p.name)), tidyName(str(p.category)), tenth(price), barcode, createdAt, when(p.updatedAt) ?? when(p.lastestAt) ?? createdAt, p._id],
      );
      productMap.set(p._id, id);
      if (!isPrice(price)) R.issue("products.price_not_half_point", id);
      if (!tidyName(str(p.name))) R.issue("products.no_name", id);
      if (barcode) {
        if (barcodes.has(barcode)) R.issue("products.same_barcode", id);
        barcodes.add(barcode);
      }
      R.add("products");
    }

    // ---------- 분류 정책(stats/categoryPolicies). 예전 앱의 읽는 방식 그대로 ----------
    const policyDoc = data.stats.find((s) => s._id === "categoryPolicies");
    const policies = policyDoc?.policies && typeof policyDoc.policies === "object" ? (policyDoc.policies as Record<string, unknown>) : {};
    const seenCats = new Set<string>();
    for (const [rawCat, rawPol] of Object.entries(policies)) {
      const pol = rawPol && typeof rawPol === "object" ? (rawPol as Record<string, unknown>) : {};
      const cat = tidyName(rawCat);
      if (!cat || seenCats.has(cat)) {
        R.issue("category_policies.empty_or_same_category_skipped");
        continue;
      }
      seenCats.add(cat);
      // one_per_* → 1개, price/one_per_price → 가격별, 나머지 → 분류 전체. 수량은 1 이상인 숫자만, 아니면 1.
      const mode = pol.mode === "price" || pol.mode === "one_per_price" ? "price" : "category";
      const limit = typeof pol.limit === "number" && Number.isFinite(pol.limit) && pol.limit >= 1 ? Math.floor(pol.limit) : 1;
      if (!["category", "price", "one_per_category", "one_per_price"].includes(str(pol.mode))) R.issue("category_policies.unknown_mode_as_category");
      await q("INSERT INTO category_policies(category, mode, limit_qty, active, updated_at) VALUES ($1, $2, $3, $4, $5)", [
        cat,
        mode,
        limit,
        pol.active !== false,
        when(policyDoc?.updatedAt) ?? now,
      ]);
      R.add("category_policies");
    }

    // ---------- 제공 기록 미리 읽기(고객 등록일 추정, 방문 날짜 맞추기에 쓴다) ----------
    const provisions = data.provisions.map((p, i) => ({ p, line: i + 1, at: when(p.timestamp) ?? when(p.createdAt) ?? when(p.updatedAt) }));
    const firstSeen = new Map<string, Date>(); // 예전 고객 번호 → 가장 이른 방문·제공
    const seenAt = (legacyId: string, at: Date) => {
      const cur = firstSeen.get(legacyId);
      if (!cur || at < cur) firstSeen.set(legacyId, at);
    };
    const dayStart = (day: string) => new Date(`${day}T00:00:00+09:00`);
    const provDays = new Set<string>(); // `예전 고객 번호|KST 날짜`
    // 예전 앱 일부는 고객 문서의 방문 날짜를 UTC로 적었다(KST 0~9시 제공은 하루 앞 날짜로).
    const utcShifted = new Set<string>(); // `예전 고객 번호|UTC 날짜`(KST 날짜와 다를 때만)
    for (const { p, at } of provisions) {
      const cid = strOrNull(p.customerId);
      if (!at || !cid) continue;
      seenAt(cid, at);
      provDays.add(`${cid}|${kstDay(at)}`);
      if (utcDay(at) !== kstDay(at)) utcShifted.add(`${cid}|${utcDay(at)}`);
    }
    const visitDay = (v: LegacyDoc) => legacyDay(v.dateKey) ?? legacyDay(v.day) ?? legacyDay(v._id.split("_")[0]);
    for (const v of data.visits) {
      const d = visitDay(v);
      const cid = strOrNull(v.customerId);
      if (d && cid) seenAt(cid, dayStart(d));
    }
    const mapDays = (c: LegacyDoc): { period: string; raw: unknown }[] => {
      const m = c.visits && typeof c.visits === "object" ? (c.visits as Record<string, unknown>) : {};
      return Object.entries(m).flatMap(([period, arr]) => (Array.isArray(arr) ? arr.map((raw) => ({ period, raw })) : []));
    };

    // ---------- 고객 ----------
    const customerMap = new Map<string, number>();
    const byNameBirth = new Map<string, number[]>();
    const lifeloveFlags = new Set<string>(); // `새 고객 번호|분기`
    for (const c of data.customers) {
      for (const { raw } of mapDays(c)) {
        const d = legacyDay(raw);
        if (d) seenAt(c._id, dayStart(d));
      }
      const name = tidyName(str(c.name));
      const birthRaw = str(c.birth).trim();
      const birth = birthRaw ? parseBirth(birthRaw, today) : null;
      const gender = parseGender(str(c.gender));
      const status = parseStatus(str(c.status));
      const phones = pickPhones(str(c.phonePrimary), [str(c.phoneSecondary), str(c.phone)].join(" "));
      const clean = (v: unknown) => {
        const s = str(v).trim();
        return hasRrn(s) ? { v: stripRrn(s), rrn: true } : { v: s, rrn: false };
      };
      const region1 = clean(c.region1);
      const address = clean(c.address);
      const note = clean(c.note);
      const updatedAt = when(c.updatedAt);
      const first = firstSeen.get(c._id);
      const createdAt = [first, updatedAt].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0] ?? now;
      const id = await insertId(
        `INSERT INTO customers(name, birth, gender, status, region1, address, phone_primary, phone_secondary,
                               user_type, category, note, created_at, updated_at, updated_by, legacy_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
        [
          name,
          birth,
          gender ?? null,
          status ?? "중단",
          region1.v,
          address.v,
          phones.primary,
          phones.secondary,
          str(c.type ?? c.userType).trim(),
          str(c.category).trim(),
          note.v,
          createdAt,
          updatedAt ?? createdAt,
          strOrNull(c.updatedBy),
          c._id,
        ],
      );
      customerMap.set(c._id, id);
      R.add("customers");
      R.add(`customers.status.${status ?? "중단"}`);
      if (!name) R.issue("customers.no_name", id);
      if (!birthRaw) R.issue("customers.no_birth", id);
      else if (!birth) {
        // 6자리(YYMMDD)와 엑셀 날짜 번호는 세기·기준을 알 수 없어 비워 두고 알린다.
        const digits = birthRaw.replace(/\D/g, "");
        const kind = /^\d{6}$/.test(birthRaw) ? "yymmdd" : /^\d{1,5}(\.\d+)?$/.test(birthRaw) ? "excel_number" : digits.length === 8 ? "not_a_date" : "unreadable";
        R.issue(`customers.birth_${kind}_set_empty`, id);
      }
      if (gender === undefined) R.issue("customers.unknown_gender_set_empty", id);
      if (status === undefined || status === null) {
        R.issue("customers.unknown_status_set_to_중단", id);
        R.add(`customers.unknown_status_value.${str(c.status).trim().slice(0, 20) || "(빈 칸)"}`);
      }
      if (phones.dropped > 0) R.issue("customers.extra_phones_dropped", id);
      if (region1.rrn || address.rrn || note.rrn) R.issue("customers.rrn_like_text_removed", id);
      if (!updatedAt) R.issue("customers.no_updated_at", id);
      if (!first && !updatedAt) R.issue("customers.created_at_set_to_import_time", id);
      const key = `${normalizeName(name)}|${birth ?? ""}`;
      const same = byNameBirth.get(key) ?? [];
      same.push(id);
      byNameBirth.set(key, same);
      const ll = c.lifelove && typeof c.lifelove === "object" ? (c.lifelove as Record<string, unknown>) : {};
      for (const [qk, v] of Object.entries(ll)) if (v) lifeloveFlags.add(`${id}|${qk}`);
    }
    for (const [key, ids] of byNameBirth) {
      if (ids.length > 1 && !key.endsWith("|")) {
        R.add("customers.same_name_birth_groups");
        for (const id of ids) R.issue("customers.same_name_birth", id);
      }
    }

    // ---------- 방문(visits 컬렉션 → 고객 문서의 방문 날짜 → 제공 기록 순) ----------
    const seenVisit = new Set<string>(); // `새 고객 번호 또는 L:예전 번호|날짜`
    const keyOf = (cid: number | null, legacy: string | null, day: string) => `${cid ?? `L:${legacy}`}|${day}`;
    const insertVisit = async (cid: number | null, legacy: string | null, day: string, source: string, createdAt: Date | null, createdBy: string | null) => {
      seenVisit.add(keyOf(cid, legacy, day));
      await q(
        `INSERT INTO visits(customer_id, legacy_customer_id, visit_date, period_key, created_at, created_by, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [cid, legacy, day, periodOfDay(day), createdAt, createdBy, source],
      );
    };
    for (const [i, v] of data.visits.entries()) {
      const day = visitDay(v);
      if (!day) {
        R.issue("visits.bad_date_skipped", `visits:${i + 1}`);
        continue;
      }
      const legacy = strOrNull(v.customerId);
      const cid = legacy ? customerMap.get(legacy) ?? null : null;
      if (seenVisit.has(keyOf(cid, legacy, day))) {
        R.issue("visits.same_day_twice_skipped", `visits:${i + 1}`);
        continue;
      }
      const uid = str(v.createdBy);
      await insertVisit(cid, legacy, day, "legacy_visits", when(v.createdAt), emailByUid.get(uid) ?? null);
      R.add("visits.from_visits");
      if (!cid) R.add("visits.customer_gone");
      if (strOrNull(v.periodKey) && v.periodKey !== periodOfDay(day)) R.issue("visits.period_key_fixed", `visits:${i + 1}`);
    }
    for (const c of data.customers) {
      const cid = customerMap.get(c._id)!;
      for (const { period, raw } of mapDays(c)) {
        const day = legacyDay(raw);
        if (!day) {
          R.issue("visits.customer_map_bad_date_skipped", cid);
          continue;
        }
        if (seenVisit.has(keyOf(cid, c._id, day))) {
          R.add("visits.customer_map_already_there");
          continue;
        }
        // UTC로 적힌 날짜: 그날 제공은 없고 다음 날(KST) 제공이 UTC로는 이날이면 같은 방문이다.
        if (utcShifted.has(`${c._id}|${day}`) && !provDays.has(`${c._id}|${day}`)) {
          R.issue("visits.customer_map_utc_day_merged", cid);
          if (!seenVisit.has(keyOf(cid, c._id, nextDay(day))) && provDays.has(`${c._id}|${nextDay(day)}`)) {
            await insertVisit(cid, c._id, nextDay(day), "legacy_customer_map", null, null);
            R.add("visits.from_customer_map");
          }
          continue;
        }
        if (period !== periodOfDay(day)) R.issue("visits.customer_map_period_key_mismatch", cid);
        await insertVisit(cid, c._id, day, "legacy_customer_map", null, null);
        R.add("visits.from_customer_map");
      }
    }

    // ---------- 제공 기록 ----------
    const provLifelove = new Set<string>();
    for (const { p, line, at } of provisions) {
      if (!at) {
        R.issue("provisions.no_time_skipped", `provisions:${line}`);
        continue;
      }
      const legacyCustomer = strOrNull(p.customerId);
      const cid = legacyCustomer ? customerMap.get(legacyCustomer) ?? null : null;
      const where = `provisions:${line}`;
      const items = (Array.isArray(p.items) ? p.items : []).map((it) => lineOf(it, productMap, R, where));
      const sum = sumLines(items);
      const totalRaw = num(p.total);
      const total = totalRaw === null || totalRaw < 0 ? sum : tenth(totalRaw);
      const qk = quarterKey(kstDate(at));
      const exchanges = Array.isArray(p.exchangeLog) ? p.exchangeLog : [];
      const lastBy = exchanges.length ? strOrNull((exchanges[exchanges.length - 1] as Record<string, unknown> | null)?.by) : null;
      const handledBy = strOrNull(p.handledBy);
      const birthRaw = str(p.customerBirth).trim();
      const id = await insertId(
        `INSERT INTO provisions(customer_id, legacy_customer_id, customer_name, customer_birth, total, provided_at, handled_by,
                                handled_by_user_id, lifelove, quarter_key, updated_at, updated_by, legacy_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [
          cid,
          legacyCustomer,
          tidyName(str(p.customerName)),
          birthRaw ? parseBirth(birthRaw, today) : null,
          total,
          at,
          handledBy,
          userOf(handledBy),
          p.lifelove === true,
          qk,
          when(p.updatedAt),
          strOrNull(p.updatedBy) ?? lastBy,
          p._id,
        ],
      );
      R.add("provisions");
      if (!cid) R.issue(legacyCustomer ? "provisions.customer_gone" : "provisions.no_customer", id);
      if (totalRaw === null || totalRaw < 0) R.issue("provisions.no_total_used_item_sum", id);
      else if (Math.abs(sum - total) > 0.01) R.issue("provisions.total_differs_from_items", id);
      if (total === 0 && items.length) R.issue("provisions.zero_total_with_items", id);
      if (total > POINT_LIMIT) R.issue("provisions.total_over_limit", id);
      if (strOrNull(p.quarterKey) && p.quarterKey !== qk) R.issue("provisions.quarter_key_fixed_to_kst", id);
      if (items.some((it) => it.legacyProductId && !it.productId)) R.issue("provisions.item_product_gone", id);
      if (handledBy && !userOf(handledBy)) R.issue("provisions.handler_not_a_legacy_account", id);
      for (const it of items) {
        await q(
          `INSERT INTO provision_items(provision_id, product_id, legacy_product_id, name, category, price, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, it.productId, it.legacyProductId, it.name, it.category, it.price, it.quantity],
        );
        R.add("provision_items");
      }
      for (const raw of exchanges) {
        const ex = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
        const from = (Array.isArray(ex.from) ? ex.from : []).map((it) => lineOf(it, productMap, R, where));
        const to = (Array.isArray(ex.to) ? ex.to : []).map((it) => lineOf(it, productMap, R, where));
        const by = strOrNull(ex.by);
        await q(
          `INSERT INTO provision_exchanges(provision_id, at, by, by_user_id, from_items, to_items, from_total, to_total)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, when(ex.at) ?? when(p.updatedAt) ?? at, by, userOf(by), JSON.stringify(from.map(lineView)), JSON.stringify(to.map(lineView)), sumLines(from), sumLines(to)],
        );
        R.add("provision_exchanges");
      }
      if (p.lifelove === true && cid) provLifelove.add(`${cid}|${qk}`);
      // 예전 앱은 제공할 때마다 방문을 남겼다. 예전 지우기 오류로 빠진 방문은 제공 기록에서 되살린다.
      const day = kstDay(at);
      if (cid && !seenVisit.has(keyOf(cid, legacyCustomer, day))) {
        await insertVisit(cid, legacyCustomer, day, "legacy_provision", at, handledBy);
        R.issue("visits.restored_from_provision", id);
        R.add("visits.from_provisions");
      }
    }
    for (const k of lifeloveFlags) if (!provLifelove.has(k)) R.issue("lifelove.customer_flag_without_provision", Number(k.split("|")[0]));
    for (const k of provLifelove) if (!lifeloveFlags.has(k)) R.issue("lifelove.provision_without_customer_flag", Number(k.split("|")[0]));

    // ---------- 승인 요청: 모두 처리 안 된 요청. legacy_를 붙여 취소됨으로 ----------
    for (const a of data.approvals) {
      const { _id, _path, type, requestedBy, requestedAt, approved, targetId, changes, ...rest } = a;
      void _path;
      const id = await insertId(
        `INSERT INTO approvals(type, target_id, payload, changes, status, requested_by, requested_at, decided_at, decision_note, legacy_id)
         VALUES ($1, NULL, $2, $3, 'cancelled', $4, $5, $6, $7, $8) RETURNING id`,
        [
          `legacy_${str(type) || "unknown"}`,
          JSON.stringify({ ...rest, legacyTargetId: targetId ?? null, legacyTargetCustomerId: customerMap.get(str(targetId)) ?? null }),
          changes === undefined ? null : JSON.stringify(changes),
          strOrNull(requestedBy) ?? "unknown",
          when(requestedAt) ?? now,
          now,
          "예전 앱에서 처리되지 않은 요청이라 옮기면서 닫았어요.",
          _id,
        ],
      );
      R.add("approvals");
      if (approved === true) R.issue("approvals.marked_approved_in_old_app", id);
    }

    // ---------- 기록: customerLogs, adminActions ----------
    for (const l of data.customerLogs) {
      const { _id, _path, type, actor, createdAt, ...rest } = l;
      void _path;
      const at = when(createdAt);
      if (!at) R.issue("audit_logs.no_time_set_to_import_time");
      await q("INSERT INTO audit_logs(type, actor, created_at, data, source, legacy_id) VALUES ($1, $2, $3, $4, 'legacy_customerLogs', $5)", [
        `legacy_${str(type) || "unknown"}`,
        strOrNull(actor),
        at ?? now,
        JSON.stringify(rest),
        _id,
      ]);
      R.add("audit_logs.from_customerLogs");
    }
    for (const l of data.adminActions) {
      const { _id, _path, action, actorEmail, createdAt, ...rest } = l;
      void _path;
      const at = when(createdAt);
      if (!at) R.issue("audit_logs.no_time_set_to_import_time");
      const uid = str(rest.actorUid);
      await q("INSERT INTO audit_logs(type, actor, created_at, data, source, legacy_id) VALUES ($1, $2, $3, $4, 'legacy_adminActions', $5)", [
        `legacy_${str(action) || "admin_action"}`,
        strOrNull(actorEmail) ?? emailByUid.get(uid) ?? strOrNull(uid),
        at ?? now,
        JSON.stringify(rest),
        _id,
      ]);
      R.add("audit_logs.from_adminActions");
    }

    for (const name of SKIPPED_FILES) R.add(`not_imported.${name}`, readCollection(dir, name).length);
    const otherStats = data.stats.filter((s) => s._id !== "categoryPolicies").length;
    if (otherStats) R.add("not_imported.stats_other_docs", otherStats);
  });

  return { importedAt: now.toISOString(), counts: R.counts, issues: R.issues, unknownFiles: unknownFiles(dir) };
}
