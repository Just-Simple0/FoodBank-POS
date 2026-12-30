import fs from "node:fs";
import path from "node:path";
import { hasRrn, isRealDate, parseBirth, parseGender, parseStatus, pickPhones, stripRrn } from "../customer-data.js";
import { PRICE_MAX } from "../product-data.js";
import { kstDate, periodKey } from "../kst.js";

/**
 * 예전 앱(Firestore)에서 내보낸 폴더를 읽고, 예전 값의 여러 모양을 새 앱의 값으로 바꾸는 도우미.
 * 내보내기는 tools/migration/export.mjs가 만든다: 컬렉션마다 `이름.jsonl`(한 줄에 문서 하나)과 manifest.json.
 * 이 파일의 함수는 DB를 쓰지 않는다.
 */

export class LegacyImportError extends Error {}

/** 문서 하나. _id(문서 이름)와 예전 필드. */
export type LegacyDoc = Record<string, unknown> & { _id: string };

/** 가져오기가 읽는 컬렉션 파일. */
export const IMPORTED_FILES = [
  "users",
  "products",
  "stats",
  "customers",
  "visits",
  "provisions",
  "approvals",
  "customerLogs",
  "adminActions",
] as const;
/** 읽지만 옮기지 않는 파일(계산용 캐시, 처리 화면이 없던 요청). 개수만 보고서에 남긴다. */
export const SKIPPED_FILES = ["stats_daily", "meta", "adminCounters", "deletionRequests", "sales"] as const;
/**
 * 예전 내보내기 도구가 만들던 파일(예전 앱의 로그인 기록, users/{uid}/logins). 지금 도구는 만들지 않는다.
 * 그 전에 내보낸 폴더에 있으면 개수만 보고서에 남기고 옮기지 않는다. 없어도 된다.
 */
export const OLD_EXPORT_FILES = ["users__logins"] as const;

/** manifest.json의 파일별 건수. 내보내기 도구는 모든 파일을 다 쓴 뒤 마지막에 manifest를 쓴다. */
function manifestCounts(dir: string): Record<string, number> {
  let m: unknown;
  try {
    m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  } catch {
    throw new LegacyImportError(`${dir}의 manifest.json을 읽을 수 없어요.`);
  }
  const counts = (m as { counts?: unknown } | null)?.counts;
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) {
    throw new LegacyImportError("manifest.json에 파일별 건수(counts)가 없어요. 예전 앱 내보내기 도구로 만든 폴더를 주세요.");
  }
  for (const [name, n] of Object.entries(counts)) {
    if (!/^[A-Za-z0-9_]+$/.test(name) || !Number.isInteger(n) || (n as number) < 0) {
      throw new LegacyImportError(`manifest.json의 건수를 읽을 수 없어요: ${name}`);
    }
  }
  return counts as Record<string, number>;
}

/**
 * 폴더가 끝까지 쓰인 내보내기 폴더인지 확인한다. 넣기와 확인 모두 이것을 먼저 통과해야 한다.
 * - manifest.json이 있고, 가져오기가 읽는 파일이 모두 manifest에 있다.
 * - manifest에 적힌 파일이 모두 있고, 문서 줄 수가 건수와 같고, 마지막 줄이 줄바꿈으로 끝난다.
 * 복사 도중 파일이 빠지거나 잘리면 빈 컬렉션이나 일부만 넣지 않고 멈춘다.
 */
export function checkExportDir(dir: string): void {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new LegacyImportError(`폴더가 없어요: ${dir}`);
  if (!fs.existsSync(path.join(dir, "manifest.json"))) {
    throw new LegacyImportError(`${dir}에 manifest.json이 없어요. 예전 앱 내보내기 폴더를 주세요(내보내기가 끝나야 생겨요).`);
  }
  const counts = manifestCounts(dir);
  for (const name of [...IMPORTED_FILES, ...SKIPPED_FILES]) {
    if (!(name in counts)) {
      throw new LegacyImportError(`manifest.json에 ${name} 건수가 없어요. 이 앱의 내보내기 도구로 다시 내보내세요.`);
    }
  }
  for (const [name, n] of Object.entries(counts)) {
    const file = path.join(dir, `${name}.jsonl`);
    if (!fs.existsSync(file)) {
      throw new LegacyImportError(`${name}.jsonl이 없어요(manifest에는 ${n}건). 내보내기 폴더를 처음부터 다시 복사하세요.`);
    }
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/).filter((l) => l.trim()).length;
    if (lines !== n || (n > 0 && !text.endsWith("\n"))) {
      throw new LegacyImportError(
        `${name}.jsonl의 문서가 ${lines}줄인데 manifest에는 ${n}건이에요. 복사가 덜 됐거나 잘린 파일일 수 있어요. 내보내기 폴더를 처음부터 다시 복사하세요.`,
      );
    }
  }
}

