import type { Confirm, Provision } from "../../api/provision";
import { cartTotal, type CartLine } from "./cart";
import { needsDoor, type CounterSync, type CounterVisitor, type Gone, type RecordBody, type Seen, type ServerVisitor } from "./counterSync";
import type { ServerWarnings } from "./limits";

/** 기록이 어떻게 끝났는지. 묻거나 못 한 까닭은 job(RecordJob)에도 남아 그 고객을 열면 보인다. */
export type RecordOutcome =
  | { type: "recorded"; provision: Pick<Provision, "total">; name: string; /** 먼저 보낸 것이 이미 기록돼 있어 고친 비고는 들어가지 않았다. */ noteLost: boolean }
  /** 확인받을 것이 생겼다. */
  | { type: "asked" }
  /** 다른 자리에서 이미 끝냈다. */
  | { type: "handled" }
  /** 지금은 보낼 수 없다. 아무것도 기록되지 않았다. */
  | { type: "offline" }
  /** 세션이 끝났거나 다른 직원이 들어와 서버가 받지 않았다. unsure: 앞서 답을 못 받은 기록이 됐는지는 아직 모른다. */
  | { type: "door"; unsure: boolean }
  /** 보냈지만 답을 못 받았다. 기록됐을 수도 있다. */
  | { type: "unanswered"; err: unknown }
  /** 비고를 남이 먼저 고쳤다. */
  | { type: "note" }
  | { type: "error"; err: unknown }
  /** 이미 보내는 중. */
  | { type: "busy" };

const sameQuantities = (a: readonly { id: number | string | null; quantity: number }[], b: readonly { id: number | string | null; quantity: number }[]) => {
  const m = new Map(a.map((x) => [x.id, x.quantity]));
  return a.length === b.length && b.every((x) => m.get(x.id) === x.quantity);
};
/** 담은 것과 생명사랑이 같은지(차례는 보지 않는다). 점수가 바뀐 것도 다른 것이다. */
const sameCart = (a: Pick<Seen, "lines" | "lifelove">, b: Pick<Seen, "lines" | "lifelove">) =>
  a.lifelove === b.lifelove && sameQuantities(a.lines.map(byKey), b.lines.map(byKey)) && cartTotal(a.lines) === cartTotal(b.lines);
const byKey = (l: CartLine) => ({ id: l.key, quantity: l.quantity });
const byProduct = (i: { productId: number | null; quantity: number }) => ({ id: i.productId, quantity: i.quantity });
/** 같은 물품을 다시 보내는 것인지. 비고는 보지 않는다: 답을 못 받은 사이 비고만 고쳐 다시 보내도 같은 제공이다. */
export const sameItems = (b: RecordBody, v: Pick<CounterVisitor, "lines" | "lifelove">) => b.lifelove === v.lifelove && sameQuantities(b.items.map(byProduct), v.lines.map(byProduct));

const failure = (err: unknown) => err as { status?: number; code?: string; details?: Record<string, unknown> } | null;

/**
 * 한 고객의 제공을 기록한다. 누른 뒤 다른 고객으로 옮겨도 이 안에서 끝까지 간다(기록하는 동안 이 고객에게는 담지 못한다).
 * 1. 이 고객에게 한 것이 모두 서버에 간 뒤에. 2. 그사이 남이 바꾼 것이 없으면. 3. 본 판과 합계를 함께 보내 서버도 한 번 더 견준다.
 * 같은 물품을 다시 보낼 때는 같은 요청 번호를 써서, 답을 못 받은 기록이 두 번 되지 않는다.
 */
