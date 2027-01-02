import type { VisitBackupRow } from "../../api/admin";
import { handlerOf, type ProvisionRow } from "../../api/stats";
import { todayKst } from "../../lib/format";
import { kstDateTime } from "../stats/exports";
import { addDays, dotted, type FiscalRange } from "../stats/periods";

/** 데이터 관리의 엑셀 백업. 칸·시트·파일 이름은 예전 앱과 같다(끝일은 예전과 달리 그날까지 포함). */

export function provisionBackupSheet(rows: ProvisionRow[], from: string, to: string) {
  // 비고는 예전 앱에 없던 칸이라 맨 끝에 붙인다(#33).
  const header = ["No.", "제공일시", "이용자명", "생년월일", "품목 및 상세", "총액", "생명사랑", "처리자", "비고"];
  const body = rows.map((p, i) => [
    i + 1,
    kstDateTime(p.providedAt),
    p.customerName || "-",
    p.customerBirth ? dotted(p.customerBirth) : "-",
    p.items.map((it) => `${it.name}(${it.quantity})`).join(", "),
    Math.round(p.total * 10) / 10,
    p.lifelove ? "O" : "-",
    handlerOf(p) || "-",
    p.note || "-",
  ]);
  return { sheetName: "제공내역", header, rows: body, widths: [6, 22, 15, 15, 45, 12, 10, 20, 40], filename: `물품제공내역_${from}_${to}.xlsx` };
}

export function visitBackupSheet(rows: VisitBackupRow[], from: string, to: string) {
  const header = ["No.", "방문일자", "이용자ID", "이용자명"];
  const body = rows.map((v, i) => [i + 1, v.day, v.customerRef ?? "", v.name ?? "-"]);
  return { sheetName: "방문기록", header, rows: body, widths: [8, 18, 25, 20], filename: `방문기록_${from}_${to}.xlsx` };
}

/** 처음 골라 두는 기간: 예전 앱처럼 작년 3월에 시작한 회계연도. 1월과 2월에는 그것이 아직 끝나지 않은 올해 회계연도다. */
export function firstBackupPreset(today = todayKst()): FiscalRange {
  return Number(today.slice(5, 7)) >= 3 ? "lastFiscal" : "thisFiscal";
}

/** 바로 고르기의 1년: 오늘을 넣어 꼭 1년. ‘최근 7일’이 오늘을 넣어 이레인 것과 같다(예전 앱은 하루가 더 들어갔다). */
export function lastYearRange(today = todayKst()): { from: string; to: string } {
  const y = Number(today.slice(0, 4)) - 1;
  const md = today.slice(5);
  // 2월 29일은 1년 전에 없으므로 2월 28일.
  const from = md === "02-29" ? `${y}-02-28` : `${y}-${md}`;
  return { from: addDays(from, 1), to: today };
}
