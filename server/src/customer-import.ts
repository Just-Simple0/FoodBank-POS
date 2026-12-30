import { createHash } from "node:crypto";
import { z } from "zod";
import {
  COLUMN,
  CUSTOMER_COLS,
  fieldsOf,
  NAME_NORM_SQL,
  normalizeName,
  stripRrn,
  tidyName,
  parseBirth,
  parseGender,
  parseStatus,
  pickPhones,
  extractPhones,
  splitPhones,
  unreadDigits,
  type CustomerDbRow,
  type CustomerFields,
  type FieldName,
} from "./customer-data.js";
import type { Queryable } from "./db.js";
import { HttpError } from "./errors.js";
import { list } from "./input.js";

/** 한 번에 올릴 수 있는 줄 수. */
export const MAX_IMPORT_ROWS = 5000;

/**
 * 상태 처리 방식.
 * - file: 파일의 상태를 따른다. 빈 칸이면 새 고객은 지원, 있던 고객은 그대로.
 * - all-support: 파일의 모든 고객을 지원으로.
 * - all-support-stop-others: 파일의 모든 고객을 지원으로, 파일에 없는 지원 고객은 중단으로.
 */
export const IMPORT_MODES = ["file", "all-support", "all-support-stop-others"] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

const cell = z
  .string()
  .max(1000)
  .refine((s) => !s.includes("\0"), "쓸 수 없는 글자가 있어요.")
  // 화면이 걸러 내지 못한 주민번호가 섞여 와도 저장(승인 요청 포함)하기 전에 지운다.
  .transform(stripRrn)
  .default("");

/** 화면이 엑셀에서 읽어 보내는 한 줄. 모두 글자 그대로(정리는 서버가 한다). 주민번호는 보내지 않는다. */
const importRow = z.object({
  /** 엑셀의 행 번호(안내용). */
  row: z.number().int().min(1).max(1_000_000),
  name: cell,
  birth: cell,
  gender: cell,
  status: cell,
  region1: cell,
  address: cell,
  /** 휴대전화 칸들을 이어 붙인 글 */
  mobile: cell,
  /** 일반 전화 칸들을 이어 붙인 글 */
  tel: cell,
  /** 대표·보조가 나뉜 명단(이 앱이 내보낸 파일·양식)의 대표 전화. 있으면 순서를 그대로 따른다. */
  phone1: cell,
  /** 대표·보조가 나뉜 명단의 보조 전화 */
  phone2: cell,
  userType: cell,
  category: cell,
  note: cell,
  /** 엑셀 오류 값(#N/A 등)이 들어 있던 칸 이름. 이런 줄은 오류로 둔다. */
  broken: list(z.string().max(20), 0, 30).default([]),
});
export type ImportRow = z.infer<typeof importRow>;

export const importBody = z.object({
  rows: list(importRow, 1, MAX_IMPORT_ROWS),
  mode: z.enum(IMPORT_MODES),
});

export const summarySchema = z.object({
  total: z.number().int(),
  new: z.number().int(),
  update: z.number().int(),
  same: z.number().int(),
  error: z.number().int(),
  stop: z.number().int(),
  /** 무엇을 누구에게 할지 전체를 줄인 값. 수가 같아도 대상이 바뀌면 다시 미리 보게 한다. */
  digest: z.string().max(100),
});
export type ImportSummary = z.infer<typeof summarySchema>;

const LIMITS: Partial<Record<FieldName, number>> = { name: 40, region1: 40, address: 200, userType: 40, category: 40, note: 500 };

interface Normalized {
  row: number;
  key: string;
  /** 파일에 값이 있는 칸만(빈 칸은 있던 값을 지우지 않는다). */
  given: Partial<CustomerFields>;
  errors: string[];
  warnings: string[];
}

/** 이름 앞의 목록 번호("7. 홍길동")를 뗀다. */
export function cleanName(s: string): string {
  return tidyName(tidyName(s).replace(/^\d+ ?[.)\-] ?/, ""));
}

