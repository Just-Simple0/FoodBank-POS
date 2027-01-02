import type { ImportRow } from "../../api/customers";
import { writeTemplate, type TemplateColumn } from "../../lib/importTemplate";
import { matchAliases, normHeader } from "../../lib/sheetHeader";
import { readFirstSheet, XlsxError, type SheetRow } from "../../lib/xlsx";

/**
 * 고객 명단 엑셀을 서버에 보낼 줄로 바꾼다.
 * 주민번호 칸은 이 PC에서만 읽어 생년월일·성별을 채우는 데 쓰고, 서버로는 보내지 않는다.
 */

type Field = "name" | "rrn" | "birth" | "gender" | "status" | "region1" | "address" | "userType" | "category" | "note";

/** 머리줄 이름(공백·괄호 등을 뺀 소문자)과 맞춰 볼 이름들. 앞에 있을수록 먼저. */
const ALIASES: Record<Field, string[]> = {
  name: ["성명", "이름", "이용자명", "고객명", "대상자명", "name"],
  rrn: ["주민등록번호", "주민번호"],
  birth: ["생년월일", "생년월", "출생일", "출생", "birth"],
  gender: ["성별", "gender"],
  status: ["상태", "지원상태"],
  region1: ["행정구역", "행정동", "관할주민센터", "주민센터", "지역", "센터"],
  address: ["주소", "도로명주소", "거주지"],
  userType: ["이용자구분", "구분", "지원자격"],
  category: ["이용자분류", "분류", "세대유형"],
  note: ["비고", "메모", "특이사항"],
};

const isMobileHeader = (h: string) => /휴대|핸드폰|모바일|cell|handphone|^hp|mobile/.test(h) || /^연락처1$/.test(h);
const isTelHeader = (h: string) => !isMobileHeader(h) && /전화|연락처|자택|tel|phone/.test(h);

/** 대표·보조 전화가 나뉜 명단(이 앱의 양식·내보낸 파일). 보조 칸이 있을 때만 이렇게 읽는다. */
const PHONE2_ALIASES = ["보조전화번호", "보조전화", "보조연락처"];
const PHONE1_ALIASES = ["대표전화번호", "대표전화", "전화번호", "연락처"];

const FIELD_LABEL: Record<Field | "phone1" | "phone2", string> = {
  name: "이름",
  rrn: "주민등록번호",
  birth: "생년월일",
  gender: "성별",
  status: "상태",
  region1: "행정구역",
  address: "주소",
  userType: "이용자구분",
  category: "이용자분류",
  note: "비고",
  phone1: "전화번호",
  phone2: "보조 전화번호",
};

export interface ColumnMap {
  headerRow: number;
  fields: Partial<Record<Field | "phone1" | "phone2", number>>;
  mobile: number[];
  tel: number[];
  /** 알아본 칸 이름(안내용). */
  recognized: string[];
}

/** 위에서 20줄 안에서 이름 칸이 있는 줄을 머리줄로 본다(위에 제목 줄이 있어도 된다). */
export function findColumns(rows: SheetRow[]): ColumnMap | null {
  for (const r of rows.slice(0, 20)) {
    const heads = r.cells.map(normHeader);
    if (!heads.some((h) => ALIASES.name.includes(h))) continue;
    const used = new Set<number>();
    const fields: ColumnMap["fields"] = matchAliases(heads, ALIASES, used);
    const p2 = heads.findIndex((h, idx) => PHONE2_ALIASES.includes(h) && !used.has(idx));
    if (p2 >= 0) {
      fields.phone2 = p2;
      used.add(p2);
      for (const alias of PHONE1_ALIASES) {
        const i = heads.findIndex((h, idx) => h === alias && !used.has(idx));
        if (i >= 0) {
          fields.phone1 = i;
          used.add(i);
          break;
        }
      }
      // 대표 칸 이름이 다르면(휴대폰·집전화 등) 앞에 있는 전화 칸을 대표로 본다. 서버는 나뉜 명단에서 다른 전화 칸을 쓰지 않는다.
      if (fields.phone1 === undefined) {
        const i = heads.findIndex((h, idx) => !!h && !used.has(idx) && (isMobileHeader(h) || isTelHeader(h)));
        if (i >= 0) {
          fields.phone1 = i;
          used.add(i);
        }
      }
    }
    const mobile: number[] = [];
    const tel: number[] = [];
    heads.forEach((h, i) => {
      if (used.has(i) || !h) return;
      if (isMobileHeader(h)) mobile.push(i);
      else if (isTelHeader(h)) tel.push(i);
    });
    const recognized = [...used, ...mobile, ...tel].sort((a, b) => a - b).map((i) => r.cells[i]!);
    return { headerRow: r.row, fields, mobile, tel, recognized };
  }
  return null;
}

