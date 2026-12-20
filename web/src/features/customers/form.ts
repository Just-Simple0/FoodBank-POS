import type { CustomerDetail, CustomerFields, CustomerStatus } from "../../api/customers";
import { josa } from "../../lib/josa";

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
    status: c.status ?? "지원",
    region1: c.region1,
    address: c.address,
    phonePrimary: c.phonePrimary ?? "",
    phoneSecondary: c.phoneSecondary ?? "",
    userType: c.userType ?? "",
    category: c.category ?? "",
    note: c.note,
  };
}

/**
 * 생년월일: 8자리 숫자(19480312) 또는 연·월·일을 . - / 로 나눈 것(1948.3.12). 6자리(480312)는 세기를 알 수 없어 받지 않는다.
 * 서버와 같은 규칙. 있는 날짜이고 1900년부터 오늘까지만.
 */
export function parseBirth(raw: string, today: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})(\d{2})(\d{2})$/.exec(s);
  if (!m) m = /^(\d{4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\s*\.?$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (y < 1900 || day > today) return null;
  return day;
}

/** 전화번호 칸: 숫자만 남겨 0으로 시작하는 9~11자리인지. 빈 칸은 null. */
function parsePhone(raw: string): string | null | undefined {
  const d = raw.replace(/[\s\-.()]/g, "");
  if (!d) return null;
  return /^0\d{8,10}$/.test(d) ? d : undefined;
}

export function validate(f: CustomerForm, today: string): { fields?: CustomerFields; errors: FormErrors } {
  const errors: FormErrors = {};
  const name = f.name.trim();
  if (!name) errors.name = "이름을 적어 주세요.";
  else if (name.length > 40) errors.name = "이름은 40자까지 적을 수 있어요.";
  const birth = parseBirth(f.birth, today);
  if (!f.birth.trim()) errors.birth = "생년월일을 적어 주세요.";
  else if (!birth) errors.birth = "1948-03-12처럼 네 자리 연도로 적어 주세요.";
  const p1 = parsePhone(f.phonePrimary);
  const p2 = parsePhone(f.phoneSecondary);
  if (p1 === undefined) errors.phonePrimary = "0으로 시작하는 전화번호를 적어 주세요.";
  if (p2 === undefined) errors.phoneSecondary = "0으로 시작하는 전화번호를 적어 주세요.";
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
    if (!errors[k] && /(?<!\d)(?:\d{6}[ \t]*-?[ \t]*\d{7}(?!\d)|\d{6}[ \t]*-[ \t]*\d[*xX]{6}(?![\d*xX])|\d{12}(?!\d))/.test(f[k])) errors[k] = "주민등록번호는 적지 않아요.";
  }
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    fields: {
      name,
      birth: birth!,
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