/** 컬렉션 파일 하나를 읽는다. 없으면 멈춘다(checkExportDir가 먼저 건수까지 확인한다). 읽을 수 없는 줄이 있으면 멈춘다(그 줄 번호만 알린다). */
export function readCollection(dir: string, name: string): LegacyDoc[] {
  const file = path.join(dir, `${name}.jsonl`);
  if (!fs.existsSync(file)) throw new LegacyImportError(`${name}.jsonl이 없어요.`);
  const out: LegacyDoc[] = [];
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    if (!line.trim()) return;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw new LegacyImportError(`${name}.jsonl ${i + 1}번째 줄을 읽을 수 없어요.`);
    }
    if (!v || typeof v !== "object" || Array.isArray(v) || typeof (v as { _id?: unknown })._id !== "string") {
      throw new LegacyImportError(`${name}.jsonl ${i + 1}번째 줄에 문서 이름(_id)이 없어요.`);
    }
    out.push(v as LegacyDoc);
  });
  return out;
}

/**
 * 이번 내보내기의 manifest에 적힌 파일만 읽고, 없으면 null(OLD_EXPORT_FILES처럼 없어도 되는 파일).
 * manifest에 적힌 파일은 건수 검사를 거쳤다. 폴더에 남은 다른 내보내기의 파일은 세지도 읽지도 않는다.
 */
export function readListedCollection(dir: string, name: string): LegacyDoc[] | null {
  return Object.hasOwn(manifestCounts(dir), name) ? readCollection(dir, name) : null;
}

/** 폴더에 있는 .jsonl 중 가져오기가 모르는 이름(새로 생긴 컬렉션일 수 있다). */
export function unknownFiles(dir: string): string[] {
  const known = new Set<string>([...IMPORTED_FILES, ...SKIPPED_FILES, ...OLD_EXPORT_FILES]);
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => f.slice(0, -".jsonl".length))
    .filter((n) => !known.has(n))
    .sort();
}

/**
 * 예전 시각 값 → Date. 내보내기가 Firestore Timestamp를 {__ts: ISO}로 바꿔 둔다.
 * adminActions 등에는 ISO 문자열, 밀리초·초 숫자, {_seconds}/{seconds} 모양도 있다.
 */
export function when(v: unknown): Date | null {
  let d: Date | null = null;
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) d = new Date(v);
  } else if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    d = new Date(v > 1e11 ? v : v * 1000);
  } else if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.__ts === "string") d = new Date(o.__ts);
    else {
      const s = typeof o._seconds === "number" ? o._seconds : typeof o.seconds === "number" ? o.seconds : null;
      if (s !== null) {
        const ns = typeof o._nanoseconds === "number" ? o._nanoseconds : typeof o.nanoseconds === "number" ? o.nanoseconds : 0;
        d = new Date(s * 1000 + Math.floor(ns / 1e6));
      }
    }
  }
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 예전 날짜 키('YYYY-MM-DD', 'YYYY.MM.DD', 'YYYYMMDD', 숫자 YYYYMMDD) → 'YYYY-MM-DD'. 못 읽으면 null. */
export function legacyDay(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const s = String(v).trim();
  const m = /^(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})\.?$/.exec(s) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100 || !isRealDate(y, mo, d)) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}

/** 'YYYY-MM-DD'의 회계연도 키(3월 시작). */
export function periodOfDay(day: string): string {
  const [y, m] = day.split("-").map(Number) as [number, number];
  return periodKey({ year: y, month: m, day: 1 });
}

