/**
 * 책상마다 따로 갖는 주소 기록. 브라우저의 뒤로 가기 목록은 탭에 하나뿐인데, 여러 직원의 화면이 한 탭을 번갈아 쓴다.
 * 그래서 브라우저의 칸(slot)은 자리로만 쓰고, 그 자리에 무엇을 적을지는 지금 쓰는 책상이 정한다.
 * - 찾던 글자와 화면이 넘긴 값은 이 탭의 메모리에만 두고 주소창에는 적지 않는다. 새로 고치면 화면은 그대로 열리고 찾던 글자만 비워진다.
 * - 잠그면 주소를 첫 화면으로 바꾼다. 돌아오면 보던 주소를 되돌린다.
 * - 뒤로 가기로 다른 직원의 칸에 닿으면 그 주소를 열지 않고 내 기록으로 바꿔 적는다.
 * - 새로 고침 뒤에는 기억이 없으니, 내가 적은 칸(owner)이면 브라우저에 적힌 주소를 그대로 쓴다. 다른 직원이 적은 칸이면 첫 화면에서 연다.
 * React Router에는 진짜 window 대신 필요한 것만 든 window를 준다.
 */
interface Entry {
  url: string;
  state: unknown;
}
interface SlotState {
  slot?: number;
  owner?: string | null;
}

const home = () => import.meta.env.BASE_URL;
const slotState = () => (window.history.state ?? null) as (SlotState & Record<string, unknown>) | null;
const slotNow = () => slotState()?.slot ?? 0;
const here = () => window.location.pathname + window.location.search + window.location.hash;
/** 이 탭의 방문 목록에서 지금 몇 번째인지. 자리를 적지 않은 칸에 닿았을 때 앞뒤를 가리는 데 쓴다. 모르는 브라우저면 null. */
const place = (): number | null => {
  const nav = (window as { navigation?: { currentEntry: { index: number } | null } }).navigation;
  const index = nav?.currentEntry?.index ?? -1;
  return index < 0 ? null : index;
};
const parse = (url: string) => new URL(url, window.location.origin);

/** 주소창에 적어도 되는 모양: 사람이 친 글자를 뺀다. */
const TYPED = ["q"];
function plain(url: string): string {
  const u = parse(url);
  // 없는 것까지 지우면 나머지 글자의 적는 법이 바뀐다.
  for (const name of TYPED) if (u.searchParams.has(name)) u.searchParams.delete(name);
  return u.pathname + u.search + u.hash;
}

/** 아무도 들어와 있지 않은 동안: 뒤로 가기를 눌러도 앞사람이 보던 주소가 주소창에 뜨지 않게. */
const clearSlot = () => window.history.replaceState({ slot: slotNow(), owner: null }, "", home());

/** 직원의 화면을 모두 버린 뒤(중지되거나 등록이 풀린 PC): 앞사람이 보던 주소를 지우고 그대로 둔다. 돌려준 함수를 부를 때까지. */
export function hideAddress(): () => void {
  clearSlot();
  window.addEventListener("popstate", clearSlot);
  return () => window.removeEventListener("popstate", clearSlot);
}

export class DeskHistory {
  private readonly entries = new Map<number, Entry>();
  private at = 0;
  /** 라우터가 있다고 아는 칸. 보던 화면을 그대로 둔 채 자리만 옮긴 동안에는 at과 다르다. */
  private told = 0;
  private slot = 0;
  /** 마지막으로 본 place(). */
  private spot: number | null = null;
  private open = false;
  private readonly heard = new Set<(e: PopStateEvent) => void>();
  readonly window: Window;

  /** start: 처음 열 주소. null이면 지금 주소창의 주소. */
  constructor(
    private readonly owner: string,
    start: string | null,
  ) {
    const was = slotState();
    // 다른 탭에서 직원이 바뀐 뒤 새로 고쳤거나 브라우저가 이 탭을 되살린 것이면, 앞 직원이 보던 주소다.
    const others = was?.owner != null && was.owner !== owner;
    this.entries.set(0, { url: start ?? (others ? home() : here()), state: null });
    // 화살표 함수로 두어 아래 get state()와 get()이 이 객체의 것을 읽게 한다.
    const now = () => this.entries.get(this.at)!.state;
    // 라우터가 보는 주소는 주소창이 아니라 내 기록의 것이다(찾던 글자까지 든 온전한 주소). 옮겨 가는 일은 진짜 것이 한다.
    const url = () => parse(this.entries.get(this.at)!.url);
    const location = new Proxy({} as Location, {
      get: (_, key) => {
        if (key === "pathname" || key === "search" || key === "hash" || key === "href") return url()[key];
        const v: unknown = Reflect.get(window.location, key, window.location);
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(window.location) : v;
      },
    });
    const history = {
      get state() {
        return now();
      },
      get length() {
        return window.history.length;
      },
      pushState: (state: unknown, _: string, url: string) => this.push(state, String(url)),
      replaceState: (state: unknown, _: string, url?: string) => this.replace(state, url === undefined ? this.entries.get(this.at)!.url : String(url)),
      go: (n: number) => window.history.go(n),
    };
    this.window = {
      document: window.document,
      location,
      sessionStorage: window.sessionStorage,
      history,
      addEventListener: (type: string, fn: (e: PopStateEvent) => void) => (type === "popstate" ? void this.heard.add(fn) : window.addEventListener(type, fn as EventListener)),
      removeEventListener: (type: string, fn: (e: PopStateEvent) => void) => (type === "popstate" ? void this.heard.delete(fn) : window.removeEventListener(type, fn as EventListener)),
    } as unknown as Window;
  }

