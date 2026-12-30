import { createHash } from "node:crypto";
import { z } from "zod";
import { text } from "./text.js";

/** 고객 상태. 담당자는 '지원'만 본다(설계 3장). */
export const STATUSES = ["지원", "중단", "제외", "사망"] as const;
export type CustomerStatus = (typeof STATUSES)[number];
const GENDERS = ["남", "여"] as const;

/**
 * 이름에서 지우는 글자: 공백류(전각·줄바꿈 없는 공백 포함)와 하이픈.
 * DB 로캘에 따라 [[:space:]]가 달라지지 않도록 JS와 SQL이 같은 목록을 쓴다.
 * 003_customers.sql의 색인 식도 이 목록과 같아야 한다.
 */
const SPACE_CHARS = " \\t\\n\\v\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff";
const SPACE_RE = new RegExp(`[${SPACE_CHARS}]+`, "g");
const NAME_STRIP_RE = new RegExp(`[${SPACE_CHARS}-]`, "g");

/** 이름 비교용: 소문자, 공백·하이픈 없앰(예전 앱과 같음). */
export const NAME_NORM_SQL = nameNormSql("name");
export function nameNormSql(col: string): string {
  return `regexp_replace(lower(${col}), '[${SPACE_CHARS}-]', '', 'g')`;
}
/** tidyName과 같은 정리를 SQL에서(공백류를 보통 공백 하나로, 앞뒤 공백 없앰). */
export function tidyNameSql(col: string): string {
  return `btrim(regexp_replace(${col}, '[${SPACE_CHARS}]+', ' ', 'g'))`;
}
export function normalizeName(s: string): string {
  return s.toLowerCase().replace(NAME_STRIP_RE, "");
}
/** 저장할 이름: 공백류를 보통 공백 하나로, 앞뒤 공백 없앰. */
export function tidyName(s: string): string {
  return s.replace(SPACE_RE, " ").trim();
}

/**
 * 주민등록번호 모양(앞 6자리, 뒤 7자리. 하이픈·공백 있어도 됨). 주민번호는 서버로 받지도 저장하지도 않는다(설계 4장).
 * 화면이 먼저 생년월일·성별만 뽑아 보내고, 서버는 남은 것을 지우거나 막는다.
 */
// 13자리(가운데 하이픈 가능), 뒤를 *로 가린 모양, 엑셀이 숫자로 바꿔 앞의 0을 잃은 12자리(2000년대생). 05로 시작하는 12자리는 0507 같은 안심번호라 남긴다.
// 끝 경계는 모양마다 따로 둔다(온전한 번호 뒤에 *·x가 붙어도 지운다).
const RRN_SOURCE = "(?<!\\d)(?:\\d{6}[ \\t]*-?[ \\t]*\\d{7}(?!\\d)|\\d{6}[ \\t]*-[ \\t]*\\d[*xX]{6}(?![\\d*xX])|(?!05)\\d{12}(?!\\d))";
export function hasRrn(s: string): boolean {
  return new RegExp(RRN_SOURCE).test(s);
}
export function stripRrn(s: string): string {
  return s.replace(new RegExp(RRN_SOURCE, "g"), "").trim();
}

/** 담당자의 목록·내보내기에서 빼는 칸(상태·이용자구분·이용자분류). 고객 정보 판에는 보인다(#35). */
export const LIST_HIDDEN_FIELDS = ["status", "userType", "category"] as const;

/** 고객 한 명의 값(화면·API에서 쓰는 이름). */
export interface CustomerFields {
  name: string;
  /** 'YYYY-MM-DD'. 옛 데이터에는 없을 수 있다. */
  birth: string | null;
  gender: "남" | "여" | null;
  status: CustomerStatus;
  region1: string;
  address: string;
  /** 숫자만 */
  phonePrimary: string | null;
  phoneSecondary: string | null;
  userType: string;
  category: string;
  note: string;
}
export type FieldName = keyof CustomerFields;
export const FIELD_NAMES: readonly FieldName[] = [
  "name",
  "birth",
  "gender",
  "status",
  "region1",
  "address",
  "phonePrimary",
  "phoneSecondary",
  "userType",
  "category",
  "note",
];

/** DB 열 이름. */
export const COLUMN: Record<FieldName, string> = {
  name: "name",
  birth: "birth",
  gender: "gender",
  status: "status",
  region1: "region1",
  address: "address",
  phonePrimary: "phone_primary",
  phoneSecondary: "phone_secondary",
  userType: "user_type",
  category: "category",
  note: "note",
};

