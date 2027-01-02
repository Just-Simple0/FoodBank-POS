import type { Confirm, ProvisionStatus } from "../../api/provision";
import { categorySlots } from "../../lib/category";
import { todayKst } from "../../lib/format";
import type { CartLine } from "./cart";
import type { OldVisitor } from "./draft";
import type { ServerWarnings } from "./limits";

/**
 * 창구 함께 보기의 화면 쪽(설계 1장). 보이는 모습 = 서버가 마지막으로 준 모습 + 아직 서버에 가지 않은 내 변경.
 *
 * 다른 PC는 중계를 거쳐 요청 하나에 0.2~0.6초가 걸린다. 그래서 담기·수량·빼기·되돌리기는 이 안에서 바로 반영해 보이고,
 * 서버에는 뒤에서 한 묶음씩 차례로 보낸다(보내는 사이 쌓인 것은 다음 묶음). 지키는 것:
 * - 묶음은 하나씩만 보내고 순서를 바꾸지 않는다. 답을 못 받으면 같은 번호(opId)로 다시 보내므로 두 번 담기지 않는다.
 * - 보내는 중이거나 답을 못 받은 변경이 있을 때 읽어 온 모습은 그 변경이 들어 있는지 알 수 없어 쓰지 않는다. 바꾸기의 답에 새 모습이 함께 온다.
 *   그래서 늦거나 뒤바뀐 답이 화면을 되돌리거나 수량이 잠깐 두 배로 보이는 일이 없다.
 * - 창구는 하루짜리다. 대기에 넣을 때 보던 날을 함께 보내, 자정을 넘겨 늦게 간 것이 새 날의 대기가 되지 않는다. 지난 날의 것은 못 보낸 것까지 비우고 알린다.
 * - 되돌리기는 내가 한 것의 반대를 보낸다. 반대로 할 수량은 서버가 정말 바꾼 만큼이라, 그 답이 온 뒤에 보낸다.
 *
 * React나 서버 요청 방식을 모른다(시험은 진짜 서버와 느린 연결로도 한다: server/test/counter-slow.test.ts).
 * 직원마다 하나씩 QueryClient 안에 둔다(useCounter.ts). 화면이 잠기면 pause로 멈췄다가 같은 직원이 돌아오면 resume으로 잇고, 그 직원의 화면을 버리면 dispose한다. 디스크에는 남기지 않는다.
 */

export interface Person {
  id: number;
  name: string;
}
export interface ServerVisitor {
  id: number;
  customerId: number;
  version: number;
  lifelove: boolean;
  note: string;
  addedBy: Person;
  addedAt: string;
  /** 담당자가 볼 수 없게 된 고객(지원이 멈춤)이면 null. 빼기만 된다. */
  info: ProvisionStatus | null;
  lines: CartLine[];
  /** 분류마다 색을 쓸 자리(lib/category.ts). 서버가 적어 두어 어느 PC에서나 같다. */
  categories: readonly string[];
}
interface EndedView {
  visitorId: number;
  state: "recorded" | "removed";
  by: Person;
  at: string;
  provisionId: number | null;
  total: number | null;
  count: number | null;
}
export interface Presence {
  visitorId: number;
  user: Person;
  device: Person;
}
export interface CounterReply {
  day: string;
  rev: number;
  seen: string;
  /** 상품 목록의 지문. */
  products: string;
  presence: Presence[];
  /** seen이 그대로면 오지 않는다. */
  visitors?: ServerVisitor[];
  ended?: EndedView[];
}
export type Gone = { reason: "recorded" | "removed"; by: Person; at: string } | { reason: "missing" };
interface Done {
  visitorId?: number;
  existed?: true;
  key?: string;
  delta?: number;
}
type OpResult = { opId: string } & (
  | ({ status: "applied" } & Done)
  | ({ status: "duplicate" } & Done)
  | ({ status: "gone"; visitorId: number } & Gone)
  | { status: "conflict"; note?: string; version?: number }
  | { status: "refused"; code: string; message: string; visitDate?: string }
);
type WireOp = { opId: string; type: string } & Record<string, unknown>;

/** 서버에 묻는 두 가지. 실패하면 status(0이면 닿지 못함)와 code가 있는 오류를 던진다. */
export interface CounterApi {
  look(seen: string | null, on: number | null): Promise<CounterReply>;
  send(ops: WireOp[], on: number | null): Promise<CounterReply & { results: OpResult[] }>;
}

export type ProductInfo = Pick<CartLine, "name" | "category" | "price"> & { id: number };
type LineInfo = Omit<CartLine, "quantity">;

/** 내가 한 일 하나가 바꾼 줄. 답이 오면 delta를 서버가 정말 바꾼 수량으로 고친다(하지 못했으면 0). */
interface Change {
  line: LineInfo;
  /** 뺀 줄이 있던 자리(되돌릴 때 답이 오기 전까지 그 자리에 보인다). */
  index: number;
  delta: number;
  /** 화면에서 바꾸려던 수량(답이 와도 그대로). */
  readonly planned: number;
  settled: boolean;
}
type Step = Change[];
interface History {
  past: Step[];
  future: Step[];
}
const HISTORY = 50;
const NO_HISTORY: History = { past: [], future: [] };

type LocalOp =
  /** day: 넣을 때 보던 창구의 날. 창구를 아직 못 봤으면 이 PC의 오늘을 적어 두고, 처음 본 날로 바꾼 뒤에 보낸다(이 PC의 시계는 틀릴 수 있다). */
  | { type: "add_visitor"; day: string; customerId: number; lifelove: boolean; info: ProvisionStatus | null; partial: boolean }
  /** seen: 뺀다고 할 때 보던 모습(내가 못 보낸 것까지). */
  | { type: "remove_visitor"; seen: Seen }
  | { type: "set_lifelove"; value: boolean }
  | { type: "set_note"; note: string; from: string }
  | { type: "add_line"; product: ProductInfo; delta: number }
  | { type: "change_qty"; key: string; delta: number }
  | { type: "remove_line"; key: string }
  /** 되돌리기·다시 하기. of가 바꾼 만큼 반대로. */
  | { type: "reverse"; of: Change };
interface Pending {
  opId: string;
  /** 화면 번호. 서버 번호를 아직 모르면 음수다. */
  visitor: number;
  op: LocalOp;
  change: Change | null;
  /** 보냈지만 답을 받지 못했다. 서버가 반영했는지 모른다. */
  sent: boolean;
  /** 이 일이 끝나면(되든 안 되든) 부른다. */
  done?: (r: OpResult | null) => void;
}

/** 화면에 보이는 대기 고객. */
export interface CounterVisitor {
  /** 화면이 쓰는 번호. 서버 번호를 받은 뒤에도 바뀌지 않는다. */
  key: number;
  /** 서버의 대기 번호. 아직 모르면 null. */
  id: number | null;
  customerId: number;
  version: number;
  lifelove: boolean;
  note: string;
  info: ProvisionStatus | null;
  /** 찾기 목록에서 본 것만 안다(지난 제공, 생명사랑은 아직 모름). */
  partial: boolean;
  lines: CartLine[];
  /** 분류마다 색을 쓸 자리. */
  categories: readonly string[];
  /** 지금 이 고객을 연 다른 PC. */
  others: Presence[];
}

/** 내가 열어 둔 고객을 다른 자리에서 끝냈을 때. */
export interface Over {
  reason: "recorded" | "removed" | "missing" | "day";
  by: Person | null;
  /** 마지막으로 보던 모습(내가 못 보낸 것까지). */
  visitor: CounterVisitor;
  total: number | null;
  count: number | null;
  /** 기록에 들어가지 못한, 내가 담은 것. */
  left: CartLine[];
  /** 빼려고 했지만 기록에는 그대로 들어간 것의 이름. */
  kept: string[];
}

