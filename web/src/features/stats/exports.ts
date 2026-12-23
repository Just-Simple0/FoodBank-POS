import { handlerOf, type LifeRow, type ProvisionRow, type VisitRow } from "../../api/stats";
import { todayKst } from "../../lib/format";
import type { SheetCell } from "../../lib/xlsx";
import { dotted } from "./periods";

/** 엑셀 내보내기. 칸·파일 이름은 예전 앱과 같다. 화면의 지금 조건·정렬을 그대로 쓴다. */

const kst = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** ISO 시각 → '2026.12.16 10:05'(한국 시간). */
export function kstDateTime(iso: string): string {
  const p = Object.fromEntries(kst.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}.${p.month}.${p.day} ${p.hour}:${p.minute}`;
}

const tenth = (n: number) => Math.round(n * 10) / 10;

export function provisionSheet(rows: ProvisionRow[]) {
  const header = ["제공일시", "고객명", "생년월일", "품목명", "수량", "단가", "총가격", "처리자", "비고"];
  const body: SheetCell[][] = [];
  const bold = new Set<number>();
  for (const p of rows) {
    const head = [kstDateTime(p.providedAt), p.customerName, dotted(p.customerBirth)];
    const items = p.items.length ? p.items : [{ name: "", price: 0, quantity: 0, category: "" }];
    items.forEach((it, i) => {
      const lead = i === 0 ? head : ["", "", ""];
      body.push([...lead, it.name, it.quantity, it.price, tenth(it.price * it.quantity), i === 0 ? (handlerOf(p) ?? "") : "", i === 0 ? p.note : ""]);
    });
    bold.add(body.length);
    body.push(["", "", "", "소계", p.items.reduce((s, it) => s + it.quantity, 0), "", tenth(p.total), "", ""]);
  }
  return { sheetName: "제공내역", header, rows: body, boldRows: bold, widths: [18, 12, 12, 24, 8, 8, 10, 24, 40], filename: `물품제공내역_${dotted(todayKst())}.xlsx` };
}

export function visitSheet(rows: VisitRow[]) {
  const header = ["고객명", "생년월일", "방문일자 목록"];
  const body = rows.map((v) => [v.name ?? "-", dotted(v.birth), v.dates.map(dotted).join(", ")]);
  return { sheetName: "방문일자", header, rows: body, widths: [12, 12, 80], filename: `방문일자목록_${dotted(todayKst())}.xlsx` };
}

export function lifeSheet(rows: LifeRow[], manager: boolean) {
  const header = manager ? ["성명", "생년월일", "성별", "이용자구분", "이용자분류"] : ["성명", "생년월일", "성별"];
  const body = rows.map((r) => {
    const base = [r.name, dotted(r.birth), r.gender ?? ""];
    return manager ? [...base, r.userType ?? "", r.category ?? ""] : base;
  });
  return { sheetName: "생명사랑", header, rows: body, widths: [12, 12, 8, 16, 16], filename: `생명사랑 현황_${dotted(todayKst())}.xlsx` };
}

/** 표를 엑셀로 만들어 내려받는다(엑셀 도구는 쓸 때만 불러온다). */
export async function download(sheet: { sheetName: string; header: string[]; rows: SheetCell[][]; widths?: number[]; boldRows?: ReadonlySet<number>; filename: string }) {
  const { writeSheet, downloadBytes } = await import("../../lib/xlsx");
  const { filename, ...opts } = sheet;
  downloadBytes(writeSheet(opts), filename);
}