  /** 이 책상을 쓰기 시작한다(처음이거나 돌아옴). 지금 칸에 내 주소를 적는다. */
  enter() {
    window.removeEventListener("popstate", clearSlot);
    this.slot = slotNow();
    this.open = true;
    this.write();
    window.addEventListener("popstate", this.onPop);
  }

  /** 잠근다. 주소를 첫 화면으로 바꾸고, 누가 들어올 때까지 그렇게 둔다. */
  leave() {
    this.stop();
    clearSlot();
    window.addEventListener("popstate", clearSlot);
  }

  /** 주소는 그대로 두고 듣기만 멈춘다. */
  stop() {
    this.open = false;
    window.removeEventListener("popstate", this.onPop);
  }

  /** 브라우저의 칸에 적어 두는 것. 어느 자리이고 누가 적었는지뿐이다. */
  private mark() {
    return { slot: this.slot, owner: this.owner };
  }

  /** 지금 칸에서 by만큼 떨어진 칸의 라우터 값. 라우터는 이것으로 어느 쪽으로 얼마나 갔는지 안다. */
  private stateAt(by: number) {
    const idx = (this.entries.get(this.at)!.state as { idx?: number } | null)?.idx ?? 0;
    return { usr: null, key: `slot${this.at + by}`, idx: idx + by };
  }

  private write() {
    window.history.replaceState(this.mark(), "", plain(this.entries.get(this.at)!.url));
    this.spot = place();
  }

  /**
   * 자리가 적히지 않은 칸까지의 거리. 이 화면을 열기 전의 것(등록 화면 등)이거나, 주소창에 #을 쳐서 브라우저가 스스로 만든 새 칸이다.
   * 브라우저가 몇 번째인지 알려 주면 그대로 믿고, 모르면 내가 아는 칸보다 앞의 것으로 본다(본문으로 건너뛰기는 칸을 만들지 않는다).
   */
  private unmarked() {
    const spot = place();
    if (spot !== null && this.spot !== null) return spot - this.spot;
    return Math.min(...this.entries.keys()) - 1 - this.at;
  }

  private push(state: unknown, url: string) {
    this.at += 1;
    for (const n of [...this.entries.keys()]) if (n >= this.at) this.entries.delete(n);
    this.entries.set(this.at, { url, state });
    this.told = this.at;
    if (!this.open) return;
    this.slot += 1;
    window.history.pushState(this.mark(), "", plain(url));
    this.spot = place();
  }

  private replace(state: unknown, url: string) {
    this.entries.set(this.at, { url, state });
    this.told = this.at;
    if (this.open) this.write();
  }

  private readonly onPop = (e: PopStateEvent) => {
    const real = slotState();
    const now = this.entries.get(this.at)!;
    const by = real?.slot === undefined ? this.unmarked() : real.slot - this.slot;
    if (real?.slot === undefined && by > 0) {
      // 브라우저가 스스로 만든 새 칸. 찾던 글자는 내 기록의 것을 잇는다.
      const next = parse(now.url);
      next.hash = window.location.hash;
      const state = this.stateAt(1);
      this.at += 1;
      for (const n of [...this.entries.keys()]) if (n >= this.at) this.entries.delete(n);
      this.entries.set(this.at, { url: next.pathname + next.search + next.hash, state });
      this.slot += 1;
      this.write();
    } else {
      const want = this.at + by;
      this.slot += by;
      const known = this.entries.has(want);
      const mine = real?.slot !== undefined && real.owner === this.owner;
      // 내 기록이 더 없다. 새로 고치기 전에 내가 지나온 칸이면 적힌 주소를 열고, 아니면 보던 화면 그대로 둔다.
      if (!known) this.entries.set(want, { url: mine ? here() : now.url, state: this.stateAt(by) });
      this.at = want;
      this.write();
      if (!known && !mine) return;
      // 자리만 옮겼다가 돌아온 것이면 라우터에게는 달라진 것이 없다.
      if (want === this.told) return;
    }
    this.told = this.at;
    for (const fn of this.heard) fn(e);
  };
}

/** 시험용: 잠근 채 끝난 시험이 다음 시험의 주소를 건드리지 않게. */
export function resetDeskHistoryForTest() {
  window.removeEventListener("popstate", clearSlot);
}