/** 기록할 때 보던 것. */
export type Seen = Pick<CounterVisitor, "lines" | "lifelove" | "note">;
/** 확인받을 것. limits: 분류 한도·생명사랑 겹침(그때 담은 것 cart. 덜 담은 것만 물으면 w는 비어 있다), changed: 보던 것(seen)에서 담은 것이 바뀜. */
type RecordAsk = { kind: "limits"; w: ServerWarnings; cart: string; changed: boolean } | { kind: "changed"; seen: Seen };
export interface RecordBody {
  requestId: string;
  customerId: number;
  items: { productId: number; quantity: number }[];
  lifelove: boolean;
  note: string;
  counter: { visitorId: number; version: number; total: number; by: number };
  confirm: Confirm;
}

/** 제공 기록을 보내는 일. 고객마다 하나이고, 다른 고객으로 옮겨도 이어진다(recordVisitor.ts). */
export interface RecordJob {
  sending: boolean;
  /** 보냈는데 답을 못 받았다. 서버에는 기록됐을 수 있다. */
  unanswered: boolean;
  /** 확인받을 것. 있으면 기록 단추 자리에 띠가 보인다. */
  ask: RecordAsk | null;
  /** 마지막으로 보낸 것. 같은 물품이면 같은 번호로 다시 보낸다. */
  body: RecordBody | null;
}
const IDLE_JOB: RecordJob = { sending: false, unanswered: false, ask: null, body: null };

/** 화면 밖(알림)에서 말해 줄 일. */
export type CounterNotice =
  | { type: "refused"; op: "add_visitor" | "note" | "line"; code: string; message: string; name: string; what: string; visitDate?: string }
  /** 빼려는데 그사이 담은 것이 바뀌었다. */
  | { type: "not-removed"; name: string }
  /** 화면에 보이지 않는 고객을 남이 먼저 끝냈다. left가 있으면 내가 담은 것이 못 들어갔고, tried면 내가 누른 기록이 되지 않았다. open: 고른 고객이라 창구가 떠 있으면 가운데(over)에 보인다. */
  | { type: "handled"; name: string; reason: Over["reason"]; by: Person | null; left: CartLine[]; tried: boolean; open: boolean }
  /** 날이 바뀌어 대기를 비웠다. 고른 고객이 있었으면 가운데(over)에 보이므로 창구가 떠 있을 때는 오지 않는다. */
  | { type: "day" }
  /** 담은 상품의 점수가 바뀌었다(지금 고른 고객). */
  | { type: "price"; changes: { name: string; from: number; to: number }[] };

/** 남이 먼저 고친 비고(note)와 반영하지 않은 내 비고(mine). 부딪힐 때마다 n이 커진다. */
export interface NoteClash {
  n: number;
  note: string;
  mine: string;
}

export interface CounterView {
  /** 서버의 모습을 한 번이라도 받았는지. */
  ready: boolean;
  day: string | null;
  products: string | null;
  visitors: CounterVisitor[];
  active: number | null;
  over: Over | null;
  /** on 이어짐, off 끊김, back 막 다시 이어짐(잠깐 보이고 on). */
  link: "on" | "off" | "back";
  /** 아직 서버에 가지 않은 내 변경 수. */
  unsent: number;
  /** 고른 고객에게 남이 담은 줄. 생길 때마다 n이 커진다. */
  remote: { n: number; lines: string[] };
  /** 고른 고객에게 내가 한 일의 수. 남의 변경과 가를 때 쓴다. */
  mine: number;
  jobs: ReadonlyMap<number, RecordJob>;
  /** 고치던 비고를 남이 먼저 고쳐 반영하지 않은 고객. */
  noteClash: ReadonlyMap<number, NoteClash>;
}

/** 남의 변화를 보러 가는 간격. 답이 오는 시간까지 더해 1.5초 안팎에 보인다. */
const LOOK_MS = 1_200;
const TIMEOUT_MS = 10_000;
/** 첫 실패는 잠깐 끊긴 것일 수 있어 알리지 않고 곧 다시 해 본다. */
const RETRY_FIRST_MS = 700;
const RETRY_MS = 2_000;
/** 보낸 것이 서버 오류로 돌아오면 이만큼 쉬었다 다시 보낸다. 거듭되면 두 배씩. */
const RESEND_MS = 1_000;
const RESEND_MAX_MS = 30_000;
/** 다시 이어졌다는 글이 보이는 시간. */
const BACK_MS = 2_500;
const PARK_MS = 5_000;
/** 화면이 잠긴 뒤 이미 한 것을 마저 보내는 시간. 그동안 다음 직원은 기다린다. */
const DRAIN_MS = 3_000;
const MAX_OPS = 500;
const MAX_QTY = 999;

const statusOf = (err: unknown) => (err as { status?: number } | null)?.status ?? 0;
const codeOf = (err: unknown) => (err as { code?: string } | null)?.code;
/** 그 직원이 다시 들어와야 하는 답(세션이 끝났거나 다른 직원이 들어옴). */
export const needsDoor = (err: unknown) => ["PIN_REQUIRED", "PIN_CHANGE_REQUIRED", "OTHER_STAFF"].includes(codeOf(err) ?? "");
/** 직원이나 PC를 다시 확인해야 하는 답. 이 직원이 돌아올 때까지 아무것도 보내지 않는다. */
const isAccess = (err: unknown) => statusOf(err) === 401 || statusOf(err) === 403 || codeOf(err) === "OTHER_STAFF";

const lineKey = (productId: number) => `p${productId}`;
const nameOf = (v: Pick<CounterVisitor, "info"> | undefined) => v?.info?.customer.name ?? "";

export class CounterSync {
  me: Person;
  private readonly api: CounterApi;
  private readonly now: () => number;
  private readonly newId: () => string;
  /** 이 PC의 오늘. */
  private readonly today: () => string;
  /** 화면 밖에서 말해 줄 일을 받는 곳. 창구를 떠나 있어도 알린다. */
  notify: (n: CounterNotice) => void = () => {};
  /** 답을 못 받은 기록이 정말 됐는지 확인할 때(그 고객이 대기에서 사라짐). */
  onUnclear: (key: number) => void = () => {};
  /** 창구(물품 제공)가 떠 있는지. 떠 있지 않으면 고른 고객의 일도 알림으로 말한다. */
  onScreen = false;
  /** 물품 교환으로 넘겨줄 고객. 한 번 읽으면 비운다. */
  handoff: ProvisionStatus["customer"] | null = null;

  private base: { day: string | null; seen: string | null; products: string | null; visitors: ServerVisitor[]; presence: Presence[] } = { day: null, seen: null, products: null, visitors: [], presence: [] };
  private pending: Pending[] = [];
  private tempSeq = 0;
  /** 임시 번호 → 서버 번호, 서버 번호 → 화면 번호. */
  private readonly idOf = new Map<number, number>();
  private readonly keyOf = new Map<number, number>();
  private readonly histories = new Map<number, History>();
  /** 내가 끝냈거나 끝난 것을 이미 알린 고객. 늦게 온 모습에 남아 있어도 다시 보이지 않게 한다. */
  private readonly closed = new Set<number>();
  /** 기록의 답을 기다리는 사이 대기에서 사라진 고객. 답이 올 때까지 그대로 보인다. */
  private readonly ghosts = new Map<number, { v: CounterVisitor; why: Gone | "day"; lost: Pending[]; ended: EndedView | null }>();
  private jobs = new Map<number, RecordJob>();
  private noteClash = new Map<number, NoteClash>();
  private clashes = 0;
  private active: number | null = null;
  private over: Over | null = null;
  private remote = { n: 0, lines: [] as string[] };
  private mine = 0;
  private link: "on" | "off" | "back" = "on";

