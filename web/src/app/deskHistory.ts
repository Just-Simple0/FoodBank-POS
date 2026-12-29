/**
 * 책상마다 따로 갖는 주소 기록. 브라우저의 뒤로 가기 목록은 탭에 하나뿐인데, 여러 직원의 화면이 한 탭을 번갈아 쓴다.
 * 그래서 브라우저의 칸(slot)은 자리로만 쓰고, 그 자리에 무엇을 적을지는 지금 쓰는 책상이 정한다.
 * - 잠그면 주소를 첫 화면으로 바꾼다(찾던 고객 이름이 주소에 있을 수 있다). 돌아오면 보던 주소를 되돌린다.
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
  private slot = 0;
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
    if (start === null && !others) this.entries.set(0, { url: here(), state: was && "idx" in was ? was : null });
    else this.entries.set(0, { url: start ?? home(), state: null });
    // 화살표 함수로 두어 아래 get state()가 이 객체의 것을 읽게 한다.
    const now = () => this.entries.get(this.at)!.state;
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
      location: window.location,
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

  private write() {
    const { url, state } = this.entries.get(this.at)!;
    window.history.replaceState({ ...(state as object | null), slot: this.slot, owner: this.owner }, "", url);
  }

  private push(state: unknown, url: string) {
    this.at += 1;
    for (const n of [...this.entries.keys()]) if (n >= this.at) this.entries.delete(n);
    this.entries.set(this.at, { url, state });
    if (!this.open) return;
    this.slot += 1;
    window.history.pushState({ ...(state as object | null), slot: this.slot, owner: this.owner }, "", url);
  }

  private replace(state: unknown, url: string) {
    this.entries.set(this.at, { url, state });
    if (this.open) this.write();
  }

  private readonly onPop = (e: PopStateEvent) => {
    const real = slotState();
    if (real?.slot === undefined) {
      // 본문으로 건너뛰기(#main) 같은 링크로 브라우저가 스스로 만든 새 칸.
      this.at += 1;
      for (const n of [...this.entries.keys()]) if (n >= this.at) this.entries.delete(n);
      this.entries.set(this.at, { url: here(), state: real });
      this.slot += 1;
      this.write();
    } else {
      const want = this.at + real.slot - this.slot;
      this.slot = real.slot;
      if (!this.entries.has(want)) {
        if (real.owner !== this.owner) {
          // 내 기록이 더 없다: 다른 직원의 칸이면 보던 화면 그대로 둔다.
          this.write();
          return;
        }
        this.entries.set(want, { url: here(), state: real });
      }
      this.at = want;
      this.write();
    }
    for (const fn of this.heard) fn(e);
  };
}

/** 시험용: 잠근 채 끝난 시험이 다음 시험의 주소를 건드리지 않게. */
export function resetDeskHistoryForTest() {
  window.removeEventListener("popstate", clearSlot);
}