function normalizeRow(r: ImportRow, today: string): Normalized {
  const errors: string[] = [];
  const warnings: string[] = [];
  const given: Partial<CustomerFields> = {};

  const name = cleanName(r.name);
  if (!name) errors.push("이름이 없어요.");
  else given.name = name;

  if (!r.birth.trim()) errors.push("생년월일이 없어요.");
  else {
    const b = parseBirth(r.birth, today);
    if (b) given.birth = b;
    else errors.push("생년월일을 읽지 못했어요(예: 1948-03-12).");
  }

  const g = parseGender(r.gender);
  if (g === undefined) errors.push("성별은 남·여로 적으세요.");
  else if (g) given.gender = g;

  const st = parseStatus(r.status);
  if (st === undefined) errors.push("상태는 지원·중단·제외·사망 중 하나예요.");
  else if (st) given.status = st;

  for (const k of ["region1", "address", "userType", "category", "note"] as const) {
    const v = r[k].trim();
    if (v) given[k] = v;
  }
  for (const [k, max] of Object.entries(LIMITS) as [FieldName, number][]) {
    const v = given[k];
    if (typeof v === "string" && v.length > max) errors.push(`${LABEL[k]}이(가) ${max}자를 넘어요.`);
  }

  if (r.broken.length > 0) errors.push(`엑셀 오류 값(#N/A 등)이 든 칸이 있어요: ${r.broken.join(", ")}. 파일에서 고친 뒤 올리세요.`);

  const [phone1, phone2, mobile, tel] = [r.phone1, r.phone2, r.mobile, r.tel].map(splitPhones) as [string, string, string, string];
  if (phone1.trim() || phone2.trim()) {
    // 대표·보조 칸이 나뉜 명단: 칸마다 따로 반영한다(빈 칸은 있던 값을 둔다). 다른 전화 칸은 쓰지 않는다.
    const [p1, ...more1] = extractPhones(phone1);
    const [p2, ...more2] = extractPhones(phone2);
    if (p1) given.phonePrimary = p1;
    if (p2 && p2 !== p1) given.phoneSecondary = p2;
    const dropped = more1.length + more2.length + extractPhones(`${mobile} ${tel}`).length;
    if (dropped > 0) warnings.push(`전화번호는 대표·보조 칸의 하나씩만 넣어요(${dropped}개 뺌).`);
  } else if (mobile.trim() || tel.trim()) {
    const p = pickPhones(mobile, tel);
    if (p.primary) given.phonePrimary = p.primary;
    if (p.secondary) given.phoneSecondary = p.secondary;
    if (p.dropped > 0) warnings.push(`전화번호는 두 개까지만 넣어요(${p.dropped}개 뺌).`);
  }
  const phones = [phone1, phone2, mobile, tel];
  const unread = phones.flatMap(unreadDigits);
  if (!given.phonePrimary && !given.phoneSecondary) {
    if (phones.some((t) => t.trim())) warnings.push("전화번호를 읽지 못해 비워 둬요.");
  } else if (unread.length > 0) warnings.push(`전화 칸에 적힌 숫자 가운데 넣지 않은 것이 있어요: ${unread.slice(0, 3).join(", ")}${unread.length > 3 ? " 등" : ""}.`);

  return { row: r.row, key: name && given.birth ? `${normalizeName(name)}|${given.birth}` : "", given, errors, warnings };
}

export const LABEL: Record<FieldName, string> = {
  name: "이름",
  birth: "생년월일",
  gender: "성별",
  status: "상태",
  region1: "행정구역",
  address: "주소",
  phonePrimary: "전화번호",
  phoneSecondary: "보조 전화번호",
  userType: "이용자구분",
  category: "이용자분류",
  note: "비고",
};

type RowAction = "new" | "update" | "same" | "error";
interface PlannedRow {
  row: number;
  action: RowAction;
  customerId?: number;
  /** 새 고객이면 넣을 값 전체, 있던 고객이면 바뀌는 칸만. */
  values: Partial<CustomerFields>;
  /** 있던 고객이면 바뀌는 칸의 지금 값(미리 보기의 '전 → 뒤'). */
  before?: Partial<CustomerFields>;
  /** 있던 고객의 판(고친 시각). 미리 본 뒤 다른 자리에서 고쳤는지 비교에 쓴다. */
  version?: string;
  errors: string[];
  warnings: string[];
}
/** 화면에 보일 중단될 고객. */
export interface StopView {
  id: number;
  name: string;
  birth: string | null;
}
interface ImportPlan {
  rows: PlannedRow[];
  /** version은 확인값(digest)에만 쓰고 화면에는 보내지 않는다. */
  stop: (StopView & { version: string })[];
  summary: ImportSummary;
}

/**
 * 파일 줄을 있던 고객과 맞춰 본다. 이름(공백·하이픈·대소문자 무시)과 생년월일이 같으면 같은 고객.
 * 같은 이름·생년월일이 여럿이면 누구인지 알 수 없어 그 줄은 오류로 둔다.
 */