/**
 * 주민번호(앞 6자리 + 뒤 첫 자리만 있어도 된다)에서 생년월일·성별.
 * 뒤 첫 자리: 1·2·5·6은 1900년대, 3·4·7·8은 2000년대, 9·0은 1800년대. 홀수 남, 짝수 여.
 */
export function birthGenderFromRrn(raw: string): { birth: string; gender: "남" | "여" } | null {
  const m = /^\s*(\d{2})(\d{2})(\d{2})\s*-?\s*(\d)/.exec(raw);
  if (!m) return null;
  const [, yy, mm, dd, s] = m as unknown as [string, string, string, string, string];
  const d = Number(s);
  const century = [1, 2, 5, 6].includes(d) ? 1900 : [3, 4, 7, 8].includes(d) ? 2000 : 1800;
  const y = century + Number(yy);
  const dt = new Date(Date.UTC(y, Number(mm) - 1, Number(dd)));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== Number(mm) - 1 || dt.getUTCDate() !== Number(dd)) return null;
  return { birth: `${y}-${mm}-${dd}`, gender: d % 2 === 1 ? "남" : "여" };
}

/** 주민번호 전체(앞 6자리 + 뒤 7자리) 모양, 뒤를 *로 가린 모양, 엑셀이 숫자로 바꿔 앞의 0을 잃은 12자리. 어느 칸에 있든 서버로 보내지 않는다. */
const RRN_ANYWHERE = /(?<!\d)(?:\d{6}[ \t]*-?[ \t]*\d{7}(?!\d)|\d{6}[ \t]*-[ \t]*\d[*xX]{6}(?![\d*xX])|(?!05)\d{12}(?!\d))/g;
/** 칸 전체가 주민번호(뒤는 일부만 있거나 *로 가려도 됨)인지. 엑셀이 숫자로 바꿔 앞의 0을 잃은 12자리도 본다. */
const RRN_CELL = /^\s*(?:\d{6}\s*-\s*\d(?:\d{0,6}|[*xX]{1,6})|\d{12,13})\s*$/;

function withoutRrn(s: string): string {
  return s.replace(RRN_ANYWHERE, "").trim();
}

/** 2000년대생의 주민번호가 숫자 칸에 들어가 앞의 0을 잃었으면(12자리) 되살린다. */
function rrnCell(v: string): string {
  const t = v.trim();
  return /^\d{12}$/.test(t) ? `0${t}` : t;
}

/** 엑셀이 숫자로 바꿔 앞의 0을 잃은 전화번호(1000000001)를 되살린다. */
function phoneCell(v: string): string {
  return /^[1-9]\d{8,9}$/.test(v) ? `0${v}` : v;
}

export interface ParsedFile {
  rows: ImportRow[];
  columns: ColumnMap;
  /** 주민번호로 채운 줄 수(안내용). */
  fromRrn: number;
}

