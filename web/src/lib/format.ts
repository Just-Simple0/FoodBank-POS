const dateTime = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "Asia/Seoul",
});

/**
 * 서버의 ISO 시각을 한국 시간으로 "2026. 12. 6. 09:05"처럼(기간 거르기·엑셀·검색과 같은 날짜가 되게). 없으면 "-".
 * 화면의 시각은 모두 이 모양이다: 월·일은 formatDay처럼 0을 붙이지 않고, 시각은 24시간 두 자리.
 */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  const p = Object.fromEntries(dateTime.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}. ${Number(p.month)}. ${Number(p.day)}. ${p.hour}:${p.minute}`;
}

const count = new Intl.NumberFormat("ko-KR");
export function formatCount(n: number): string {
  return count.format(n);
}

/** 'YYYY-MM-DD'(날짜만, 시간대 없음)를 "1948. 3. 12."처럼. 시간대 변환 없이 글자 그대로 나눈다. */
export function formatDay(day: string | null | undefined): string {
  if (!day) return "-";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return "-";
  return `${m[1]}. ${Number(m[2])}. ${Number(m[3])}.`;
}

/** 'YYYY-MM-DD'를 "12월 2일"처럼. */
export function formatMonthDay(day: string): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(day);
  return m ? `${Number(m[1])}월 ${Number(m[2])}일` : day;
}

/** 숫자만 있는 전화번호를 010-0000-0001처럼. 모르는 모양은 그대로. */
export function formatPhone(p: string | null | undefined): string {
  if (!p) return "-";
  const d = p.replace(/\D/g, "");
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return d.startsWith("02") ? `02-${d.slice(2, 6)}-${d.slice(6)}` : `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 9 && d.startsWith("02")) return `02-${d.slice(2, 5)}-${d.slice(5)}`;
  return p;
}

const kstDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });
/** 한국 시간 기준 오늘 'YYYY-MM-DD'. */
export function todayKst(now = new Date()): string {
  return kstDay.format(now);
}
