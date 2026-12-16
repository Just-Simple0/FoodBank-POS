/**
 * 한국 시간(KST, UTC+9, 서머타임 없음) 기준 날짜 키.
 * DB에는 UTC 시각으로 두고, 날짜·월·분기·회계연도 판단만 여기서 한다.
 */
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export interface KstDate {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
}

export function kstDate(at: Date): KstDate {
  const t = new Date(at.getTime() + KST_OFFSET_MS);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 'YYYY-MM-DD' (DB date 값으로 그대로 쓴다) */
export function dayKey(d: KstDate): string {
  return `${d.year}-${pad(d.month)}-${pad(d.day)}`;
}

/** 그 달 1일과 다음 달 1일('YYYY-MM-DD'). 월 1회 제한 검사에 쓴다. */
export function monthRange(d: KstDate): { start: string; end: string } {
  const next = d.month === 12 ? { year: d.year + 1, month: 1 } : { year: d.year, month: d.month + 1 };
  return { start: `${d.year}-${pad(d.month)}-01`, end: `${next.year}-${pad(next.month)}-01` };
}

/** 생명사랑 분기 'YYYY-Qn' (달력 분기) */
export function quarterKey(d: KstDate): string {
  return `${d.year}-Q${Math.floor((d.month - 1) / 3) + 1}`;
}

/** 회계연도(3월 시작) 'YY-YY'. 2026년 3월~2027년 2월 → '26-27' */
export function periodKey(d: KstDate): string {
  const startYear = d.month >= 3 ? d.year : d.year - 1;
  return `${pad(startYear % 100)}-${pad((startYear + 1) % 100)}`;
}
