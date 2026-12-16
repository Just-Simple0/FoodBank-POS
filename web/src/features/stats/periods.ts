import { todayKst } from "../../lib/format";

/** 'YYYY-MM-DD'에 n일을 더한다(달력 계산만). */
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

const pad = (n: number) => String(n).padStart(2, "0");

export function monthStart(day: string): string {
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

export type QuickRange = "today" | "yesterday" | "week" | "month" | "lastMonth";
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

/** 회계연도(3월 시작) 'YY-YY'. 지금 것부터 n개(예전 앱은 6개). */
export function fiscalYears(n = 6, today = todayKst()): string[] {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const start = m >= 3 ? y : y - 1;
  return Array.from({ length: n }, (_, i) => `${pad((start - i) % 100)}-${pad((start - i + 1) % 100)}`);
}

/** 'YY-YY' → "2026년 3월 ~ 2027년 2월". */
export function fiscalLabel(fy: string): string {
  const a = 2000 + Number(fy.slice(0, 2));
  return `${a}년 3월 ~ ${a + 1}년 2월`;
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

/** 'YYYY-MM-DD' → '2026.12.16' (엑셀·파일 이름용, 예전 앱과 같은 모양). */
export function dotted(day: string | null | undefined): string {
  return day ? day.replaceAll("-", ".") : "";
}
