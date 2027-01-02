import { todayKst } from "../../lib/format";

/** 'YYYY-MM-DD'에 n일을 더한다(달력 계산만). */
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

const pad = (n: number) => String(n).padStart(2, "0");

function monthStart(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

export function monthEnd(day: string): string {
  const y = Number(day.slice(0, 4));
  const m = Number(day.slice(5, 7));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${day.slice(0, 7)}-${pad(last)}`;
}

/** 'YYYY-MM'에 n달을 더한다. */
export function addMonths(month: string, n: number): string {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7)) - 1 + n;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

type QuickRange = "today" | "yesterday" | "week" | "month" | "lastMonth";
export const QUICK_RANGES: { id: QuickRange; label: string }[] = [
  { id: "today", label: "오늘" },
  { id: "yesterday", label: "어제" },
  { id: "week", label: "최근 7일" },
  { id: "month", label: "이번 달" },
  { id: "lastMonth", label: "지난 달" },
];

/** 예전 앱의 기간 바로 고르기. */
export function quickRange(id: QuickRange, today = todayKst()): { from: string; to: string } {
  switch (id) {
    case "today":
      return { from: today, to: today };
    case "yesterday": {
      const y = addDays(today, -1);
      return { from: y, to: y };
    }
    case "week":
      return { from: addDays(today, -6), to: today };
    case "month":
      return { from: monthStart(today), to: today };
    case "lastMonth": {
      const prev = addDays(monthStart(today), -1);
      return { from: monthStart(prev), to: prev };
    }
  }
}

export type FiscalRange = "thisFiscal" | "lastFiscal";
/** 3월에 시작하는 회계연도. 방문 일자와 기간 엑셀 백업이 같은 이름과 같은 계산(visitRange)을 쓴다. */
export const FISCAL_RANGES: { id: FiscalRange; label: string }[] = [
  { id: "thisFiscal", label: "올해 회계연도" },
  { id: "lastFiscal", label: "지난 회계연도" },
];

type VisitRange = FiscalRange | "month" | "lastMonth";
/** 방문 일자의 바로 고르기. */
export const VISIT_RANGES: { id: VisitRange; label: string }[] = [
  ...FISCAL_RANGES,
  { id: "month", label: "이번 달" },
  { id: "lastMonth", label: "지난 달" },
];

export function visitRange(id: VisitRange, today = todayKst()): { from: string; to: string } {
  if (id === "month" || id === "lastMonth") return quickRange(id, today);
  const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) >= 3 ? 0 : 1);
  if (id === "thisFiscal") return { from: `${y}-03-01`, to: today };
  return { from: `${y - 1}-03-01`, to: addDays(`${y}-03-01`, -1) };
}

export function currentQuarter(today = todayKst()): { year: number; q: number } {
  return { year: Number(today.slice(0, 4)), q: Math.floor((Number(today.slice(5, 7)) - 1) / 3) + 1 };
}

const weekday = ["일", "월", "화", "수", "목", "금", "토"];
/** 'YYYY-MM-DD' → "12월 16일 (수)". */
export function dayWithWeekday(day: string): string {
  const w = new Date(`${day}T00:00:00Z`).getUTCDay();
  return `${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일 (${weekday[w]})`;
}

/** 'YYYY-MM-DD' → "12. 16.". 올해가 아니면 연도까지 "2025. 12. 16.". */
export function shortDay(day: string, today = todayKst()): string {
  const md = `${Number(day.slice(5, 7))}. ${Number(day.slice(8, 10))}.`;
  return day.slice(0, 4) === today.slice(0, 4) ? md : `${day.slice(0, 4)}. ${md}`;
}

/** 'YYYY-MM-DD' → "12. 16.(수)". 올해가 아니면 연도까지. */
export function shortDayWeek(day: string, today = todayKst()): string {
  return `${shortDay(day, today)}(${weekday[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;
}

/** 표 아래 건수 앞에 적는 기간: "오늘", "어제", "12월", "12. 12.–12. 18.", 해가 다르면 연도까지. */
export function rangeText(r: { from: string; to: string }, today = todayKst()): string {
  if (r.from === r.to) return r.to === today ? "오늘" : r.to === addDays(today, -1) ? "어제" : shortDay(r.to, today);
  if (r.from === monthStart(r.to) && (r.to === today || r.to === monthEnd(r.to))) {
    const m = `${Number(r.to.slice(5, 7))}월`;
    return r.to.slice(0, 4) === today.slice(0, 4) ? m : `${r.to.slice(0, 4)}년 ${m}`;
  }
  return fullRangeText(r, r.from.slice(0, 4) === today.slice(0, 4) && r.to.slice(0, 4) === today.slice(0, 4));
}

/** "2026. 3. 1.–12. 18."처럼 앞 날짜에 연도를 적고, 해를 넘기면 뒤 날짜에도. noYear면 연도 없이. */
export function fullRangeText(r: { from: string; to: string }, noYear = false): string {
  const md = (d: string) => `${Number(d.slice(5, 7))}. ${Number(d.slice(8, 10))}.`;
  const a = noYear ? md(r.from) : `${r.from.slice(0, 4)}. ${md(r.from)}`;
  if (r.from === r.to) return a;
  return `${a}–${r.from.slice(0, 4) === r.to.slice(0, 4) ? "" : `${r.to.slice(0, 4)}. `}${md(r.to)}`;
}

/** 'YYYY-MM-DD' → '2026.12.16' (엑셀·파일 이름용, 예전 앱과 같은 모양). */
export function dotted(day: string | null | undefined): string {
  return day ? day.replaceAll("-", ".") : "";
}

/** 그 시각(한국 시간)의 분기 'YYYY-Qn'. 시각이 없으면 빈 글자. */
export function quarterOf(iso: string): string {
  if (!iso) return "";
  const { year, q } = currentQuarter(todayKst(new Date(iso)));
  return `${year}-Q${q}`;
}

/** 서버의 분기 키(2026-Q4)를 읽는 말로. */
export function quarterText(q: string): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  return m ? `${m[1]}년 ${m[2]}분기` : q;
}