/** 시각의 KST 날짜 'YYYY-MM-DD'. */
export function kstDay(at: Date): string {
  const k = kstDate(at);
  return `${k.year}-${pad(k.month)}-${pad(k.day)}`;
}

/** 시각의 UTC 날짜 'YYYY-MM-DD'(예전 앱 일부가 이것을 방문 날짜로 썼다). */
export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD'의 다음 날. */
export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** 숫자로 읽기(쉼표 허용). 못 읽으면 null. */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
}

/** 소수 첫째 자리로(DB numeric(…,1)과 같게). */
export const tenth = (n: number) => Math.round(n * 10) / 10;

export const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
/** 비었으면 null인 글. */
export const strOrNull = (v: unknown): string | null => {
  const s = str(v).trim();
  return s ? s : null;
};
export const email = (v: unknown): string | null => strOrNull(v)?.toLowerCase() ?? null;

/** 예전 계정의 uid(없으면 문서 이름). */
export const legacyUid = (u: LegacyDoc): string => strOrNull(u.uid) ?? u._id;

/** 품목 수량의 끝(그보다 크면 잘못 적힌 값으로 본다). DB의 합계 칸 numeric(7,1)의 끝. */
export const QTY_MAX = 999;
export const TOTAL_MAX = 999999.9;

/** 상품 점수. 읽을 수 없거나 0~999.5 밖이면 null(그 상품은 넣지 않는다). */
export function productPrice(v: unknown): number | null {
  const n = num(v);
  return n === null || n < 0 || n > PRICE_MAX ? null : n;
}
/** 제공 품목 점수. 읽을 수 없거나 0~999.5 밖이면 0(bad). */
export function itemPrice(v: unknown): { price: number; bad: boolean } {
  const n = num(v);
  return n === null || n < 0 || n > PRICE_MAX ? { price: 0, bad: true } : { price: n, bad: false };
}
/** 제공 품목 수량(qty로 적힌 것도). 읽을 수 없거나 1~999 밖이면 1(bad). 읽을 수 없는 값은 예전 앱처럼 1로 본다. */
export function itemQty(it: Record<string, unknown>): { quantity: number; bad: boolean } {
  const n = num(it.quantity ?? it.qty ?? 1);
  if (n === null) return { quantity: 1, bad: false };
  const q = Math.round(n);
  return q < 1 || q > QTY_MAX ? { quantity: 1, bad: true } : { quantity: q, bad: false };
}
/** 품목 합(가져오기와 같은 규칙으로). */
export function itemsSum(items: unknown): number {
  const list = Array.isArray(items) ? items : [];
  return tenth(
    list.reduce<number>((s, raw) => {
      const it = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      return s + tenth(itemPrice(it.price).price) * itemQty(it).quantity;
    }, 0),
  );
}
/** 품목 합이나 교환 기록의 합이 DB 합계 칸을 넘는 제공(넣지 않고 알린다. 실제 데이터에서는 생기지 않을 값). */
export function provisionTooBig(p: LegacyDoc): boolean {
  if (itemsSum(p.items) > TOTAL_MAX) return true;
  const exchanges = Array.isArray(p.exchangeLog) ? p.exchangeLog : [];
  return exchanges.some((raw) => {
    const ex = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
    return itemsSum(ex.from) > TOTAL_MAX || itemsSum(ex.to) > TOTAL_MAX;
  });
}
/** 제공 합계. 읽을 수 없거나 0~999999.9 밖이면 null(품목 합을 쓴다). */
export function provisionTotal(v: unknown): number | null {
  const n = num(v);
  return n === null || n < 0 || n > TOTAL_MAX ? null : n;
}

/** 주민번호처럼 보이는 글자를 지우고, 지운 자리에 남은 겹친 띄어쓰기를 하나로. */
const strip = (s: string) => stripRrn(s).replace(/[ \t]{2,}/g, " ");

/**
 * 고객에 관한 글에서 주민번호처럼 보이는 글자를 지운다. 상품 이름·분류는 사람 정보가 아니고
 * 13자리 바코드가 주민번호 모양과 같아 건드리지 않는다(상품표와 제공 품목 스냅샷 모두).
 */