export function rowsFromSheet(sheet: SheetRow[]): ParsedFile {
  const columns = findColumns(sheet);
  if (!columns) throw new XlsxError("이름 칸(성명·이름)을 찾지 못했어요. 빈 양식을 받아 칸 이름을 맞춰 주세요.");
  const { fields } = columns;
  // 주민번호는 어느 칸에 있든 지우고 보낸다(이름표가 '생년월일'이어도 주민번호를 적는 명단이 많다).
  const raw = (r: SheetRow, i: number | undefined) => (i === undefined ? "" : (r.cells[i] ?? ""));
  const at = (r: SheetRow, i: number | undefined) => withoutRrn(raw(r, i));
  let fromRrn = 0;
  const rows: ImportRow[] = [];
  for (const r of sheet) {
    if (r.row <= columns.headerRow) continue;
    let birth = raw(r, fields.birth);
    let gender = at(r, fields.gender);
    let rrn = rrnCell(raw(r, fields.rrn));
    if (RRN_CELL.test(birth)) {
      // 생년월일 칸에 주민번호가 있으면 그것으로 생년월일·성별을 채운다.
      if (!rrn) rrn = rrnCell(birth);
      birth = "";
    } else birth = withoutRrn(birth);
    if ((!birth || !gender) && rrn) {
      const d = birthGenderFromRrn(rrn);
      if (d) {
        if (!birth) birth = d.birth;
        if (!gender) gender = d.gender;
        fromRrn++;
      }
    }
    const row: ImportRow = {
      row: r.row,
      name: at(r, fields.name),
      birth,
      gender,
      status: at(r, fields.status),
      region1: at(r, fields.region1),
      address: at(r, fields.address),
      mobile: columns.mobile
        .map((i) => phoneCell(at(r, i)))
        .filter(Boolean)
        .join(" "),
      tel: columns.tel
        .map((i) => phoneCell(at(r, i)))
        .filter(Boolean)
        .join(" "),
      phone1: phoneCell(at(r, fields.phone1)),
      phone2: phoneCell(at(r, fields.phone2)),
      userType: at(r, fields.userType),
      category: at(r, fields.category),
      note: at(r, fields.note),
      broken: [],
    };
    // 엑셀 오류 값(#N/A 등)이 든 칸. 빈 칸으로 읽히니 그 줄을 오류로 보낸다(조용히 빠지면 중단 대상이 될 수 있다).
    const errCols = new Set(r.errors ?? []);
    for (const [f, i] of Object.entries(fields) as [keyof typeof FIELD_LABEL, number][]) {
      if (errCols.has(i)) row.broken.push(FIELD_LABEL[f]);
    }
    if ([...columns.mobile, ...columns.tel].some((i) => errCols.has(i)) && !row.broken.includes("전화번호")) row.broken.push("전화번호");
    // 고객 칸이 모두 비어 있는 줄(빈 줄, 번호 칸에만 '합계'가 있는 줄)만 건너뛴다.
    const mapped = [...Object.values(fields), ...columns.mobile, ...columns.tel];
    if (row.broken.length === 0 && mapped.every((i) => raw(r, i).trim() === "")) continue;
    rows.push(row);
  }
  return { rows, columns, fromRrn };
}

export async function parseCustomerFile(file: File): Promise<ParsedFile> {
  const buf = new Uint8Array(await file.arrayBuffer());
  return rowsFromSheet(readFirstSheet(buf));
}

// 내보내기와 같은 칸 이름(대표·보조 전화). 내보낸 파일을 고쳐 다시 올려도 순서가 바뀌지 않는다.
// 적는 방법은 서버의 검사(customer-import.ts)와 맞춘다.
const TEMPLATE: TemplateColumn[] = [
  { name: "이름", must: true, width: 14, how: "40자까지 적어요.", example: "홍길동" },
  { name: "생년월일", must: true, width: 14, how: "19500312나 1950-03-12처럼 적어요. 이름과 생년월일이 같으면 있던 고객을 고쳐요.", example: "1950-03-12" },
  {
    name: "성별",
    width: 9,
    how: "남, 여 가운데 골라요.",
    example: "남",
    list: { values: ["남", "여"], other: "남이나 여로 골라 주세요. 남자, 여자처럼 적어도 읽어요." },
  },
  {
    name: "상태",
    width: 9,
    how: "목록에서 골라요. 비우면 새 고객은 지원, 있던 고객은 그대로예요. 올릴 때 「모두 지원으로」를 고르면 여기 적은 것과 상관없이 지원이 돼요.",
    example: "지원",
    list: { values: ["지원", "중단", "제외", "사망"] },
  },
  { name: "행정구역", width: 14, how: "동 이름을 40자까지 적어요.", example: "가나동" },
  { name: "주소", width: 36, how: "도로명으로 200자까지 적어요.", example: "가상로 12, 101호" },
  { name: "전화번호", width: 17, how: "번호 하나를 맨 앞 0까지 적어요. 이 칸은 글자로 되어 있어 0이 빠지지 않아요.", example: "010-0000-0000" },
  { name: "보조 전화번호", width: 17, how: "번호가 하나 더 있을 때만 적어요.", example: "02-000-0000" },
  { name: "이용자구분", width: 14, how: "지원 자격을 40자까지 적어요.", example: "기초생활" },
  { name: "이용자분류", width: 14, how: "세대 유형을 40자까지 적어요.", example: "독거" },
  { name: "비고", width: 28, how: "남길 말을 500자까지 적어요. 주민번호는 적지 마세요.", example: "오전 방문" },
];

/** 빈 양식. 예시 줄을 두면 지우지 않고 올리는 일이 생겨, 예시는 읽지 않는 작성 방법 시트에 둔다. */
export function templateFile(): Uint8Array {
  return writeTemplate({
    sheetName: "고객",
    columns: TEMPLATE,
    intro: "고객 시트에 한 줄에 한 분씩 적어 주세요. 이 시트는 읽지 않으니 지우지 않아도 돼요.",
    note: "있던 고객은 비워 둔 칸의 내용이 지워지지 않고 그대로 남아요.",
  });
}
