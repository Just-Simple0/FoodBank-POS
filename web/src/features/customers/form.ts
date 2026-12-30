import { formatPhone } from "../../lib/format";
import type { CustomerDetail, CustomerFields, CustomerStatus } from "../../api/customers";
import { josa } from "../../lib/josa";
import { hasRrn } from "../../lib/rrn";

/** 입력칸의 글자 그대로. 저장할 때 toFields로 정리한다. */
export interface CustomerForm {
  name: string;
  birth: string;
  gender: "" | "남" | "여";
  status: CustomerStatus;
  region1: string;
  address: string;
  phonePrimary: string;
  phoneSecondary: string;
  userType: string;
  category: string;
  note: string;
}

/** 판에 보이는 순서. 첫 틀린 칸을 찾거나 바뀐 칸을 말할 때 이 순서를 쓴다. */
export const FIELD_LABEL: Record<keyof CustomerForm, string> = {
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
export const FIELDS = Object.keys(FIELD_LABEL) as (keyof CustomerForm)[];

/** 고르거나 직접 적는 칸의 목록(예전 앱과 같음). */
export const USER_TYPES = ["긴급지원대상자", "기초생활보장수급자", "차상위계층", "저소득층", "기초생활보장수급탈락자"];
export const CATEGORIES = [
  "결식아동",
  "다문화가정",
  "독거어르신",
  "소년소녀가장",
  "외국인노동자",
  "재가장애인",
  "저소득가정",
  "조손가정",
  "한부모가정",
  "기타",
  "청장년1인가구",
  "미혼모부가구",
  "부부중심가구",
  "노인부부가구",
  "새터민가구",
  "공통체가구",
];

export type FormErrors = Partial<Record<keyof CustomerForm, string>>;

export const emptyForm = (): CustomerForm => ({
  name: "",
  birth: "",
  gender: "",
  status: "지원",
  region1: "",
  address: "",
  phonePrimary: "",
  phoneSecondary: "",
  userType: "",
  category: "",
  note: "",
});

export function formOf(c: CustomerDetail): CustomerForm {
  return {
    name: c.name,
    birth: c.birth ?? "",
    gender: c.gender ?? "",
    status: c.status,
    region1: c.region1,
    address: c.address,
    phonePrimary: c.phonePrimary ? formatPhone(c.phonePrimary) : "",
    phoneSecondary: c.phoneSecondary ? formatPhone(c.phoneSecondary) : "",
    userType: c.userType,
    category: c.category,
    note: c.note,
  };
}

/** 생년월일 칸의 연·월·일. 모양이 아니면 null. */
function splitBirth(raw: string): [number, number, number] | null {
  const s = raw.trim();
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(s) ?? /^(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*\.?$/.exec(s);
  return m && [Number(m[1]), Number(m[2]), Number(m[3])];
}
const isRealDay = (y: number, mo: number, d: number) => {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
};

/**
 * 생년월일: 8자리 숫자(19480312) 또는 연·월·일을 . - / 로 나눈 것(1948.3.12). 6자리(480312)는 세기를 알 수 없어 받지 않는다.
 * 서버와 같은 규칙. 있는 날짜이고 1900년부터 오늘까지만.
 */
export function parseBirth(raw: string, today: string): string | null {
  const ymd = splitBirth(raw);
  if (!ymd || !isRealDay(...ymd)) return null;
  const [y, mo, d] = ymd;
  const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (y < 1900 || day > today) return null;
  return day;
}

/** parseBirth가 받지 않은 까닭과 할 일. */
export const BIRTH_FORMAT = "1948-03-12처럼 네 자리 연도로 적어 주세요.";
function birthError(raw: string): string {
  const ymd = splitBirth(raw);
  if (!ymd) return BIRTH_FORMAT;
  if (!isRealDay(...ymd)) return "달력에 없는 날짜예요. 월과 일을 다시 봐 주세요.";
  return ymd[0] < 1900 ? "1900년보다 앞선 날짜예요. 연도를 다시 봐 주세요." : "오늘보다 뒤인 날짜예요. 연도를 다시 봐 주세요.";
}

/** 처음과 달라진 칸(앞뒤 빈칸, 전화번호·생년월일의 구분 글자만 다른 것은 같은 것으로 본다). */
export function changedKeys(form: CustomerForm, base: CustomerForm): (keyof CustomerForm)[] {
  const plain = (f: CustomerForm, k: keyof CustomerForm) => {
    const v = f[k].trim();
    if (k === "phonePrimary" || k === "phoneSecondary") return v.replace(/[\s\-.()]/g, "");
    if (k === "birth") return parseBirth(v, "9999-12-31") ?? v;
    return v;
  };
  return FIELDS.filter((k) => plain(form, k) !== plain(base, k));
}

/** 그 칸을 보여 주는 고객 표의 열. 표에 없는 칸(보조 전화번호)은 적지 않는다. */
const COLUMN: Partial<Record<keyof CustomerForm, string>> = { name: "name", birth: "birth", gender: "birth", status: "status", region1: "region1", address: "address", phonePrimary: "phone", userType: "type", category: "category", note: "note" };
export const columnsOf = (keys: readonly (keyof CustomerForm)[]) => keys.flatMap((k) => COLUMN[k] ?? []);

/** 바뀐 칸 이름을 한 줄로. 많으면 셋까지만 적고 나머지는 수로. */
export function nameFields(keys: readonly (keyof CustomerForm)[]): string {
  const names = keys.map((k) => FIELD_LABEL[k]);
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} 외 ${names.length - 3}칸` : names.join(", ");
}

/** 전화번호 칸: 숫자만 남겨 0으로 시작하는 9~11자리인지. 빈 칸은 null. */
function parsePhone(raw: string): string | null | undefined {
  const d = raw.replace(/[\s\-.()]/g, "");
  if (!d) return null;
  return /^0\d{8,10}$/.test(d) ? d : undefined;
}

function phoneError(raw: string): string {
  const d = raw.replace(/[\s\-.()]/g, "");
  if (!d.startsWith("0")) return "0으로 시작하는 전화번호를 적어 주세요.";
  if (!/^\d+$/.test(d)) return "전화번호는 숫자로 적어 주세요.";
  return d.length < 9 ? "전화번호가 짧아요. 빠진 숫자가 없는지 봐 주세요." : "전화번호가 길어요. 더 들어간 숫자가 없는지 봐 주세요.";
}

/** base는 고치는 고객을 불러온 값. 옛 고객의 빈 생년월일은 비운 채 두어도 저장된다(비고만 고칠 때 막히지 않게). 서버와 같은 규칙. */
export function validate(f: CustomerForm, today: string, base?: CustomerForm): { fields?: CustomerFields; errors: FormErrors } {
  const errors: FormErrors = {};
  const name = f.name.trim();
  if (!name) errors.name = "이름을 적어 주세요.";
  else if (name.length > 40) errors.name = "이름은 40자까지 적을 수 있어요.";
  const birth = parseBirth(f.birth, today);
  if (!f.birth.trim()) {
    if (!base || base.birth !== "") errors.birth = "생년월일을 적어 주세요.";
  } else if (!birth) errors.birth = birthError(f.birth);
  const p1 = parsePhone(f.phonePrimary);
  const p2 = parsePhone(f.phoneSecondary);
  if (p1 === undefined) errors.phonePrimary = phoneError(f.phonePrimary);
  if (p2 === undefined) errors.phoneSecondary = phoneError(f.phoneSecondary);
  const limits: [keyof CustomerForm, number, string][] = [
    ["region1", 40, "행정구역"],
    ["address", 200, "주소"],
    ["userType", 40, "이용자구분"],
    ["category", 40, "이용자분류"],
    ["note", 500, "비고"],
  ];
  for (const [k, max, label] of limits) if (f[k].trim().length > max) errors[k] = `${josa(label, "은/는")} ${max}자까지 적을 수 있어요.`;
  // 주민번호는 받지 않는다(서버도 막는다).
  for (const k of ["name", "region1", "address", "userType", "category", "note"] as const) {
    if (!errors[k] && hasRrn(f[k])) errors[k] = "주민등록번호는 적지 않아요.";
  }
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    fields: {
      name,
      birth,
      gender: f.gender || null,
      status: f.status,
      region1: f.region1.trim(),
      address: f.address.trim(),
      phonePrimary: p1 ?? null,
      phoneSecondary: p2 ?? null,
      userType: f.userType.trim(),
      category: f.category.trim(),
      note: f.note.trim(),
    },
  };
}
