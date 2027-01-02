import type { Product, ProvisionStatus } from "../api/provision";
import type { CartLine } from "../features/provision/cart";
import type { CounterReply, Person, ServerVisitor } from "../features/provision/counterSync";
import { categorySlots } from "../lib/category";
import type { Handler } from "./fetchMock";

/**
 * 창구 함께 보기 서버의 흉내(server/src/counter-store.ts의 규칙 가운데 화면에 필요한 것만). 가짜 데이터만.
 * 진짜 서버와 화면이 맞는지는 server/test/counter-slow.test.ts가 본다.
 */
type Op = { opId: string; type: string; visitorId?: number; [k: string]: unknown };
type Reply = { status?: number; body?: unknown };
const slotsOf = (v: ServerVisitor) => categorySlots(v.categories, v.lines.map((l) => l.category));
export const LEE: Person = { id: 9, name: "이담당" };

export class FakeCounter {
  day = "2026-12-23";
  visitors: ServerVisitor[] = [];
  ended: NonNullable<CounterReply["ended"]> = [];
  /** 다른 PC에서 지금 연 고객. */
  presence: CounterReply["presence"] = [];
  products: Product[] = [];
  /** 받은 변경(차례로). */
  readonly ops: Op[] = [];
  /** 요청마다 먼저 부른다. 늦추거나(기다림) 끊을(던짐) 때. */
  before: (what: "look" | "send" | "record") => Promise<void> | void = () => {};
  private rev = 0;
  private seq = 0;
  private readonly done = new Map<string, object>();
  private readonly removed = new Map<string, CartLine>();

  constructor(
    private readonly infoOf: (customerId: number) => Promise<ProvisionStatus | null> | ProvisionStatus | null,
    readonly me: Person = { id: 1, name: "김관리" },
  ) {}

  tag = () => JSON.stringify(this.products);

  private async state(known: string | null): Promise<CounterReply> {
    for (const v of this.visitors) {
      v.info = await this.infoOf(v.customerId);
      // 담은 줄은 늘 지금 상품의 이름·분류·점수로 준다. 지워졌으면 번호만 비운다.
      v.lines = v.lines.map((l) => {
        const p = this.products.find((x) => `p${x.id}` === l.key);
        return p ? { ...l, name: p.name, category: p.category, price: p.price } : { ...l, productId: null };
      });
      v.categories = slotsOf(v);
    }
    const now = structuredClone({ visitors: this.visitors, ended: this.ended });
    const seen = JSON.stringify([this.day, now]);
    const head = { day: this.day, rev: this.rev, seen, products: this.tag(), presence: structuredClone(this.presence) };
    return seen === known ? head : { ...head, ...now };
  }