  private posting = 0;
  private getting = 0;
  private seq = 0;
  /** 마지막으로 바꾼 때의 번호. 읽는 사이 바꾼 것이 있으면 그 읽기는 버린다. */
  private lastWrite = 0;
  /** 읽는 사이 또 봐야 할 일이 생겼다. */
  private again = false;
  private fails = 0;
  private resendAt = 0;
  private resendWait = RESEND_MS;
  private watchers = 0;
  private parked = false;
  private doorShut = false;
  /** 화면이 잠겼다. draining: 이미 한 것을 마저 보내는 중, cut: 그 직원이 돌아올 때까지 아무것도 보내지 않는다. */
  private away: "draining" | "cut" | null = null;
  private drained: { promise: Promise<void>; resolve: () => void; timer: ReturnType<typeof setTimeout>; ready: boolean } | null = null;
  /** 잠긴 동안 생긴 알릴 일. 고객 이름이 들어 있어 돌아온 뒤에 알린다. */
  private unsaid: CounterNotice[] = [];
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private backTimer: ReturnType<typeof setTimeout> | undefined;
  private waiters: { key: number; resolve: (r: "ok" | "off" | "gone") => void }[] = [];
  private readonly listeners = new Set<() => void>();
  /** 답을 맞추는 중. 끝까지 맞춘 뒤에야 마저 보낼 것이 남았는지 안다(다시 넣은 고객에게 담을 물품). */
  private settling = false;
  private view: CounterView;

  constructor(opts: { me: Person; api: CounterApi; now?: () => number; newId?: () => string; today?: () => string }) {
    this.me = opts.me;
    this.api = opts.api;
    this.now = opts.now ?? (() => performance.now());
    this.newId = opts.newId ?? (() => crypto.randomUUID());
    this.today = opts.today ?? todayKst;
    this.view = this.build();
  }

  // ── 화면이 쓰는 것 ─────────────────────────────────────────