export interface CustomerDbRow {
  id: number;
  name: string;
  birth: string | null;
  gender: "남" | "여" | null;
  status: CustomerStatus;
  region1: string;
  address: string;
  phone_primary: string | null;
  phone_secondary: string | null;
  user_type: string;
  category: string;
  note: string;
  created_at: Date;
  updated_at: Date;
}
export const CUSTOMER_COLS =
  "id, name, birth, gender, status, region1, address, phone_primary, phone_secondary, user_type, category, note, created_at, updated_at";

export function fieldsOf(r: CustomerDbRow): CustomerFields {
  return {
    name: r.name,
    birth: r.birth,
    gender: r.gender,
    status: r.status,
    region1: r.region1,
    address: r.address,
    phonePrimary: r.phone_primary,
    phoneSecondary: r.phone_secondary,
    userType: r.user_type,
    category: r.category,
    note: r.note,
  };
}

/** 있는 날짜인지(윤년 포함). */
export function isRealDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * 생년월일을 'YYYY-MM-DD'로. 8자리 숫자(구분자는 . - / 공백 무엇이든)만 받고, 없는 날짜나
 * 1900년 전·미래 연도는 null. 6자리(YYMMDD)는 세기를 알 수 없어 받지 않는다.
 */
export function parseBirth(raw: string, today: string): string | null {
  const s = raw.trim();
  const m = /^(\d{4})[.\-/\s]?(\d{1,2})[.\-/\s]?(\d{1,2})\.?$/.exec(s);
  if (!m) return null;
  if (!/[.\-/\s]/.test(s) && s.replace(/\D/g, "").length !== 8) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || !isRealDate(y, mo, d)) return null;
  const key = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return key > today ? null : key;
}

/** 국내 전화번호(숫자만): 0으로 시작하는 9~11자리. */
const isPhoneDigits = (s: string) => /^0\d{8,10}$/.test(s);
const isMobile = (s: string) => /^01[016789]/.test(s);

/** 앞뒤가 다른 숫자에 붙지 않은 번호 하나. */
const PHONE_RE = /(?<!\d)0\d{1,2}[-. ]?\d{3,4}[-. ]?\d{4}(?!\d)/g;

/**
 * 칸 안의 글에서 전화번호를 뽑는다(여러 개, 괄호·하이픈·점·공백·쉼표·빗금 섞여도 됨).
 * 앞뒤가 다른 숫자에 붙지 않은 0으로 시작하는 9~11자리만 번호로 본다(주민번호 조각 같은 것은 버린다).
 */
export function extractPhones(textValue: string): string[] {
  const out: string[] = [];
  const cleaned = textValue.replace(/[()]/g, " ");
  for (const m of cleaned.matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\D/g, "");
    if (isPhoneDigits(digits) && !out.includes(digits)) out.push(digits);
  }
  return out;
}

/**
 * 엑셀 전화 칸에서 앞에 적힌 숫자(지역번호만 적은 것 등)와 그 뒤의 휴대번호·070 번호가 한 번호로 이어 붙지 않게 나눈다.
 * 예전 자료 옮기기는 제 규칙(legacy/data.ts)으로 읽으니 여기를 고쳐도 달라지지 않는다.
 */
export function splitPhones(textValue: string): string {
  return textValue.replace(/[()]/g, " ").replace(/(?<=\d)[-. ](?=0(?:1[016789]|70)[-. ]?\d{3,4}[-. ]?\d{4}(?!\d))/g, " / ");
}
/** splitPhones로 나눈 글에서 어느 번호에도 들지 않은 숫자들(적힌 모양대로). */
export function unreadDigits(split: string): string[] {
  return split.replace(PHONE_RE, " / ").match(/\p{Nd}+(?:[-. ]\p{Nd}+)*/gu) ?? [];
}

/**
 * 휴대전화 칸과 일반 전화 칸에서 대표·보조 번호를 고른다(예전 앱과 같은 순서).
 * 대표: 휴대전화 칸의 첫 휴대번호 → 아무 칸의 첫 휴대번호 → 아무 번호. 보조: 나머지 중 휴대번호 → 아무 번호.
 * 세 번째부터는 버리고, 버린 수를 알려 준다.
 */
