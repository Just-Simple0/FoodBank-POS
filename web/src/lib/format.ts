const dateTime = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** 서버의 ISO 시각을 이 PC 시간대로 "2026. 12. 16. 14:05"처럼. 없으면 "-". */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return dateTime.format(d);
}

const count = new Intl.NumberFormat("ko-KR");
export function formatCount(n: number): string {
  return count.format(n);
}