  readonly subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };
  readonly snapshot = () => this.view;

  /** 창구가 보이는 동안. 돌려준 함수를 부르면 그만 본다(못 보낸 것은 그래도 마저 보낸다). */
  watch(): () => void {
    this.watchers++;
    this.parked = false;
    this.schedule(0);
    let on = true;
    return () => {
      if (!on) return;
      on = false;
      this.watchers--;
      this.schedule();
    };
  }
  /** 바로 한 번 본다(창으로 돌아옴, 연결이 돌아옴). */
  poke() {
    this.parked = false;
    this.schedule(0);
  }
  /** 화면이 잠겼다. 남의 변화를 보러 가지 않고, 이미 한 것만 마저 보낸다. 못 보낸 것은 돌아올 때까지 들고 있는다. */
  pause() {
    if (this.away || this.disposed) return;
    this.away = "draining";
    clearTimeout(this.timer);
    this.timer = undefined;
    this.getting = 0;
    let resolve = () => {};
    const promise = new Promise<void>((r) => (resolve = r));
    const drained = { promise, resolve, timer: setTimeout(() => this.cut(), DRAIN_MS), ready: false };
    this.drained = drained;
    // 화면이 치워지면서 마지막으로 넣는 것(적던 비고)이 있어, 끝났는지는 그 뒤부터 본다.
    setTimeout(() => {
      drained.ready = true;
      this.settleDrain();
    });
    this.pump();
  }
  /** 마저 보내기가 끝날 때(오래 걸리면 그만둔 때). */
  done(): Promise<void> {
    this.pause();
    return this.drained?.promise ?? Promise.resolve();
  }
  /** 같은 직원이 돌아왔다. 못 보낸 것부터 보내고(번호가 같아 두 번 되지 않는다) 지금 모습을 새로 본다. */
  resume() {
    if (!this.away) return;
    this.endDrain();
    this.away = null;
    this.parked = false;
    this.fails = 0;
    this.resendAt = 0;
    this.resendWait = RESEND_MS;
    for (const n of this.unsaid.splice(0)) this.tell(n);
    this.wake();
    this.pump();
    if (!this.posting) this.schedule(0);
  }
  unsent(): boolean {
    return this.pending.length > 0 || this.recordOpen();
  }
  /** 보내는 중이거나 됐는지 아직 모르는 기록이 있는지. 요청 번호가 이 화면에만 있어, 버리면 다시 확인할 길이 없다. */
  private recordOpen(): boolean {
    return [...this.jobs.values()].some((j) => j.sending || j.unanswered);
  }
  /** 더는 내보내지 않는다. 가는 중이던 것의 답은 버리고, 돌아오면 같은 번호로 다시 보내 결과를 안다. */
  private cut() {
    if (this.away !== "draining") return;
    this.away = "cut";
    this.posting = 0;
    this.endDrain();
  }
  private endDrain() {
    const { drained } = this;
    this.drained = null;
    clearTimeout(drained?.timer);
    drained?.resolve();
  }
  /** 마저 보낼 것이 남았는지 본다. 끊겼거나 막혔으면 남아 있어도 더 기다리지 않는다. */
  private settleDrain() {
    if (this.away !== "draining" || !this.drained?.ready || this.posting || this.settling || this.recording()) return;
    if (this.pending.length && !this.parked && this.fails === 0 && this.batch(false).wire.length) return;
    this.cut();
  }
  private say(n: CounterNotice) {
    if (this.away) this.unsaid.push(n);
    else this.tell(n);
  }
  private tell(n: CounterNotice) {
    if (n.type !== "handled" || !n.open || !this.onScreen) this.notify(n);
  }
  private recording(): boolean {
    return [...this.jobs.values()].some((j) => j.sending);
  }
  /** 그 직원이 다시 들어와야 해서 보내지 못하는지. */
  get atDoor(): boolean {
    return this.parked && this.doorShut;
  }
  dispose() {
    this.disposed = true;
    this.endDrain();
    clearTimeout(this.timer);
    clearTimeout(this.backTimer);
    for (const p of this.pending) p.done?.(null);
    this.pending = [];
    this.wake("off");
  }

  visitor(key: number | null): CounterVisitor | undefined {
    if (key === null) return undefined;
    return this.view.visitors.find((v) => v.key === key);
  }
  job(key: number): RecordJob {
    return this.jobs.get(key) ?? IDLE_JOB;
  }
  /** 기록의 답을 기다리는 사이 대기에서 사라졌는지. */
  vanished(key: number): boolean {
    return this.ghosts.has(key);
  }
  setJob(key: number, patch: Partial<RecordJob>) {
    if (!this.visitor(key)) return;
    const job = { ...this.job(key), ...patch };
    this.jobs = new Map(this.jobs).set(key, job);
    const g = this.ghosts.get(key);
    // 대기에서 사라진 고객인데 내 기록도 아니었다. 이제 남이 끝낸 것으로 알린다.
    if (g && !job.sending) {
      if (job.unanswered) this.askAgain(key);
      else this.reportGone(g.v, g.why, g.lost, g.ended, true);
    }
    this.changed();
  }

  /** 이어져 있을 때 한 번 더 확인하게 한다. */
  private askAgain(key: number) {
    setTimeout(() => {
      if (this.disposed || !this.ghosts.has(key)) return;
      if (this.fails > 0 || this.parked || this.away) this.askAgain(key);
      else this.onUnclear(key);
    }, RETRY_MS);
  }

  select(key: number | null) {
    if (key === this.active && !this.over) return;
    this.active = key;
    this.over = null;
    this.mine = 0;
    this.changed();
    // 다른 PC에 누가 담는 중인지 빨리 보이게.
    if (this.watchers) this.schedule(0);
  }
  dismissOver() {
    this.over = null;
    this.changed();
  }

  /** 대기에 넣는다. 화면 번호를 돌려준다. done은 서버의 답(existed: 이미 다른 자리에서 넣었음). */
  addVisitor(customerId: number, opts: { info?: ProvisionStatus | null; partial?: boolean; lifelove?: boolean; opId?: string; done?: Pending["done"] } = {}): number {
    const there = this.view.visitors.find((v) => v.customerId === customerId);
    if (there) {
      queueMicrotask(() => opts.done?.({ opId: "", status: "applied", existed: true }));
      return there.key;
    }
    const key = -++this.tempSeq;
    const op: LocalOp = { type: "add_visitor", day: this.base.day ?? this.today(), customerId, lifelove: opts.lifelove ?? false, info: opts.info ?? null, partial: opts.partial ?? false };
    this.push([{ ...this.make(key, op, null, opts.opId), done: opts.done }]);
    return key;
  }
  /**
   * 예전 화면이 이 브라우저에 남겨 둔 고객 하나를 서버로 옮긴다(draft.ts). 이미 대기에 있으면 그 고객에게 더한다.
   * 되돌리기 기록은 남기지 않는다. saved는 옮기기가 끝난 뒤(하지 못한 것이 있어도) 한 번. 버려지면(dispose) 부르지 않는다.
   */
  adopt(old: OldVisitor, saved: () => void): number {
    const key = this.addVisitor(old.customerId, { lifelove: old.lifelove, opId: old.ids[0] });
    const ops = old.lines.map(({ product, quantity }, i) => {
      const { id, name, category, price } = product;
      const line = { key: lineKey(id), productId: id, name, category, price };
      return this.make(key, { type: "add_line", product, delta: quantity }, planned(line, i, quantity), old.ids[i + 2]);
    });
    if (old.note) ops.push(this.make(key, { type: "set_note", note: old.note, from: "" }, null, old.ids[1]));
    const all = [...ops, ...this.pending.filter((p) => p.opId === old.ids[0])];
    let left = all.length;
    for (const p of all) p.done = () => void (--left === 0 && !this.disposed && saved());
    if (!all.length) queueMicrotask(saved);
    this.push(ops);
    return key;
  }
  removeVisitor(key: number) {
    const v = this.visitor(key);
    if (!v || this.job(key).sending) return;
    if (this.active === key) this.active = null;
    const { lines, lifelove, note } = v;
    this.push([this.make(key, { type: "remove_visitor", seen: { lines, lifelove, note } })]);
  }
  setLifelove(key: number, value: boolean) {
    if (this.visitor(key)?.lifelove !== value) this.edit(key, [this.make(key, { type: "set_lifelove", value })]);
  }
  /** from은 고치기 전에 이 칸이 알던 비고. 그사이 남이 고쳤으면 덮지 않고 noteClash에 알린다. */
  setNote(key: number, note: string, from: string, opId?: string) {
    if (!this.visitor(key) || note === from) return;
    this.settleNote(key);
    const last = this.pending.at(-1);
    // 아직 보내지 않은 비고가 바로 앞에 있으면 고쳐 적는다.
    if (last && last.visitor === key && last.op.type === "set_note" && !last.sent && last.op.note === from) {
      last.op = { ...last.op, note };
      this.changed();
      return;
    }
    this.edit(key, [this.make(key, { type: "set_note", note, from }, null, opId)]);
  }

  /** 부딪힌 채 다른 고객으로 옮길 때, 칸에 적혀 있던 글을 들고 있는다. */
  keepNote(key: number, mine: string) {
    const c = this.noteClash.get(key);
    if (c && c.mine !== mine) this.noteClash = new Map(this.noteClash).set(key, { ...c, mine });
  }
  /** 부딪힌 비고를 골랐다(내 것으로 다시 보내거나 남의 것을 따름). */
  settleNote(key: number) {
    if (!this.noteClash.has(key)) return;
    (this.noteClash = new Map(this.noteClash)).delete(key);
    this.changed();
  }

  /** 담기. 이미 있으면 더한다. 한 상품은 999개까지. 기록을 보내는 중이면 담지 않고 false. */
  addLine(key: number, product: ProductInfo, quantity: number, opId?: string): boolean {
    const v = this.visitor(key);
    if (!v || this.job(key).sending) return false;
    const { id, name, category, price } = product;
    const line = { key: lineKey(id), productId: id, name, category, price };
    const have = v.lines.find((l) => l.key === line.key)?.quantity ?? 0;
    const delta = Math.min(quantity, MAX_QTY - have);
    if (delta <= 0) return true;
    const change = planned(line, v.lines.length, delta);
    this.edit(key, [this.make(key, { type: "add_line", product: { id, name, category, price }, delta }, change, opId)], [change]);
    return true;
  }
  setQty(key: number, line: string, quantity: number) {
    this.changeLine(key, line, (l) => {
      const delta = Math.min(MAX_QTY, Math.max(1, Math.floor(quantity))) - l.quantity;
      return delta ? { op: { type: "change_qty", key: line, delta }, delta } : null;
    });
  }
  removeLine(key: number, line: string) {
    this.changeLine(key, line, (l) => ({ op: { type: "remove_line", key: line }, delta: -l.quantity }));
  }
  clear(key: number) {
    const v = this.visitor(key);
    if (!v?.lines.length) return;
    const step = v.lines.map((l, index) => planned(strip(l), index, -l.quantity));
    this.edit(key, step.map((change) => this.make(key, { type: "remove_line", key: change.line.key }, change)), step);
  }

  /** 이 고객에게 내가 한 일. */
  history(key: number): { past: readonly unknown[]; future: readonly unknown[] } {
    return this.histories.get(key) ?? NO_HISTORY;
  }
  undo(key: number) {
    this.reverse(key, "past", "future");
  }
  redo(key: number) {
    this.reverse(key, "future", "past");
  }

  /** 이 고객에게 한 것이 모두 서버에 갈 때까지. off: 지금은 보낼 수 없음, gone: 그사이 남이 끝냄. */
  flush(key: number): Promise<"ok" | "off" | "gone"> {
    return new Promise((resolve) => {
      this.waiters.push({ key, resolve });
      this.wake();
      if (this.waiters.length) this.pump();
    });
  }

  /** 내가 기록을 마쳤다. */
  finish(key: number) {
    const g = this.ghosts.get(key);
    // 답을 못 받은 사이 더 담은 것은 그 기록에 없다. 조용히 버리지 않는다.
    if (g && leftOver(g.lost).left.length) this.reportGone(g.v, { reason: "recorded", by: this.me, at: "" }, g.lost, g.ended);
    else this.close(key);
    this.changed();
    this.stale();
  }
  /** 기록하려는데 다른 자리에서 이미 끝냈다(ALREADY_HANDLED). */
  handled(key: number, gone: Gone) {
    const v = this.visitor(key);
    if (!v) return;
    const g = this.ghosts.get(key);
    // 서버는 지난 날의 대기를 '없음'으로만 안다. 사라진 까닭은 여기서 본 것이 더 자세하다.
    this.reportGone(v, gone.reason === "missing" && g ? g.why : gone, g?.lost ?? [], g?.ended ?? null, true);
    this.changed();
    this.stale();
  }
  /** 기록하려는데 담은 것이 바뀌었다(CART_CHANGED). 지금 모습으로 고친다. */
  patch(id: number, now: Pick<ServerVisitor, "version" | "lifelove" | "note" | "lines">) {
    const { version, lifelove, note, lines } = now;
    this.base = { ...this.base, visitors: this.base.visitors.map((v) => (v.id === id && v.version <= version ? { ...v, version, lifelove, note, lines } : v)) };
    this.changed();
    this.stale();
  }

  /** 지금 창을 닫으면 잃는 것이 있는지(기록을 보내는 중이거나 됐는지 아직 모르거나, 끊겼거나, 앞의 답을 알아야 보낼 수 있는 것이 있음). */
  wouldLose(): boolean {
    if (this.recordOpen()) return true;
    return this.pending.length > 0 && (this.fails > 0 || this.parked || this.away !== null || this.batch(false).ops.length < this.pending.length);
  }
  /** 창을 닫는 순간 아직 못 보낸 것. 답은 못 받지만 번호가 있어 두 번 담기지 않는다. */
  lastWords(): { ops: WireOp[]; on: number | null } | null {
    const { wire } = this.batch(false);
    return wire.length ? { ops: wire, on: this.onId() } : null;
  }

  // ── 내 변경 쌓기 ─────────────────────────────────────────

  private make(visitor: number, op: LocalOp, change: Change | null = null, opId = this.newId()): Pending {
    return { opId, visitor, op, change, sent: false };
  }
  private changeLine(key: number, line: string, how: (l: CartLine) => { op: LocalOp; delta: number } | null) {
    const v = this.visitor(key);
    const index = v?.lines.findIndex((l) => l.key === line) ?? -1;
    if (index < 0) return;
    const l = v!.lines[index]!;
    const r = how(l);
    if (!r) return;
    const change = planned(strip(l), index, r.delta);
    this.edit(key, [this.make(key, r.op, change)], [change]);
  }
  private edit(key: number, ops: Pending[], step?: Step) {
    if (this.job(key).sending) return;
    if (step) {
      const h = this.histories.get(key);
      this.histories.set(key, { past: [...(h?.past ?? []), step].slice(-HISTORY), future: [] });
    }
    if (key === this.active) this.mine++;
    this.push(ops);
  }
  private reverse(key: number, from: "past" | "future", to: "past" | "future") {
    if (this.job(key).sending) return;
    const h = this.histories.get(key);
    const v = this.visitor(key);
    if (!h || !v) return;
    const list = [...h[from]];
    for (let step = list.pop(); step; step = list.pop()) {
      // 되돌릴 것이 남지 않은 것(반영하지 못했거나 남이 그 줄을 뺌)은 기록만 버리고 그 앞의 것을 본다.
      const live = step.filter((c) => c.delta !== 0 && (c.delta < 0 || v.lines.some((l) => l.key === c.line.key)));
      if (!live.length) continue;
      const back = live.map((c) => planned(c.line, c.index, -c.delta));
      this.histories.set(key, { ...h, [from]: list, [to]: [...h[to], back].slice(-HISTORY) });
      if (key === this.active) this.mine++;
      this.push(live.map((of, i) => this.make(key, { type: "reverse", of }, back[i])));
      return;
    }
    this.histories.set(key, { ...h, [from]: [] });
    this.changed();
  }
  private push(ops: Pending[]) {
    if (this.disposed) return;
    this.pending.push(...ops);
    this.changed();
    this.pump();
  }

  // ── 보내기와 받기 ─────────────────────────────────────────

  private realId(key: number): number | null {
    return key > 0 ? key : (this.idOf.get(key) ?? null);
  }
  private onId(): number | null {
    return this.active === null ? null : this.realId(this.active);
  }

  /**
   * 이번에 보낼 묶음. 앞에서부터, 앞의 답을 알아야 보낼 수 있는 것이 나오면 거기서 끊는다:
   * 창구를 보기 전에 넣은 고객(창구의 날), 막 넣은 고객에게 담기(대기 번호), 되돌리기(정말 바뀐 수량), 빼기(그 앞의 것까지 반영된 판).
   */
  private batch(tidy: boolean): { wire: WireOp[]; ops: Pending[] } {
    const ops: Pending[] = [];
    const wire: WireOp[] = [];
    const touched = new Set<number>();
    const empty: Pending[] = [];
    for (const p of this.pending) {
      if (wire.length >= MAX_OPS) break;
      const w = this.toWire(p, touched);
      if (w === "wait") break;
      if (w === "nothing") {
        empty.push(p);
        continue;
      }
      touched.add(p.visitor);
      ops.push(p);
      wire.push(w);
    }
    if (tidy && empty.length) {
      this.pending = this.pending.filter((p) => !empty.includes(p));
      for (const p of empty) drop(p);
    }
    return { wire, ops };
  }
  private toWire(p: Pending, touched: ReadonlySet<number>): WireOp | "wait" | "nothing" {
    const { opId, op } = p;
    // 창구의 날을 알아야 넣는다. 처음 읽은 답이 오면 이어서 간다.
    if (op.type === "add_visitor" && this.base.day === null) return "wait";
    if (op.type === "add_visitor") return { opId, type: op.type, customerId: op.customerId, lifelove: op.lifelove, day: op.day };
    const visitorId = this.realId(p.visitor);
    if (visitorId === null) return "wait";
    const on = { opId, visitorId };
    switch (op.type) {
      case "remove_visitor": {
        if (touched.has(p.visitor)) return "wait";
        // 여기까지 남았으면 지금 모습은 뺀다고 할 때 본 그대로다(accept). 그 뒤에 바뀐 것은 서버가 이 판으로 가린다.
        const version = this.base.visitors.find((v) => v.id === visitorId)?.version;
        return { ...on, type: op.type, ...(version === undefined ? {} : { version }) };
      }
      case "set_lifelove":
        return { ...on, type: op.type, value: op.value };
      case "set_note":
        return { ...on, type: op.type, note: op.note, from: op.from };
      case "add_line":
        return { ...on, type: op.type, productId: op.product.id, delta: op.delta };
      case "change_qty":
        return { ...on, type: op.type, key: op.key, delta: op.delta };
      case "remove_line":
        return { ...on, type: op.type, key: op.key };
      case "reverse": {
        if (!op.of.settled) return "wait";
        const { delta, line } = op.of;
        if (delta === 0) return "nothing";
        return delta > 0 ? { ...on, type: "change_qty", key: line.key, delta: -delta } : { ...on, type: "restore_line", key: line.key, quantity: -delta };
      }
    }
  }

  /** 보낼 것이 있으면 보낸다. 하나를 보내는 중이면 그 답이 온 뒤에 다시 불린다. */
  private pump() {
    if (this.disposed || this.parked || this.away === "cut" || this.posting || !this.pending.length) return;
    // 끊긴 동안에는 먼저 읽어 보고(look) 닿을 때만 보낸다. 다시 보내는 것도 서버에는 사람이 한 일로 세어져 잠기는 시간을 늘린다.
    if (this.fails > 0) {
      // 끊긴 채 계속 담아도 다시 해 보는 때가 밀리지 않게, 정해 둔 것이 있으면 둔다.
      if (this.timer === undefined && !this.getting) this.schedule();
      return;
    }
    const { wire, ops } = this.batch(true);
    if (!wire.length) {
      this.changed();
      this.wake();
      return;
    }
    void this.post(wire, ops);
  }

  private async post(wire: WireOp[], ops: Pending[]) {
    const token = (this.posting = this.lastWrite = ++this.seq);
    for (const p of ops) p.sent = true;
    try {
      const r = await within(this.api.send(wire, this.onId()));
      if (this.posting !== token || this.disposed) return;
      this.posting = 0;
      this.resendWait = RESEND_MS;
      this.resendAt = 0;
      this.settle(ops, r);
      this.reached();
    } catch (err) {
      if (this.posting !== token || this.disposed) return;
      this.posting = 0;
      if (isAccess(err)) return this.park(err);
      if ([400, 413, 422].includes(statusOf(err))) return this.rejected(ops);
      this.resendAt = this.now() + this.resendWait;
      this.resendWait = Math.min(RESEND_MAX_MS, this.resendWait * 2);
      this.failed();
    }
  }
  /** 모양이 틀려 묶음 전체가 거절됐다(화면의 잘못). 하나씩 보내 성한 것은 살리고 틀린 하나만 버린다. */
  private rejected(ops: Pending[]) {
    for (const p of ops) p.sent = false;
    if (ops.length > 1) {
      const { wire, ops: one } = this.batch(false);
      return void this.post(wire.slice(0, 1), one.slice(0, 1));
    }
    this.pending = this.pending.filter((p) => p !== ops[0]);
    drop(ops[0]!);
    this.refuse(ops[0]!, "BAD_REQUEST", "반영하지 못한 것이 있어요. 담은 것을 확인해 주세요.");
    this.reached();
  }

  /** 다음에 볼 때를 정한다. 주지 않으면 지금 상태에 맞게. */
  private schedule(inMs?: number) {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.disposed || this.parked || this.away) return;
    // 창구를 떠났으면 못 보낸 것이 남아 있을 때만 다시 이어 본다.
    if (!this.watchers && !(this.fails > 0 && this.pending.length)) return;
    this.timer = setTimeout(() => void this.look(), inMs ?? (this.fails === 0 ? LOOK_MS : this.fails === 1 ? RETRY_FIRST_MS : RETRY_MS));
  }

  private async look() {
    this.timer = undefined;
    if (this.disposed || this.parked || this.away || this.posting) return; // 보내는 중이면 그 답과 함께 새 모습이 온다.
    if (this.getting) {
      this.again = true;
      return;
    }
    const token = (this.getting = ++this.seq);
    const started = this.now();
    this.again = false;
    try {
      const r = await within(this.api.look(this.base.seen, this.onId()));
      if (this.getting !== token || this.disposed) return;
      this.getting = 0;
      // 읽는 사이 내가 바꿨거나 앞서 보낸 것의 답을 못 받았으면, 이 모습에 그것이 들어 있는지 알 수 없다.
      if (this.lastWrite < token && !this.pending.some((p) => p.sent)) this.accept(r);
      if (this.posting) return;
      if (this.fails > 0 && this.pending.length) {
        if (this.now() < this.resendAt) return this.schedule(this.resendAt - this.now());
        const { wire, ops } = this.batch(true);
        if (wire.length) return void this.post(wire, ops);
      }
      this.reached();
      if (!this.posting) this.schedule(this.again ? 0 : Math.max(250, LOOK_MS - (this.now() - started)));
    } catch (err) {
      if (this.getting !== token || this.disposed) return;
      this.getting = 0;
      if (isAccess(err)) return this.park(err);
      if (!this.posting) this.failed();
    }
  }

  /** 서버에 닿았다. */
  private reached() {
    this.fails = 0;
    // 못 보낸 것까지 모두 간 뒤에 이어졌다고 알린다.
    if (this.link === "off" && !this.pending.length) {
      this.link = "back";
      clearTimeout(this.backTimer);
      this.backTimer = setTimeout(() => {
        if (this.link !== "back") return;
        this.link = "on";
        this.changed();
      }, BACK_MS);
    }
    this.changed();
    this.wake();
    this.pump();
    if (!this.posting) this.schedule();
  }
  private failed() {
    this.fails++;
    if (this.fails >= 2 && this.link !== "off") {
      clearTimeout(this.backTimer);
      this.link = "off";
    }
    this.changed();
    this.wake();
    this.schedule();
  }
  /** 직원이나 PC를 다시 확인해야 한다. 못 보낸 것은 들고 기다린다(같은 직원이 돌아오면 watch가 이어 간다). */
  private park(err: unknown) {
    this.parked = true;
    this.doorShut = needsDoor(err);
    clearTimeout(this.timer);
    // 창구가 그대로 떠 있으면(잠깐의 일이었음) 읽기로 다시 본다. 잠겼으면 화면이 watch를 거두니 묻지 않는다.
    this.timer = this.watchers ? setTimeout(() => this.poke(), PARK_MS) : undefined;
    this.wake("off");
    this.settleDrain();
  }
  /** 지금 들고 있는 모습이 낡았다. 다음에는 통째로 받는다. */
  private stale() {
    this.lastWrite = ++this.seq;
    this.base = { ...this.base, seen: null };
    if (this.watchers) this.schedule(0);
  }
  private wake(off?: "off") {
    // 잠긴 뒤에는 기록도 이어 가지 않는다. 돌아오면 그때 본 것과 견줘 보낸다.
    if (this.away === "cut" && !this.disposed) return;
    const left: typeof this.waiters = [];
    for (const w of this.waiters) {
      const v = this.visitor(w.key);
      if (!v) w.resolve("gone");
      else if (!this.pending.some((p) => p.visitor === w.key) && v.id !== null) w.resolve(this.disposed ? "off" : "ok");
      else if (off || this.parked || this.disposed || this.fails >= 2) w.resolve("off");
      else left.push(w);
    }
    this.waiters = left;
  }

  /** 묶음의 결과를 맞추고 새 모습을 받아들인다. */
  private settle(batch: Pending[], r: CounterReply & { results: OpResult[] }) {
    const results = new Map(r.results.map((x) => [x.opId, x]));
    const lost: Pending[] = [];
    const gone = new Map<number, Gone>();
    const after: (() => void)[] = [];
    this.settling = true;
    for (const p of batch) {
      const x = results.get(p.opId);
      if (!x || !this.pending.includes(p)) continue; // 답이 없는 것은 남겨 다시 보낸다.
      this.pending = this.pending.filter((q) => q !== p);
      if (p.change) Object.assign(p.change, { delta: "delta" in x ? (x.delta ?? 0) : 0, settled: true });
      if (x.status === "applied" || x.status === "duplicate") {
        if (p.op.type === "add_visitor") {
          this.idOf.set(p.visitor, x.visitorId!);
          if (!this.keyOf.has(x.visitorId!)) this.keyOf.set(x.visitorId!, p.visitor);
        } else if (p.op.type === "remove_visitor") this.close(p.visitor);
      } else if (x.status === "gone") {
        lost.push(p);
        gone.set(p.visitor, x);
        if (p.op.type === "remove_visitor") {
          const name = nameOf(this.base.visitors.find((v) => v.id === x.visitorId));
          // 빼려던 고객을 남이 먼저 기록했으면 알린다. 남이 먼저 뺐으면 뜻대로 된 것이다.
          if (x.reason === "recorded") after.push(() => this.say({ type: "handled", name, reason: x.reason, by: x.by, left: [], tried: false, open: false }));
          this.close(p.visitor);
        }
      } else if (x.status === "refused" && x.code === "DAY_CHANGED") {
        lost.push(p); // 넣을 때의 날이 지났다. accept가 담은 것까지 비우고 알린다.
      } else after.push(() => this.explain(p, x));
      if (p.done) after.push(() => p.done!(x));
    }
    this.accept(r, lost, gone);
    for (const run of after) run();
    this.settling = false;
    this.settleDrain();
  }

  private explain(p: Pending, x: Exclude<OpResult, { status: "applied" | "duplicate" | "gone" }>) {
    const { op } = p;
    if (x.status === "conflict") {
      if (op.type === "set_note") {
        this.noteClash = new Map(this.noteClash).set(p.visitor, { n: ++this.clashes, note: x.note ?? "", mine: op.note });
        this.changed();
      } else this.say({ type: "not-removed", name: nameOf(this.visitor(p.visitor)) });
      return;
    }
    // 되돌리려던 줄이 그사이 빠졌으면 되돌릴 것이 없는 것이다.
    if (x.code === "LINE_GONE") return;
    this.refuse(p, x.code, x.message, x.visitDate);
  }
  private refuse(p: Pending, code: string, message: string, visitDate?: string) {
    const { op } = p;
    if (op.type === "add_visitor") {
      // 이 고객에게 담던 것도 갈 곳이 없다.
      this.takePending(p.visitor);
      this.close(p.visitor);
      this.changed();
      this.say({ type: "refused", op: "add_visitor", code, message, name: op.info?.customer.name ?? "", what: "", ...(visitDate ? { visitDate } : {}) });
      return;
    }
    const what = op.type === "add_line" ? op.product.name : (p.change?.line.name ?? "");
    this.say({ type: "refused", op: op.type === "set_note" ? "note" : "line", code, message, name: nameOf(this.visitor(p.visitor)), what });
  }

  /** 이 고객의 못 보낸 것을 모두 걷는다. */
  private takePending(key: number): Pending[] {
    const mine = this.pending.filter((p) => p.visitor === key);
    this.pending = this.pending.filter((p) => p.visitor !== key);
    mine.forEach(drop);
    return mine;
  }

  /** 서버의 모습을 받아들인다. lost는 끝난 고객에게 하려다 못 한 것. */
  private accept(r: CounterReply, lost: Pending[] = [], gone: ReadonlyMap<number, Gone> = new Map()) {
    const before = this.view;
    const { day, seen, products, presence } = r;
    if (!r.visitors) {
      // 그대로다. 우리가 보낸 seen과 다르면(그럴 일은 없지만) 다음에 통째로 받는다.
      this.base = { ...this.base, products, presence, seen: seen === this.base.seen ? seen : null };
      this.changed();
      return;
    }
    // 창구를 처음 보기 전에 넣은 것. 그사이 이 PC의 날이 바뀌지 않았으면 처음 본 날의 것이다.
    if (this.base.day === null) for (const { op } of this.pending) if (op.type === "add_visitor" && op.day === this.today()) op.day = day;
    const newDay = this.base.day !== null && day !== this.base.day;
    this.base = { day, seen, products, presence, visitors: r.visitors };
    const waiting = new Set(r.visitors.map((v) => v.id));
    // 지난 날에 넣었지만 서버에 닿지 못한 고객.
    const past = new Set([...lost.filter((p) => p.op.type === "add_visitor"), ...this.pending.filter((p) => p.op.type === "add_visitor" && p.op.day !== day)].map((p) => p.visitor));
    // 내가 넣는 사이 다른 PC에서 먼저 넣은 고객: 보이던 줄이 그대로 그 고객이 된다.
    for (const p of this.pending) {
      if (p.op.type !== "add_visitor" || past.has(p.visitor)) continue;
      const { customerId } = p.op;
      const v = r.visitors.find((x) => x.customerId === customerId);
      if (v && !this.keyOf.has(v.id)) this.keyOf.set(v.id, p.visitor);
    }

    // 대기에서 사라진 고객. 못 보낸 것도 함께 걷는다.
    let emptied = false;
    for (const v of before.visitors) {
      const id = this.realId(v.key);
      if (id === null ? !past.has(v.key) : waiting.has(id) || this.closed.has(id) || this.ghosts.has(v.key)) continue;
      const all = [...lost.filter((p) => p.visitor === v.key), ...this.takePending(v.key)];
      const ended = r.ended?.find((x) => x.visitorId === id) ?? null;
      const why: Gone | "day" = ended ? { reason: ended.state, by: ended.by, at: ended.at } : newDay || id === null ? "day" : (gone.get(v.key) ?? { reason: "missing" });
      const job = this.jobs.get(v.key);
      if (id !== null && (job?.sending || job?.unanswered)) {
        // 내가 보낸 기록이 된 것일 수 있다. 그 답이 정한다.
        this.ghosts.set(v.key, { v: { ...v, id }, why, lost: all, ended });
        if (!job.sending) queueMicrotask(() => this.onUnclear(v.key));
      } else {
        // 서버 번호가 없으면 기록은 아직 보내지 않았다.
        const tried = job?.sending === true;
        this.reportGone(v, why, all, ended, tried);
        if (why === "day" && !tried) emptied = true;
      }
    }
    for (const key of past) this.close(key);
    // 뺀다고 한 뒤 내가 먼저 보낸 것까지 반영된 모습이 그때 본 것과 다르면, 남이 바꾼 것이다. 빼지 않고 다시 보게 한다.
    const kept = this.pending.filter((p) => {
      if (p.op.type !== "remove_visitor" || this.pending.find((q) => q.visitor === p.visitor) !== p) return false;
      const v = r.visitors!.find((x) => x.id === this.realId(p.visitor));
      return v !== undefined && !sameContent(p.op.seen, v);
    });
    this.pending = this.pending.filter((p) => !kept.includes(p));
    kept.forEach(drop);
    const { over } = this;
    if (over && over.total === null) {
      const e = r.ended?.find((x) => x.visitorId === over.visitor.id);
      if (e && e.total !== null) this.over = { ...over, total: e.total, count: e.count };
    }

    // 고른 고객에게 남이 담은 것, 점수가 바뀐 것.
    const was = before.visitors.find((v) => v.key === this.active);
    this.changed();
    for (const p of kept) this.say({ type: "not-removed", name: nameOf(this.visitor(p.visitor)) });
    if (emptied && !(this.onScreen && this.over?.reason === "day")) this.say({ type: "day" });
    const now = this.visitor(this.active);
    if (!was || !now || !before.ready) return;
    const had = new Map(was.lines.map((l) => [l.key, l]));
    const lines = now.lines.filter((l) => l.quantity > (had.get(l.key)?.quantity ?? 0)).map((l) => l.key);
    if (lines.length) {
      this.remote = { n: this.remote.n + 1, lines };
      this.changed();
    }
    const changes = now.lines.flatMap((l) => {
      const old = had.get(l.key);
      return old && old.price !== l.price && old.productId !== null && l.productId !== null ? [{ name: l.name, from: old.price, to: l.price }] : [];
    });
    if (changes.length) this.say({ type: "price", changes });
  }

  private reportGone(v: CounterVisitor, g: Gone | "day", lost: readonly Pending[], ended: EndedView | null, tried = false) {
    const reason = g === "day" ? "day" : g.reason;
    const by = g !== "day" && g.reason !== "missing" ? g.by : null;
    const { left, kept } = reason === "recorded" ? leftOver(lost) : { left: [], kept: [] };
    const open = this.active === v.key;
    this.close(v.key);
    if (open) this.over = { reason, by, visitor: { ...v, id: this.realId(v.key) }, total: ended?.total ?? null, count: ended?.count ?? null, left, kept };
    if (tried || left.length) this.say({ type: "handled", name: nameOf(v), reason, by, left, tried, open });
  }
  /** 이 고객의 일을 모두 닫는다. */
  private close(key: number) {
    const id = this.realId(key);
    if (id !== null) this.closed.add(id);
    this.ghosts.delete(key);
    this.histories.delete(key);
    if (this.noteClash.has(key)) (this.noteClash = new Map(this.noteClash)).delete(key);
    if (this.jobs.has(key)) (this.jobs = new Map(this.jobs)).delete(key);
    this.takePending(key);
    if (this.active === key) this.active = null;
  }

  // ── 보이는 모습 만들기 ─────────────────────────────────────

  private changed() {
    if (this.disposed) return;
    this.view = this.build();
    for (const cb of [...this.listeners]) cb();
    if (this.away) this.settleDrain();
  }

  private build(): CounterView {
    const prev = this.view as CounterView | undefined;
    const out: CounterVisitor[] = [];
    const at = new Map<number, CounterVisitor>();
    for (const v of this.base.visitors) {
      if (this.closed.has(v.id)) continue;
      const key = this.keyOf.get(v.id) ?? v.id;
      const { id, customerId, version, lifelove, note, info, lines } = v;
      // 기록하려다 새 줄만 받았을 때(patch)도 자리가 줄과 맞게 한다.
      const categories = slotsOf(v);
      const seen = { key, id, customerId, version, lifelove, note, info, partial: false, lines, categories, others: this.base.presence.filter((p) => p.visitorId === id) };
      out.push(seen);
      at.set(key, seen);
    }
    for (const [key, { v }] of this.ghosts) {
      const i = out.findIndex((x) => x.id! > v.id!);
      out.splice(i < 0 ? out.length : i, 0, v);
      at.set(key, v);
    }
    for (const p of this.pending) this.show(p, out, at);
    const visitors = out.map((v) => reuse(prev?.visitors.find((o) => o.key === v.key), v));
    return {
      ready: this.base.day !== null,
      day: this.base.day,
      products: this.base.products,
      visitors,
      active: this.active !== null && at.has(this.active) ? this.active : null,
      over: this.over,
      link: this.link,
      unsent: this.pending.length,
      remote: this.remote,
      mine: this.mine,
      jobs: this.jobs,
      noteClash: this.noteClash,
    };
  }

  /** 아직 가지 않은 변경 하나를 보이는 모습에 덧붙인다. 서버(counter-store.ts)가 할 것과 같게. */
  private show(p: Pending, out: CounterVisitor[], at: Map<number, CounterVisitor>) {
    const { op } = p;
    if (op.type === "add_visitor") {
      // 그사이 다른 PC에서 먼저 넣었으면 그 고객이다(accept가 번호를 이어 놓았다).
      if (at.has(p.visitor)) return;
      const v: CounterVisitor = { key: p.visitor, id: null, customerId: op.customerId, version: 0, lifelove: op.lifelove, note: "", info: op.info, partial: op.partial, lines: [], categories: [], others: [] };
      out.push(v);
      at.set(p.visitor, v);
      return;
    }
    const v = at.get(p.visitor);
    if (!v) return;
    switch (op.type) {
      case "remove_visitor":
        out.splice(out.indexOf(v), 1);
        at.delete(p.visitor);
        return;
      case "set_lifelove":
        v.lifelove = op.value;
        return;
      case "set_note":
        if (v.note === op.from) v.note = op.note;
        return;
      case "add_line":
        return addTo(v, p.change!.line, v.lines.length, op.delta);
      case "change_qty":
        return addTo(v, null, 0, op.delta, op.key);
      case "remove_line":
        v.lines = v.lines.filter((l) => l.key !== op.key);
        v.categories = slotsOf(v);
        return;
      case "reverse":
        return addTo(v, op.of.delta < 0 ? op.of.line : null, op.of.index, -op.of.delta, op.of.line.key);
    }
  }
}