  /** 다른 PC(기본은 이담당)나 이 PC가 변경을 보낸 것처럼. */
  apply(ops: Omit<Op, "opId">[] | Op[], by: Person = LEE): object[] {
    return ops.map((raw) => {
      const op: Op = "opId" in raw ? (raw as Op) : ({ ...raw, opId: `other-${++this.seq}` } as Op);
      const before = this.done.get(op.opId);
      if (before) return { opId: op.opId, ...before, status: "duplicate" };
      const r = this.run(op, by) as { status: string };
      if (r.status === "applied") {
        this.rev++;
        this.done.set(op.opId, r);
      }
      return { opId: op.opId, ...r };
    });
  }
  private run(op: Op, by: Person): object {
    if (op.type === "add_visitor") {
      if (op.day !== undefined && op.day !== this.day) return { status: "refused", code: "DAY_CHANGED", message: "날이 바뀌어 대기에 넣지 않았어요. 드릴 고객은 다시 넣어 주세요." };
      const there = this.visitors.find((v) => v.customerId === op.customerId);
      if (there) return { status: "applied", visitorId: there.id, existed: true };
      const id = ++this.seq;
      this.visitors.push({ id, customerId: op.customerId as number, version: 0, lifelove: op.lifelove === true, note: "", addedBy: by, addedAt: "2026-12-23T03:00:00.000Z", info: null, lines: [], categories: [] });
      return { status: "applied", visitorId: id };
    }
    const v = this.visitors.find((x) => x.id === op.visitorId);
    if (!v) {
      const e = this.ended.find((x) => x.visitorId === op.visitorId);
      return e ? { status: "gone", visitorId: op.visitorId, reason: e.state, by: e.by, at: e.at } : { status: "gone", visitorId: op.visitorId, reason: "missing" };
    }
    const at = `${v.id}:${op.key as string}`;
    const l = v.lines.find((x) => x.key === op.key);
    const qty = (line: CartLine, quantity: number) => {
      const delta = quantity - line.quantity;
      line.quantity = quantity;
      if (quantity <= 0) {
        this.removed.set(`${v.id}:${line.key}`, line);
        v.lines = v.lines.filter((x) => x !== line);
      }
      v.categories = slotsOf(v);
      v.version++;
      return { status: "applied", key: line.key, delta };
    };
    const gone = { status: "refused", code: "LINE_GONE", message: "그사이 다른 자리에서 뺀 물품이에요." };
    switch (op.type) {
      case "remove_visitor":
        if (op.version !== undefined && op.version !== v.version) return { status: "conflict", version: v.version };
        this.end(v.id, "removed", by);
        return { status: "applied" };
      case "set_lifelove":
        v.lifelove = op.value as boolean;
        v.version++;
        return { status: "applied" };
      case "set_note":
        if (op.from !== v.note) return { status: "conflict", note: v.note };
        v.note = op.note as string;
        v.version++;
        return { status: "applied" };
      case "add_line": {
        const p = this.products.find((x) => x.id === op.productId);
        if (!p) return { status: "refused", code: "PRODUCT_GONE", message: "지워진 상품이라 담을 수 없어요." };
        let line = v.lines.find((x) => x.productId === p.id);
        if (!line) v.lines.push((line = { key: `p${p.id}`, productId: p.id, name: p.name, category: p.category, price: p.price, quantity: 0 }));
        return qty(line, line.quantity + (op.delta as number));
      }
      case "change_qty":
        return l ? qty(l, Math.max(0, l.quantity + (op.delta as number))) : gone;
      case "remove_line":
        return l ? qty(l, 0) : gone;
      case "restore_line": {
        if (l) return qty(l, l.quantity + (op.quantity as number));
        const was = this.removed.get(at);
        if (!was) return gone;
        const line = { ...was, quantity: 0 };
        v.lines.push(line);
        return qty(line, op.quantity as number);
      }
    }
    throw new Error(`모르는 변경: ${op.type}`);
  }
  /** 고객을 끝낸다(기록했거나 뺌). */
  end(id: number, state: "recorded" | "removed", by: Person = LEE) {
    const v = this.visitors.find((x) => x.id === id)!;
    const recorded = state === "recorded";
    this.visitors = this.visitors.filter((x) => x !== v);
    this.ended.unshift({
      visitorId: id,
      state,
      by,
      at: "2026-12-23T03:00:00.000Z",
      provisionId: recorded ? 100 : null,
      total: recorded ? v.lines.reduce((n, l) => n + l.price * l.quantity, 0) : null,
      count: recorded ? v.lines.reduce((n, l) => n + l.quantity, 0) : null,
    });
    this.rev++;
  }
  /** 자정을 넘긴다: 빈 대기로 시작하고 어제 변경 번호도 없다. */
  nextDay(day: string) {
    this.day = day;
    this.visitors = [];
    this.ended = [];
    this.done.clear();
  }
  /** 이미 대기에 있던 고객. */
  wait(customerId: number, lines: [Product, number][] = [], over: Partial<ServerVisitor> = {}): number {
    const [r] = this.apply([{ type: "add_visitor", customerId }]) as { visitorId: number }[];
    const v = this.visitors.find((x) => x.id === r!.visitorId)!;
    v.lines = lines.map(([p, quantity]) => ({ key: `p${p.id}`, productId: p.id, name: p.name, category: p.category, price: p.price, quantity }));
    Object.assign(v, over);
    return v.id;
  }
  cart = (customerId: number) => this.visitors.find((v) => v.customerId === customerId)?.lines.map((l) => [l.name, l.quantity]);

  /** 기록할 때 서버가 창구 쪽에서 보는 것: 이미 끝났으면, 본 판과 다르면 거절. 되면 대기를 끝낸다. */
  record(init: RequestInit | undefined, extra?: () => Reply | undefined): Reply {
    const body = JSON.parse(String(init?.body)) as { requestId: string; note: string; items: { productId: number; quantity: number }[]; counter: { visitorId: number; version: number } };
    const before = this.recorded.get(body.requestId);
    if (before) return { status: 200, body: { provision: before } };
    const v = this.visitors.find((x) => x.id === body.counter.visitorId);
    if (!v) {
      const e = this.ended.find((x) => x.visitorId === body.counter.visitorId);
      return { status: 409, body: { error: "ALREADY_HANDLED", message: "이미 끝난 고객이에요.", details: { visitorId: body.counter.visitorId, ...(e ? { reason: e.state, by: e.by, at: e.at } : { reason: "missing" }) } } };
    }
    if (v.version !== body.counter.version) {
      const { id, version, lifelove, note, lines } = v;
      return { status: 409, body: { error: "CART_CHANGED", message: "그사이 담은 내용이 바뀌었어요. 확인하고 다시 기록해 주세요.", details: { reason: "version", visitor: structuredClone({ id, version, lifelove, note, lines }) } } };
    }
    const no = extra?.();
    if (no) return no;
    const total = v.lines.reduce((n, l) => n + l.price * l.quantity, 0);
    const provision = { id: this.recorded.size + 1, total, note: body.note };
    this.recorded.set(body.requestId, provision);
    this.end(v.id, "recorded", this.me);
    return { status: 201, body: { provision } };
  }
  readonly recorded = new Map<string, object>();

  routes(): Record<string, Handler> {
    return {
      "GET /api/counter*": async (_init, url) => {
        await this.before("look");
        return { body: await this.state(new URL(url, "http://x").searchParams.get("seen")) };
      },
      "POST /api/counter/ops": async (init) => {
        const { ops } = JSON.parse(String(init?.body)) as { ops: Op[] };
        await this.before("send");
        this.ops.push(...ops);
        const results = this.apply(ops, this.me);
        return { body: { results, ...(await this.state(null)) } };
      },
      "POST /api/provisions": async (init) => {
        await this.before("record");
        return this.record(init);
      },
      "GET /api/products/catalog*": (_init, url) => {
        const tag = this.tag();
        return { body: new URL(url, "http://x").searchParams.get("tag") === tag ? { tag } : { tag, products: structuredClone(this.products) } };
      },
    };
  }
}