export function pickPhones(mobileText: string, telText: string): { primary: string | null; secondary: string | null; dropped: number } {
  const fromMobile = extractPhones(mobileText);
  const fromTel = extractPhones(telText);
  const all = [...fromMobile, ...fromTel.filter((p) => !fromMobile.includes(p))];
  const primary = fromMobile.find(isMobile) ?? all.find(isMobile) ?? all[0] ?? null;
  const rest = all.filter((p) => p !== primary);
  const secondary = rest.find(isMobile) ?? rest[0] ?? null;
  return { primary, secondary, dropped: Math.max(0, all.length - 2) };
}

/** 성별 글을 '남'·'여'로. 빈 칸은 null, 못 읽으면 undefined. */
export function parseGender(raw: string): "남" | "여" | null | undefined {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (["남", "남자", "남성", "m", "male"].includes(s)) return "남";
  if (["여", "여자", "여성", "f", "female"].includes(s)) return "여";
  return undefined;
}

export function parseStatus(raw: string): CustomerStatus | null | undefined {
  const s = raw.trim();
  if (!s) return null;
  return (STATUSES as readonly string[]).includes(s) ? (s as CustomerStatus) : undefined;
}

const noRrn = (s: string) => !hasRrn(s);
const NO_RRN = "주민등록번호는 적지 않아요.";
const short = (max: number) => text().pipe(z.string().trim().max(max)).refine(noRrn, NO_RRN);
const phone = z
  .string()
  .transform((s) => s.replace(/\D/g, ""))
  .refine((s) => s === "" || isPhoneDigits(s), "전화번호는 0으로 시작하는 9~11자리 숫자예요.")
  .transform((s) => (s === "" ? null : s))
  .nullable()
  .default(null);

/**
 * 화면에서 한 명을 추가·수정할 때 받는 값. 생년월일은 필수(예전 앱과 같음).
 * emptyBirth는 고치기에서만: 옛 고객의 빈 생년월일은 비운 채 두게 받는다. 있던 것을 비우는지는 부르는 쪽이 막는다.
 */
export function customerInput(today: () => string, { emptyBirth = false } = {}) {
  const empty = (s: string | null) => emptyBirth && !s?.trim();
  return z
    .object({
      name: text().pipe(z.string().transform(tidyName).pipe(z.string().min(1, "이름을 적으세요.").max(40))).refine(noRrn, NO_RRN),
      birth: z
        .string()
        .nullable()
        .refine((s) => empty(s) || parseBirth(s ?? "", today()) !== null, "생년월일이 올바르지 않아요."),
      gender: z.enum(GENDERS).nullable().default(null),
      status: z.enum(STATUSES).default("지원"),
      region1: short(40).default(""),
      address: short(200).default(""),
      phonePrimary: phone,
      phoneSecondary: phone,
      userType: short(40).default(""),
      category: short(40).default(""),
      note: short(500).default(""),
    })
    .transform((v): CustomerFields => {
      const birth = parseBirth(v.birth ?? "", today());
      // 보조 번호만 적었으면 대표로 올린다. 같은 번호를 두 번 적으면 하나만.
      let { phonePrimary, phoneSecondary } = v;
      if (!phonePrimary && phoneSecondary) [phonePrimary, phoneSecondary] = [phoneSecondary, null];
      if (phoneSecondary === phonePrimary) phoneSecondary = null;
      return { ...v, birth, phonePrimary, phoneSecondary };
    });
}

export type Changes = Partial<Record<FieldName, { from: unknown; to: unknown }>>;

/** 바뀐 칸만. */
export function diffFields(before: CustomerFields, after: Partial<CustomerFields>): Changes {
  const out: Changes = {};
  for (const k of FIELD_NAMES) {
    if (!(k in after)) continue;
    const to = after[k];
    if (to !== before[k]) out[k] = { from: before[k], to };
  }
  return out;
}

/**
 * 비고를 뺀 나머지 칸을 줄인 값. 담당자는 비고를 바로 고칠 수 있어(#34) 승인을 기다리는 사이 비고만 바뀔 수 있다.
 * 승인할 때 판(version)이 달라도 이 값이 같으면 비고만 바뀐 것이라 그대로 반영한다(비고는 건드리지 않는다).
 */
export function digestWithoutNote(v: CustomerFields): string {
  return createHash("sha256")
    .update(JSON.stringify(FIELD_NAMES.filter((k) => k !== "note").map((k) => v[k])))
    .digest("base64url");
}

/** 목록·내보내기에 보일 값. 담당자에게는 숨기는 칸을 뺀다. */
export function listFields<T extends Partial<Record<FieldName, unknown>>>(v: T, manager: boolean): T {
  if (manager) return v;
  const copy = { ...v };
  for (const k of LIST_HIDDEN_FIELDS) delete copy[k];
  return copy;
}