export async function planImport(
  db: Queryable,
  rows: readonly ImportRow[],
  mode: ImportMode,
  today: string,
  opts: { staff?: boolean; /** 예전에 접수한 담당자 요청: 그때처럼 상태·이용자구분·이용자분류 칸을 읽지 않는다. */ ignoreHidden?: boolean } = {},
): Promise<ImportPlan> {
  const staff = opts.staff === true;
  const norm = rows.map((r) => normalizeRow(opts.ignoreHidden ? { ...r, status: "", userType: "", category: "" } : r, today));
  const keys = [...new Set(norm.map((n) => n.key).filter(Boolean))];
  const names = keys.map((k) => k.split("|")[0]!);
  const births = keys.map((k) => k.split("|")[1]!);
  const { rows: found } = await db.query<CustomerDbRow & { norm: string; version: string }>(
    `SELECT ${CUSTOMER_COLS}, updated_at::text AS version, ${NAME_NORM_SQL} AS norm FROM customers
      WHERE (${NAME_NORM_SQL}, birth) IN (SELECT * FROM unnest($1::text[], $2::date[]))
      ORDER BY id`,
    [names, births],
  );
  const byKey = new Map<string, (CustomerDbRow & { version: string })[]>();
  for (const c of found) {
    const k = `${c.norm}|${c.birth}`;
    byKey.set(k, [...(byKey.get(k) ?? []), c]);
  }

  const forceSupport = mode !== "file";
  const firstRow = new Map<string, number>();
  const matched = new Set<number>();
  const planned: PlannedRow[] = norm.map((n) => {
    const base = { row: n.row, errors: [...n.errors], warnings: n.warnings };
    if (n.key) {
      const prev = firstRow.get(n.key);
      if (prev !== undefined) base.errors.push(`파일 안에 같은 고객이 또 있어요(${prev}행).`);
      else firstRow.set(n.key, n.row);
    }
    const existing = n.key ? (byKey.get(n.key) ?? []) : [];
    // 이름·생년월일이 맞는 고객은 오류가 있어도 '파일에 있는 고객'으로 친다(중단 처리에서 빠지게).
    for (const c of existing) matched.add(c.id);
    if (existing.length > 1) base.errors.push("같은 이름·생년월일 고객이 여럿이라 누구인지 알 수 없어요. 고객 화면에서 직접 고치세요.");
    else if (staff && existing.length === 1 && existing[0]!.status !== "지원") {
      // 담당자가 볼 수 없는 고객이다. 새로 넣으면 같은 사람이 둘이 되니 책임자에게 넘긴다.
      base.errors.push("지원 중이 아닌 고객과 이름·생년월일이 같아요. 책임자에게 확인을 받으세요.");
    }
    if (base.errors.length > 0) return { ...base, action: "error" as const, values: {} };

    if (existing.length === 0) {
      const values: CustomerFields = {
        name: n.given.name!,
        birth: n.given.birth!,
        gender: n.given.gender ?? null,
        status: forceSupport ? "지원" : (n.given.status ?? "지원"),
        region1: n.given.region1 ?? "",
        address: n.given.address ?? "",
        // 보조만 적혔으면 대표로 올린다.
        phonePrimary: n.given.phonePrimary ?? n.given.phoneSecondary ?? null,
        phoneSecondary: n.given.phonePrimary ? (n.given.phoneSecondary ?? null) : null,
        userType: n.given.userType ?? "",
        category: n.given.category ?? "",
        note: n.given.note ?? "",
      };
      return { ...base, action: "new" as const, values };
    }

    const c = existing[0]!;
    const before = fieldsOf(c);
    const want: Partial<CustomerFields> = { ...n.given };
    // 이름은 맞춰 본 열쇠라 바꾸지 않는다(띄어쓰기만 다를 수 있다).
    delete want.name;
    delete want.birth;
    if (forceSupport) want.status = "지원";
    // 전화는 적힌 칸만 바꾸고 나머지는 둔다. 합친 결과에서 대표가 비면 보조를 올리고, 둘이 같으면 보조를 비운다.
    if (want.phonePrimary !== undefined || want.phoneSecondary !== undefined) {
      let primary = want.phonePrimary !== undefined ? want.phonePrimary : before.phonePrimary;
      let secondary = want.phoneSecondary !== undefined ? want.phoneSecondary : before.phoneSecondary;
      if (!primary && secondary) [primary, secondary] = [secondary, null];
      if (secondary === primary) secondary = null;
      want.phonePrimary = primary;
      want.phoneSecondary = secondary;
    }
    const values: Partial<CustomerFields> = {};
    const old: Partial<CustomerFields> = {};
    for (const k of Object.keys(want) as FieldName[]) {
      if (want[k] === before[k]) continue;
      (values as Record<string, unknown>)[k] = want[k];
      (old as Record<string, unknown>)[k] = before[k];
    }
    return { ...base, action: Object.keys(values).length ? ("update" as const) : ("same" as const), customerId: c.id, values, before: old, version: c.version };
  });

  let stop: ImportPlan["stop"] = [];
  if (mode === "all-support-stop-others") {
    const { rows: others } = await db.query<{ id: number; name: string; birth: string | null; version: string }>(
      `SELECT id, name, birth, updated_at::text AS version FROM customers WHERE status = '지원' AND NOT (id = ANY($1::bigint[])) ORDER BY name COLLATE "C", birth NULLS LAST, id`,
      [[...matched]],
    );
    stop = others;
  }

  const count = (a: RowAction) => planned.filter((p) => p.action === a).length;
  const digest = createHash("sha256")
    .update(JSON.stringify([planned.map((p) => [p.row, p.action, p.customerId ?? null, p.version ?? null, p.values]), stop.map((s) => [s.id, s.version])]))
    .digest("base64url");
  return {
    rows: planned,
    stop,
    summary: { total: planned.length, new: count("new"), update: count("update"), same: count("same"), error: count("error"), stop: stop.length, digest },
  };
}