export function cleanText(v: unknown): { v: string; rrn: boolean } {
  const s = str(v).trim();
  return hasRrn(s) ? { v: strip(s), rrn: true } : { v: s, rrn: false };
}

/** 예전 전화 칸의 글을 새 앱의 번호 모양(0으로 시작)에 맞춘다: +82, 엑셀에서 앞의 0이 빠진 휴대번호. */
const plain = (s: string) => s.normalize("NFKC").replace(/[‐‑‒–—−]/g, "-");
const phoneText = (v: unknown) =>
  plain(str(v))
    .replace(/[()\s]+/g, " ")
    .replace(/ ?([-.]) ?/g, "$1")
    .replace(/(?<!\d)(?:\+\s*82|82(?=[-. ]?1[016789][-. ]?\d{3,4}[-. ]?\d{4}(?!\d)))[-. ]*0?[-. ]*(?=1[016789]|[2-7])/g, "0")
    .replace(/(?<!\d[-. ]?)(?=1[016789][-. ]?\d{3,4}[-. ]?\d{4}(?!\d))/g, "0")
    // 앞에 적힌 다른 숫자(지역번호만 적은 것 등)와 휴대번호가 이어 붙지 않게 나눈다.
    .replace(/ (?=01[016789][-. ]?\d{3,4}[-. ]?\d{4}(?!\d))/g, " / ");

/** 적힌 것이 없다는 뜻으로 넣은 글. 옮길 것이 없다. */
const NOTHING = /^(?:[-.\s]*|없음|없슴|무|x)$/i;

/** 생년월일 칸에 주민번호를 통째로 적은 것이면 앞의 생년월일만 남긴다. */
const birthOnly = (raw: string) => {
  const digits = plain(raw).replace(/\D/g, "");
  return digits.length >= 13 ? digits.slice(0, digits.length >= 15 ? 8 : 6) : raw;
};

/**
 * 예전 고객 문서의 전화·생년월일·성별·상태를 읽는다. 새 칸에 다 담지 못한 글은 kept에 적힌 그대로 모은다.
 * kept는 비고 끝에 붙는다. 내보낸 폴더와 예전 앱을 지운 뒤에는 원래 글을 찾을 곳이 없어서다.
 */
export function legacyPerson(c: LegacyDoc, today: string) {
  const texts = [c.phonePrimary, c.phoneSecondary, c.phone].map(phoneText);
  const phones = pickPhones(texts[0]!, texts.slice(1).join(" / "));
  const used = [phones.primary, phones.secondary];
  // 넣은 번호와 사이의 기호를 빼고도 글자가 남는 칸은(지역번호 없는 번호, 셋째 번호, "딸" 같은 덧붙임) 통째로 남긴다.
  const left = texts.map((t) =>
    t
      .split(/[,/;]/)
      .filter((part) => !used.includes(part.replace(/[-. ]/g, "")))
      .join(" ")
      .replace(/(?<!\d)0\d{1,2}[-. ]?\d{3,4}[-. ]?\d{4}(?!\d)/g, (m) => (used.includes(m.replace(/\D/g, "")) ? " " : m))
      .replace(/[-.,/·;|\s]+/g, " ")
      .trim(),
  );
  const phoneKept = [...new Set([c.phonePrimary, c.phoneSecondary, c.phone].filter((_, i) => left[i] && !NOTHING.test(left[i]!)).map((v) => str(v).trim()))];

  const birthRaw = str(c.birth).trim();
  const birth = birthRaw ? parseBirth(birthRaw, today) : null;
  const gender = parseGender(str(c.gender));
  const status = parseStatus(str(c.status));
  const kept = [
    phoneKept.length ? `전화 ${phoneKept.join(" / ")}` : "",
    birthRaw && !birth ? `생년월일 ${birthOnly(birthRaw)}` : "",
    gender === undefined ? `성별 ${str(c.gender).trim()}` : "",
    status === undefined ? `상태 ${str(c.status).trim()}` : "",
  ].filter(Boolean);
  // 주민번호처럼 보이는 글자는 여기서도 지운다.
  const line = cleanText(plain(kept.join(", ")));
  const note = cleanText(c.note);
  return {
    phones,
    phoneKept: phoneKept.length > 0,
    birthRaw,
    birth,
    gender,
    status,
    note: line.v ? [note.v, `[예전 앱에 적힌 것] ${line.v}`].filter(Boolean).join("\n") : note.v,
    rrn: note.rrn || line.rrn,
  };
}

