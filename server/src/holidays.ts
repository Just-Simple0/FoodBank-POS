/**
 * 영업일 계산(통계 화면 상단 숫자의 기준일). 예전 앱과 같이 주말·근로자의 날(5월 1일)·공휴일을 뺀다.
 * 공휴일은 공개 API(date.nager.at)에서 해마다 받아 30일 동안 기억한다. 받지 못하면 전에 받은 것을,
 * 그것도 없으면 근로자의 날만 뺀다(예전 앱과 같음). 받지 못한 것도 1시간 기억한다. 화면은 이 서버에만 접속하므로(CSP) 서버가 대신 받는다.
 * 보내는 것은 연도뿐이다.
 */

/** 그해 공휴일('YYYY-MM-DD') 목록. 받지 못하면 null. 빈 목록도 받지 못한 것으로 본다(한 해에 공휴일이 없을 수는 없다). */
export type HolidaySource = (year: number) => Promise<string[] | null>;

const DAY_MS = 24 * 60 * 60 * 1000;
const TTL_MS = 30 * DAY_MS;

export function nagerHolidays(fetchImpl: typeof fetch = fetch, timeoutMs = 5000): HolidaySource {
  return async (year) => {
    try {
      const res = await fetchImpl(`https://date.nager.at/api/v3/PublicHolidays/${year}/KR`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: "application/json" },
      });
      if (!res.ok) return null;
      const arr: unknown = await res.json();
      if (!Array.isArray(arr)) return null;
      const days = arr.map((x) => String((x as { date?: unknown })?.date ?? "")).filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && s.startsWith(`${year}-`));
      return days.length ? days : null;
    } catch {
      return null;
    }
  };
}

export type HolidayOrigin = "api" | "cache" | "fallback";

/** 받지 못했을 때 다시 해 보기까지 기다리는 시간(그동안은 전 목록이나 기본값을 바로 쓴다). */
const RETRY_MS = 60 * 60 * 1000;

interface Entry {
  days: Set<string>;
  /** 이때까지는 다시 받지 않는다. */
  until: number;
  /** 한 번도 받지 못해 근로자의 날만 있는 목록. */
  fallback: boolean;
}

export class HolidayCalendar {
  private readonly cache = new Map<number, Entry>();
  private readonly pending = new Map<number, Promise<{ days: Set<string>; origin: HolidayOrigin }>>();

  constructor(
    private readonly source: HolidaySource,
    private readonly now: () => Date,
  ) {}

  /**
   * 그해 쉬는 날(공휴일 + 근로자의 날). origin은 어디서 얻었는지.
   * 기한이 지난 목록이 있으면 그것을 바로 돌려주고 뒤에서 새로 받는다(요청이 바깥 서버를 기다리지 않게).
   * 받지 못하면 실패도 1시간 기억해, 그동안은 요청마다 다시 받으러 가지 않는다.
   */
  async year(year: number): Promise<{ days: Set<string>; origin: HolidayOrigin }> {
    const hit = this.cache.get(year);
    const origin = (e: Entry): HolidayOrigin => (e.fallback ? "fallback" : "cache");
    if (hit && this.now().getTime() < hit.until) return { days: hit.days, origin: origin(hit) };
    const p = this.refresh(year, hit);
    // 받아 둔 목록이 있으면 기다리지 않는다. 기본값뿐이면 한 시간에 한 번은 새로 받아 본다.
    if (hit && !hit.fallback) {
      p.catch(() => {});
      return { days: hit.days, origin: origin(hit) };
    }
    return p;
  }

  private refresh(year: number, stale: Entry | undefined) {
    // 같은 해를 여러 요청이 한꺼번에 물어도 한 번만 받는다.
    let p = this.pending.get(year);
    if (!p) {
      p = this.fetchYear(year, stale).finally(() => this.pending.delete(year));
      this.pending.set(year, p);
    }
    return p;
  }

  private async fetchYear(year: number, stale: Entry | undefined) {
    const list = await this.source(year).catch(() => null);
    const at = this.now().getTime();
    if (list && list.length) {
      const days = new Set([...list, `${year}-05-01`]);
      this.cache.set(year, { days, until: at + TTL_MS, fallback: false });
      return { days, origin: "api" as const };
    }
    if (stale && !stale.fallback) {
      this.cache.set(year, { ...stale, until: at + RETRY_MS });
      return { days: stale.days, origin: "cache" as const };
    }
    const days = new Set([`${year}-05-01`]);
    this.cache.set(year, { days, until: at + RETRY_MS, fallback: true });
    return { days, origin: "fallback" as const };
  }
}

/** 'YYYY-MM-DD'에 n일을 더한다(달력 계산만, 시간대 없음). */
export function addDays(day: string, n: number): string {
  const t = Date.parse(`${day}T00:00:00Z`) + n * DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

function weekend(day: string): boolean {
  const w = new Date(`${day}T00:00:00Z`).getUTCDay();
  return w === 0 || w === 6;
}

/** 한 번 계산하는 동안 해마다 한 번만 묻는 영업일 판정. 공휴일을 받지 못한 해를 만나면 fallback()이 true. */
function businessChecker(cal: HolidayCalendar) {
  let fallback = false;
  const years = new Map<number, Promise<{ days: Set<string>; origin: HolidayOrigin }>>();
  const yearOf = (y: number) => {
    let p = years.get(y);
    if (!p) years.set(y, (p = cal.year(y)));
    return p;
  };
  const isBusiness = async (day: string) => {
    if (weekend(day)) return false;
    const y = await yearOf(Number(day.slice(0, 4)));
    if (y.origin === "fallback") fallback = true;
    return !y.days.has(day);
  };
  return { isBusiness, fallback: () => fallback };
}

/**
 * 기준일(오늘이 영업일이면 오늘, 아니면 바로 앞 영업일)과 그 앞 영업일.
 * 공휴일을 받지 못한 해가 있으면 fallback을 true로 알린다.
 */
export async function businessDays(cal: HolidayCalendar, today: string): Promise<{ refDay: string; prevDay: string; fallback: boolean }> {
  const { isBusiness, fallback } = businessChecker(cal);
  let refDay = today;
  for (let i = 0; i < 370 && !(await isBusiness(refDay)); i++) refDay = addDays(refDay, -1);
  let prevDay = addDays(refDay, -1);
  for (let i = 0; i < 370 && !(await isBusiness(prevDay)); i++) prevDay = addDays(prevDay, -1);
  return { refDay, prevDay, fallback: fallback() };
}

/**
 * 오늘부터 거슬러 올라간 최근 영업일 count개(오래된 날부터). 대시보드 방문 추이용.
 * 예전 앱과 같이 60일 안에서만 찾는다(긴 연휴에도 끝나게). 그래서 count개보다 적을 수 있다.
 */
export async function recentBusinessDays(cal: HolidayCalendar, today: string, count: number): Promise<{ days: string[]; fallback: boolean }> {
  const { isBusiness, fallback } = businessChecker(cal);
  const days: string[] = [];
  let d = today;
  for (let i = 0; days.length < count && i < 60; i++, d = addDays(d, -1)) {
    if (await isBusiness(d)) days.push(d);
  }
  return { days: days.reverse(), fallback: fallback() };
}