export async function recordVisitor(
  sync: CounterSync,
  key: number,
  opts: { confirm: Confirm; post: (body: RecordBody) => Promise<Pick<Provision, "total" | "note">>; newId?: () => string },
): Promise<RecordOutcome> {
  const seen = sync.visitor(key);
  const before = sync.job(key);
  if (!seen) return { type: "handled" };
  if (before.sending) return { type: "busy" };
  const clash = sync.snapshot().noteClash.get(key)?.n;
  sync.setJob(key, { sending: true });

  const went = await sync.flush(key);
  const v = sync.visitor(key);
  if (went === "gone" || !v) return { type: "handled" };
  if (went === "off") {
    sync.setJob(key, { sending: false });
    return sync.atDoor ? { type: "door", unsure: before.unanswered } : { type: "offline" };
  }
  const again = sync.vanished(key) && before.unanswered && before.body;
  if (!again) {
    if (sync.snapshot().noteClash.get(key)?.n !== clash) {
      sync.setJob(key, { sending: false });
      return { type: "note" };
    }
    if (!sameCart(seen, v) || seen.note !== v.note) {
      sync.setJob(key, { sending: false, ask: { kind: "changed", seen } });
      return { type: "asked" };
    }
  }
  const body: RecordBody = again || {
    requestId: before.body && sameItems(before.body, v) ? before.body.requestId : (opts.newId ?? (() => crypto.randomUUID()))(),
    customerId: v.customerId,
    items: v.lines.map((l) => ({ productId: l.productId!, quantity: l.quantity })),
    lifelove: v.lifelove,
    note: v.note,
    counter: { visitorId: v.id!, version: v.version, total: cartTotal(v.lines), by: sync.me.id },
    confirm: opts.confirm,
  };
  sync.setJob(key, { body });
  const name = v.info?.customer.name ?? "고객";

  try {
    const p = await opts.post(body);
    sync.finish(key);
    return { type: "recorded", provision: p, name, noteLost: p.note !== undefined && p.note !== v.note };
  } catch (err) {
    const e = failure(err);
    const status = e?.status ?? 0;
    if (status === 0 || status >= 500) {
      sync.setJob(key, { sending: false, unanswered: true });
      return { type: "unanswered", err };
    }
    switch (e?.code) {
      case "ALREADY_HANDLED":
        sync.handled(key, e.details as unknown as Gone);
        return { type: "handled" };
      case "CART_CHANGED": {
        const now = e.details!.visitor as Pick<ServerVisitor, "id" | "version" | "lifelove" | "note" | "lines">;
        sync.patch(now.id, now);
        sync.setJob(key, { sending: false, unanswered: false, ask: { kind: "changed", seen } });
        return { type: "asked" };
      }
      case "CONFIRM_REQUIRED":
        sync.setJob(key, {
          sending: false,
          unanswered: false,
          // 확인하고 보냈는데도 다시 물으면, 그사이 분류 정책이 바뀌어 경고가 달라진 것이다.
          ask: { kind: "limits", w: e.details as unknown as ServerWarnings, cart: cartSig(v), changed: opts.confirm.categoryLimits !== undefined },
        });
        return { type: "asked" };
      // 처음 보낸 것이 기록됐다가 다른 자리에서 지워졌다. 다시 보내도 같은 답만 오므로 다음에는 새 번호로.
      case "REQUEST_DELETED":
        sync.setJob(key, { sending: false, unanswered: false, ask: null, body: null });
        return { type: "error", err };
      default:
        // 직원이나 PC를 다시 확인해야 하는 답이면 앞의 기록이 됐는지는 아직 모른다. 그 밖에는 서버가 먼저 찾아봤으니 되지 않은 것이다.
        sync.setJob(key, { sending: false, ask: null, unanswered: before.unanswered && (status === 401 || status === 403 || e?.code === "OTHER_STAFF") });
        return needsDoor(err) ? { type: "door", unsure: before.unanswered } : { type: "error", err };
    }
  }
}

/** 경고에 걸리는 내용(담은 물품·생명사랑). 비고는 띠가 떠 있는 동안에도 적을 수 있다. */
export const cartSig = (v: Pick<CounterVisitor, "lines" | "lifelove">) => JSON.stringify([v.lines.map((l) => [l.key, l.quantity]), v.lifelove]);