/** 바코드가 들어 있는 칸 이름(그 아래 값은 모두 두고 지우지 않는다). */
const BARCODE_KEY = /barcode|바코드|^ean$/i;

/**
 * 예전 승인 요청·기록의 값에서 주민번호처럼 보이는 글자를 지운다(안쪽 값까지).
 * 바코드 칸과 그 아래(예: changes.barcode.from)는 13자리라 건드리지 않는다. hit: 지운 것이 있었는지.
 */
export function scrubRrn(v: unknown): { v: unknown; hit: boolean } {
  let hit = false;
  const walk = (x: unknown): unknown => {
    if (typeof x === "string") {
      if (!hasRrn(x)) return x;
      hit = true;
      return strip(x);
    }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, e]) => [k, BARCODE_KEY.test(k) ? e : walk(e)]));
    return x;
  };
  const out = walk(v);
  return { v: out, hit };
}

/** 보고서. 개수와 새 DB 번호(또는 파일 줄 번호)만 남기고 이름·전화 같은 개인정보는 넣지 않는다. */
export class Report {
  counts: Record<string, number> = {};
  issues: Record<string, { count: number; samples: (number | string)[] }> = {};
  add(key: string, n = 1): void {
    this.counts[key] = (this.counts[key] ?? 0) + n;
  }
  /** ref: 새 DB 번호, 또는 들어가지 않은 줄이면 '파일:줄'. 고칠 것을 빠짐없이 찾을 수 있게 모두 남긴다. */
  issue(key: string, ref?: number | string): void {
    const e = (this.issues[key] ??= { count: 0, samples: [] });
    e.count++;
    if (ref !== undefined) e.samples.push(ref);
  }
}

/**
 * 보고서의 '확인할 것' 이름마다 한국어 설명. 화면(pos import-legacy)과 docs/migration.md가 같은 말을 쓴다.
 * 보고서 파일에는 이름(영어)만 남는다.
 */