function strip(l: CartLine): LineInfo {
  const { quantity: _, ...info } = l;
  return info;
}

const slotsOf = (v: Pick<CounterVisitor, "categories" | "lines">) => categorySlots(v.categories, v.lines.map((l) => l.category));

/** 줄의 수량을 더하거나 뺀다(배열과 줄은 새로 만든다: 서버가 준 것을 고치지 않게). line이 있으면 없는 줄을 새로 넣는다. */
function addTo(v: CounterVisitor, line: LineInfo | null, index: number, delta: number, key = line!.key) {
  const i = v.lines.findIndex((l) => l.key === key);
  const lines = v.lines.slice();
  if (i >= 0) {
    const quantity = Math.min(MAX_QTY, lines[i]!.quantity + delta);
    if (quantity > 0) lines[i] = { ...lines[i]!, quantity };
    else lines.splice(i, 1);
  } else if (line && delta > 0) lines.splice(Math.min(index, lines.length), 0, { key: line.key, productId: line.productId, name: line.name, category: line.category, price: line.price, quantity: delta });
  v.lines = lines;
  v.categories = slotsOf(v);
}

const planned = (line: LineInfo, index: number, delta: number): Change => ({ line, index, delta, planned: delta, settled: false });

/** 서버에 반영되지 않고 끝난 변경. */
function drop(p: Pending) {
  if (p.change) Object.assign(p.change, { delta: 0, settled: true });
  p.done?.(null);
}