/** 화면에 보여 줄 계획. */
export function planView(plan: ImportPlan) {
  return {
    summary: plan.summary,
    rows: plan.rows.map((r) => ({ row: r.row, action: r.action, customerId: r.customerId, values: r.values, before: r.before, errors: r.errors, warnings: r.warnings })),
    stop: stopView(plan),
  };
}

export function stopView(plan: ImportPlan): StopView[] {
  return plan.stop.map(({ id, name, birth }) => ({ id, name, birth }));
}

export function sameSummary(a: ImportSummary, b: ImportSummary): boolean {
  return (Object.keys(a) as (keyof ImportSummary)[]).every((k) => a[k] === b[k]);
}

/** 오류 줄이 있으면 '명단에 없는 고객 중단'을 막는다(빠진 줄 때문에 엉뚱한 고객이 중단되지 않게). 담당자는 요청할 때부터. */
export function assertApplicable(plan: ImportPlan, mode: ImportMode): void {
  if (mode === "all-support-stop-others" && plan.summary.error > 0) {
    throw new HttpError(400, "IMPORT_HAS_ERRORS", "오류가 있는 줄이 있으면 '명단에 없는 고객 중단'을 할 수 없어요. 파일을 고친 뒤 다시 올리세요.");
  }
}

/** 계획대로 넣고 고친다. 트랜잭션 안에서 부른다. */
export async function applyImport(db: Queryable, plan: ImportPlan, mode: ImportMode, actor: string): Promise<{ created: number; updated: number; stopped: number }> {
  assertApplicable(plan, mode);
  let created = 0;
  let updated = 0;
  for (const r of plan.rows) {
    if (r.action === "new") {
      const v = r.values as CustomerFields;
      await db.query(
        `INSERT INTO customers(name, birth, gender, status, region1, address, phone_primary, phone_secondary, user_type, category, note, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
        [v.name, v.birth, v.gender, v.status, v.region1, v.address, v.phonePrimary, v.phoneSecondary, v.userType, v.category, v.note, actor],
      );
      created++;
    } else if (r.action === "update") {
      const keys = Object.keys(r.values) as FieldName[];
      const sets = keys.map((k, i) => `${COLUMN[k]} = $${i + 2}`);
      await db.query(`UPDATE customers SET ${sets.join(", ")}, updated_at = now(), updated_by = $${keys.length + 2} WHERE id = $1`, [
        r.customerId,
        ...keys.map((k) => r.values[k]),
        actor,
      ]);
      updated++;
    }
  }
  let stopped = 0;
  if (plan.stop.length > 0) {
    const res = await db.query("UPDATE customers SET status = '중단', updated_at = now(), updated_by = $2 WHERE id = ANY($1::bigint[]) AND status = '지원'", [
      plan.stop.map((s) => s.id),
      actor,
    ]);
    stopped = res.rowCount ?? 0;
  }
  return { created, updated, stopped };
}