export const ISSUE_TEXT: Record<string, string> = {
  "users.same_uid_skipped": "같은 uid의 예전 계정 문서가 둘 이상(처음 것만 넣음, 파일 줄 번호)",
  "users.same_email": "같은 이메일을 쓰는 예전 계정이 둘 이상(모두 넣고, 이메일로 찾을 때는 처음 계정)",
  "products.bad_price_skipped": "가격을 읽을 수 없거나 0~999.5 밖인 상품(넣지 않음, 파일 줄 번호)",
  "products.no_name": "이름이 빈 상품",
  "products.price_not_half_point": "가격이 0.5 단위가 아닌 상품(소수 첫째 자리까지 넣음)",
  "products.same_barcode": "바코드가 같은 상품이 둘 이상(모두 넣음)",
  "category_policies.empty_or_same_category_skipped": "분류 이름이 비었거나 겹치는 정책(넣지 않음)",
  "category_policies.unknown_mode_as_category": "모르는 정책 방식(예전 앱처럼 분류 기준으로)",
  "customers.no_name": "이름이 빈 고객",
  "customers.no_birth": "생년월일이 빈 고객",
  "customers.birth_yymmdd_set_empty": "생년월일이 6자리라 세기를 알 수 없어 비움",
  "customers.birth_excel_number_set_empty": "생년월일이 엑셀 날짜 번호라 비움",
  "customers.birth_not_a_date_set_empty": "생년월일 8자리가 없는 날짜라 비움",
  "customers.birth_unreadable_set_empty": "생년월일을 읽을 수 없어 비움",
  "customers.unknown_gender_set_empty": "성별을 알 수 없어 비움",
  "customers.unknown_status_set_to_중단": "상태를 알 수 없어 '중단'으로(값별 개수는 보고서 counts)",
  "customers.extra_phones_dropped": "전화번호가 셋 이상이라 둘만 전화 칸에 넣음(나머지는 비고에 남김)",
  "customers.phone_kept_in_note": "전화 칸에 번호로 읽지 못한 글이 있어 적힌 그대로 비고에 남김",
  "customers.rrn_like_text_removed": "주민번호처럼 보이는 글자를 지움(이름·지역·주소·메모·이용자구분·분류)",
  "customers.same_name_birth": "이름과 생년월일이 같은 고객 묶음(합치지 않음)",
  "customers.no_updated_at": "수정 시각이 없는 고객",
  "customers.created_at_set_to_import_time": "만든 시각을 알 수 없어 옮긴 시각으로",
  "visits.bad_date_skipped": "날짜를 읽을 수 없는 방문(넣지 않음)",
  "visits.same_day_twice_skipped": "같은 고객 같은 날 방문이 둘 이상(하나만)",
  "visits.period_key_fixed": "방문 기간 표시를 날짜에 맞게 고침",
  "visits.customer_map_bad_date_skipped": "고객 문서의 방문 날짜를 읽을 수 없음(넣지 않음)",
  "visits.customer_map_period_key_mismatch": "고객 문서의 방문 날짜가 기간 표시와 다름",
  "visits.customer_map_utc_day_merged": "예전 앱의 하루 밀린 방문 날짜를 제공 날짜에 맞춤",
  "visits.restored_from_provision": "제공은 있는데 방문이 없어 제공 날짜로 방문을 채움",
  "provisions.no_time_skipped": "시각이 없는 제공(넣지 않음, 파일 줄 번호)",
  "provisions.item_sum_too_big_skipped": "품목 합이 DB 합계 칸(999999.9)을 넘는 제공(넣지 않음, 파일 줄 번호)",
  "provisions.no_customer": "고객이 적히지 않은 제공",
  "provisions.customer_gone": "고객이 지워진 제공(고객 없이 넣음)",
  "provisions.no_total_used_item_sum": "합계가 없거나 읽을 수 없어 품목 합으로",
  "provisions.total_differs_from_items": "합계가 품목 합과 다름(예전 합계 유지)",
  "provisions.zero_total_with_items": "품목은 있는데 합계가 0",
  "provisions.total_over_limit": "합계가 30점을 넘음",
  "provisions.quarter_key_fixed_to_kst": "분기 표시를 한국 시각에 맞게 고침",
  "provisions.item_product_gone": "지워진 상품이 들어 있는 제공",
  "provisions.handler_not_a_legacy_account": "처리한 사람이 예전 계정 목록에 없음(이메일은 그대로 표시)",
  "provisions.rrn_like_text_removed": "제공 기록의 고객 이름에서 주민번호처럼 보이는 글자를 지움",
  "items.bad_quantity_set_to_1": "품목 수량이 1~999 밖이라 1로",
  "items.bad_price_set_to_0": "품목 가격을 읽을 수 없거나 0~999.5 밖이라 0으로",
  "items.price_not_half_point": "품목 가격이 0.5 단위가 아님(소수 첫째 자리까지 넣음)",
  "lifelove.provision_without_customer_flag": "생명사랑 제공인데 고객 표시가 없음",
  "lifelove.customer_flag_without_provision": "고객은 생명사랑 표시인데 생명사랑 제공이 없음",
  "approvals.marked_approved_in_old_app": "예전 앱에 '승인됨'으로 남은 요청(취소됨으로 닫음)",
  "approvals.rrn_like_text_removed": "승인 요청 내용에서 주민번호처럼 보이는 글자를 지움",
  "audit_logs.no_time_set_to_import_time": "시각이 없는 기록(옮긴 시각으로)",
  "audit_logs.rrn_like_text_removed": "예전 기록 내용에서 주민번호처럼 보이는 글자를 지움",
};

/** 화면에 보일 한 줄: 설명이 있으면 설명과 이름을 같이. */
export function issueLine(key: string, count: number): string {
  const text = ISSUE_TEXT[key];
  return text ? `${text} (${key}): ${count}` : `${key}: ${count}`;
}