/** 끝난 고객에게 하려던 것을 합쳐, 못 들어간 것과 못 뺀 것으로. */
function leftOver(lost: readonly Pending[]): { left: CartLine[]; kept: string[] } {
  const net = new Map<string, CartLine>();
  for (const { change } of lost) if (change) net.set(change.line.key, { ...change.line, quantity: (net.get(change.line.key)?.quantity ?? 0) + change.planned });
  const all = [...net.values()];
  return { left: all.filter((l) => l.quantity > 0), kept: all.filter((l) => l.quantity < 0).map((l) => l.name) };
}

const sameLine = (a: CartLine, b: CartLine) => a.key === b.key && a.productId === b.productId && a.quantity === b.quantity && a.price === b.price && a.name === b.name && a.category === b.category;
/** 물품과 수량, 생명사랑, 비고가 같은지(차례와 점수는 보지 않는다). */
const sameContent = (a: Seen, b: Seen) =>
  a.lifelove === b.lifelove && a.note === b.note && a.lines.length === b.lines.length && a.lines.every((l) => b.lines.some((x) => x.key === l.key && x.quantity === l.quantity));
const samePresence = (a: Presence, b: Presence) => a.device.id === b.device.id && a.user.id === b.user.id && a.user.name === b.user.name && a.device.name === b.device.name;
const sameList = <T>(a: readonly T[], b: readonly T[], same: (x: T, y: T) => boolean) => a.length === b.length && a.every((x, i) => same(x, b[i]!));
/** 달라지지 않은 것은 앞의 것을 그대로 써서, 다른 고객이 바뀔 때 화면이 다시 움직이거나 그려지지 않게 한다. */
function reuse(prev: CounterVisitor | undefined, now: CounterVisitor): CounterVisitor {
  if (!prev) return now;
  if (sameList(prev.lines, now.lines, sameLine)) now.lines = prev.lines;
  if (sameList(prev.categories, now.categories, Object.is)) now.categories = prev.categories;
  if (sameList(prev.others, now.others, samePresence)) now.others = prev.others;
  if (prev.info !== now.info && JSON.stringify(prev.info) === JSON.stringify(now.info)) now.info = prev.info;
  return (Object.keys(now) as (keyof CounterVisitor)[]).every((k) => Object.is(prev[k], now[k])) ? prev : now;
}

/** 중계가 붙잡고 놓지 않는 요청을 끝없이 기다리지 않는다. 늦게 온 답은 번호가 달라 버려진다. */
function within<T>(p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => (t = setTimeout(() => no(Object.assign(new Error("답이 오지 않아요."), { status: 0, code: "TIMEOUT" })), TIMEOUT_MS)))]).finally(() => clearTimeout(t));
}
