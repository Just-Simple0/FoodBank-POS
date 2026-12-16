import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
  useCategoryPolicies,
  useCreateProvision,
  useProvisionStatus,
  type Confirm,
  type CustomerHit,
  type Product,
} from "../../api/provision";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDay, formatMonthDay, formatPhone, todayKst } from "../../lib/format";
import { categoryViolations, formatPoints, POINT_LIMIT, violationText, type Violation } from "../../lib/points";
import { uuid } from "../../lib/uuid";
import { CartTable } from "./CartTable";
import { cartCount, cartReducer, cartTotal, emptyCart, type Cart, type CartAction } from "./cart";
import { CustomerSearch, type CustomerSearchHandle } from "./CustomerSearch";
import { draftKey, loadDraft, saveDraft } from "./draft";
import { PointsMeter } from "./PointsMeter";
import { ProductEntry, type ProductEntryHandle } from "./ProductEntry";
import { useCartShortcuts } from "./useCartShortcuts";
import { Warnings, type ServerWarnings } from "./Warnings";

interface Visitor {
  customerId: number;
  cart: Cart;
  lifelove: boolean;
}
interface Queue {
  visitors: Visitor[];
  active: number | null;
}
type QueueAction =
  | { type: "add"; customerId: number }
  | { type: "select"; customerId: number }
  | { type: "remove"; customerId: number }
  | { type: "cart"; customerId: number; action: CartAction }
  | { type: "lifelove"; customerId: number; value: boolean };

function queueReducer(q: Queue, a: QueueAction): Queue {
  switch (a.type) {
    case "add":
      if (q.visitors.some((v) => v.customerId === a.customerId)) return { ...q, active: a.customerId };
      return { visitors: [...q.visitors, { customerId: a.customerId, cart: emptyCart(), lifelove: false }], active: a.customerId };
    case "select":
      return { ...q, active: a.customerId };
    case "remove": {
      const i = q.visitors.findIndex((v) => v.customerId === a.customerId);
      if (i < 0) return q;
      const visitors = q.visitors.filter((v) => v.customerId !== a.customerId);
      // 지금 보던 손님을 빼면 그다음(없으면 앞) 손님으로.
      const next = q.active === a.customerId ? (visitors[i] ?? visitors[i - 1])?.customerId ?? null : q.active;
      return { visitors, active: next };
    }
    case "cart":
      return {
        ...q,
        visitors: q.visitors.map((v) => (v.customerId === a.customerId ? { ...v, cart: cartReducer(v.cart, a.action) } : v)),
      };
    case "lifelove":
      return { ...q, visitors: q.visitors.map((v) => (v.customerId === a.customerId ? { ...v, lifelove: a.value } : v)) };
  }
}

function initQueue(key: string): Queue {
  const d = loadDraft(key, key.slice(key.lastIndexOf(":") + 1));
  if (!d) return { visitors: [], active: null };
  const visitors = d.visitors.map((v) => ({ customerId: v.customerId, lifelove: v.lifelove, cart: emptyCart(v.lines) }));
  const active = visitors.some((v) => v.customerId === d.active) ? d.active : (visitors[0]?.customerId ?? null);
  return { visitors, active };
}

export function ProvideTab() {
  const me = useActiveMe();
  const key = draftKey(me.user.id, me.device.id, todayKst());
  const [queue, dispatch] = useReducer(queueReducer, key, initQueue);
  const searchRef = useRef<CustomerSearchHandle>(null);
  const entryRef = useRef<ProductEntryHandle>(null);

  useEffect(() => {
    saveDraft(key, {
      v: 1,
      active: queue.active,
      visitors: queue.visitors.map((v) => ({ customerId: v.customerId, lifelove: v.lifelove, lines: v.cart.lines })),
    });
  }, [key, queue]);

  const active = queue.visitors.find((v) => v.customerId === queue.active) ?? null;

  function addVisitor(c: CustomerHit) {
    dispatch({ type: "add", customerId: c.id });
    requestAnimationFrame(() => entryRef.current?.focus());
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start">
      <section aria-labelledby="queue-title" className="rounded-panel border border-line bg-paper p-4 lg:sticky lg:top-6">
        <h2 id="queue-title" className="text-[17px] font-bold">
          대기 중인 손님
          <span className="num ml-1.5 text-ink-soft">{queue.visitors.length}</span>
        </h2>
        <div className="mt-3">
          <CustomerSearch ref={searchRef} onPick={addVisitor} buttonLabel="추가" />
        </div>
        {queue.visitors.length > 0 ? (
          <ul className="mt-3 grid gap-1">
            {queue.visitors.map((v) => (
              <QueueItem
                key={v.customerId}
                visitor={v}
                selected={v.customerId === queue.active}
                onSelect={() => dispatch({ type: "select", customerId: v.customerId })}
                onRemove={() => dispatch({ type: "remove", customerId: v.customerId })}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-ink-soft">손님 이름을 찾아 넣으면 손님마다 따로 담을 수 있어요.</p>
        )}
      </section>

      {active ? (
        <VisitorPanel
          key={active.customerId}
          visitor={active}
          entryRef={entryRef}
          dispatchCart={(action) => dispatch({ type: "cart", customerId: active.customerId, action })}
          setLifelove={(value) => dispatch({ type: "lifelove", customerId: active.customerId, value })}
          onDone={() => {
            dispatch({ type: "remove", customerId: active.customerId });
            requestAnimationFrame(() => searchRef.current?.focus());
          }}
        />
      ) : (
        <div className="rounded-panel border border-dashed border-line bg-paper/60 px-6 py-16 text-center text-ink-soft">
          왼쪽에서 손님을 찾아 넣으세요.
        </div>
      )}
    </div>
  );
}

function QueueItem({
  visitor,
  selected,
  onSelect,
  onRemove,
}: {
  visitor: Visitor;
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const status = useProvisionStatus(visitor.customerId);
  const [confirm, setConfirm] = useState(false);
  const name = status.data?.customer.name ?? (status.isError ? "찾을 수 없는 고객" : "불러오는 중…");
  const count = cartCount(visitor.cart.lines);
  return (
    <li
      className={cn(
        "group flex items-center rounded-ctl transition-colors duration-150 ease-out",
        selected ? "bg-leaf-soft" : "hover:bg-husk",
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        className="flex min-w-0 flex-1 flex-col items-start px-3 py-2 text-left"
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className={cn("truncate font-semibold", selected && "text-leaf-strong")}>{name}</span>
          {status.data?.visitedThisMonth && (
            <span className="shrink-0 rounded-full bg-danger-soft px-1.5 text-xs font-semibold text-danger-strong">이번 달 받음</span>
          )}
        </span>
        <span className="num text-[13px] text-ink-soft">
          {status.data ? formatDay(status.data.customer.birth) : ""}
          {count > 0 && ` · ${count}개 ${formatPoints(cartTotal(visitor.cart.lines))}점`}
        </span>
      </button>
      <Button
        size="sm"
        variant="ghost"
        className="mr-1 w-8 px-0"
        aria-label={`${status.data?.customer.name ?? "손님"} 대기에서 빼기`}
        onClick={() => (visitor.cart.lines.length ? setConfirm(true) : onRemove())}
      >
        <span aria-hidden className="text-lg leading-none">
          ×
        </span>
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="대기에서 뺄까요?"
        description={`${status.data?.customer.name ?? "이 손님"}님에게 담아 둔 ${count}개가 함께 지워져요.`}
        confirmLabel="빼기"
        destructive
        onConfirm={onRemove}
      />
    </li>
  );
}

function VisitorPanel({
  visitor,
  entryRef,
  dispatchCart,
  setLifelove,
  onDone,
}: {
  visitor: Visitor;
  entryRef: React.RefObject<ProductEntryHandle | null>;
  dispatchCart: (a: CartAction) => void;
  setLifelove: (v: boolean) => void;
  onDone: () => void;
}) {
  const status = useProvisionStatus(visitor.customerId);
  const policies = useCategoryPolicies();
  const create = useCreateProvision();
  const [warn, setWarn] = useState<ServerWarnings | null>(null);
  const request = useRef<{ id: string; sig: string } | null>(null);

  const lines = visitor.cart.lines;
  const total = cartTotal(lines);
  const violations: Violation[] = useMemo(() => categoryViolations(lines, policies.data ?? []), [lines, policies.data]);
  const s = status.data;

  const blocked = !s
    ? status.isError
      ? "고객 정보를 불러오지 못했어요."
      : "고객 정보를 불러오는 중이에요."
    : s.customer.status !== "지원"
      ? `지원 중인 고객이 아니에요(${s.customer.status}).`
      : s.visitedThisMonth
        ? "이번 달에 이미 받아 간 고객이에요."
        : lines.length === 0
          ? "담은 물건이 없어요."
          : total > POINT_LIMIT
            ? `합계가 ${POINT_LIMIT}점을 넘어요. 물건을 빼세요.`
            : lines.some((l) => l.productId === null)
              ? "지워진 상품이 있어요. 빼고 다시 담으세요."
              : null;

  async function send(confirm: Confirm) {
    const items = lines.map((l) => ({ productId: l.productId!, quantity: l.quantity }));
    // 같은 내용을 다시 보내면(응답을 못 받음 등) 같은 요청 번호를 써서 두 번 기록되지 않게.
    const sig = JSON.stringify([items, visitor.lifelove]);
    if (!request.current || request.current.sig !== sig) request.current = { id: uuid(), sig };
    const p = await create.mutateAsync({
      requestId: request.current.id,
      customerId: visitor.customerId,
      items,
      lifelove: visitor.lifelove,
      confirm,
    });
    request.current = null;
    toastSuccess(`${s?.customer.name ?? "손님"}님 제공을 기록했어요(${formatPoints(p.total)}점).`);
    onDone();
  }

  async function submit() {
    if (blocked || create.isPending) return;
    try {
      await send({});
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
        setWarn(err.details as unknown as ServerWarnings);
        return;
      }
      toastError(err);
    }
  }

  useCartShortcuts({
    undo: () => dispatchCart({ type: "undo" }),
    redo: () => dispatchCart({ type: "redo" }),
    submit: () => void submit(),
  });

  function add(p: Product, quantity: number) {
    dispatchCart({ type: "add", line: { productId: p.id, name: p.name, category: p.category, price: p.price }, quantity });
  }

  return (
    <section aria-label="담기" className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h2 className="truncate text-[22px] leading-tight font-bold">{s?.customer.name ?? "…"}</h2>
          {s && (
            <p className="num mt-1 text-ink-soft">
              {formatDay(s.customer.birth)}
              {s.customer.gender && ` · ${s.customer.gender}`} · {formatPhone(s.customer.phone)}
              {s.customer.region1 && ` · ${s.customer.region1}`}
            </p>
          )}
        </div>
        {s?.lastProvision && (
          <p className="num text-sm text-ink-soft">
            지난 제공 {formatDateTime(s.lastProvision.providedAt)} · {formatPoints(s.lastProvision.total)}점
          </p>
        )}
      </div>
      {s?.customer.note && <p className="mt-3 rounded-ctl bg-husk px-3 py-2 text-sm whitespace-pre-line">{s.customer.note}</p>}
      {s?.visitedThisMonth && (
        <p role="alert" className="mt-3 rounded-ctl bg-danger-soft px-3 py-2 font-medium text-danger-strong">
          이번 달 {formatMonthDay(s.visitedThisMonth)}에 이미 받아 갔어요. 한 달에 한 번만 제공할 수 있어요.
        </p>
      )}

      <div className="mt-5">
        <ProductEntry ref={entryRef} onAdd={add} />
      </div>

      <div className="mt-4 flex items-center justify-between gap-2">
        <h3 className="text-[15px] font-bold">
          담은 물건 <span className="num font-semibold text-ink-soft">{cartCount(lines)}개</span>
        </h3>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => dispatchCart({ type: "undo" })} disabled={!visitor.cart.past.length}>
            되돌리기
          </Button>
          <Button size="sm" variant="ghost" onClick={() => dispatchCart({ type: "redo" })} disabled={!visitor.cart.future.length}>
            다시 하기
          </Button>
          <Button size="sm" variant="ghost" onClick={() => dispatchCart({ type: "clear" })} disabled={!lines.length}>
            모두 비우기
          </Button>
        </div>
      </div>
      <div className="mt-2">
        <CartTable lines={lines} dispatch={dispatchCart} />
      </div>

      <div className="sticky bottom-0 z-10 -mx-5 mt-6 border-t border-line bg-rice/95 px-5 pt-4 pb-5 backdrop-blur md:-mx-10 md:px-10">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <div className="min-w-0">
            <PointsMeter total={total} />
            {violations.length > 0 && (
              <ul aria-label="분류 한도를 넘은 것" className="mt-3 flex flex-wrap gap-1.5">
                {violations.map((v) => (
                  <li key={`${v.category}:${v.mode === "price" ? v.price : ""}`} className="rounded-full bg-grain px-2.5 py-0.5 text-[13px] font-semibold text-grain-ink">
                    {violationText(v)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-col items-stretch gap-2 md:items-end">
            <label className="flex cursor-pointer items-center gap-2 font-semibold select-none">
              <input
                type="checkbox"
                name="lifelove"
                className="size-4.5 accent-leaf"
                checked={visitor.lifelove}
                onChange={(e) => setLifelove(e.target.checked)}
              />
              생명사랑
              {s?.lifeloveThisQuarter && (
                <span className="text-sm font-medium text-grain-ink">이번 분기에 이미 받음</span>
              )}
            </label>
            <Button variant="primary" className="h-12 px-6 text-base" onClick={() => void submit()} pending={create.isPending} disabled={!!blocked}>
              제공 기록하기
              <kbd className="hidden rounded border border-white/30 px-1 text-xs font-medium md:inline">Ctrl+Enter</kbd>
            </Button>
            {blocked && lines.length > 0 && <p className="text-sm font-medium text-ink-soft md:text-right">{blocked}</p>}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={warn !== null}
        onOpenChange={(o) => !o && setWarn(null)}
        title="이대로 기록할까요?"
        description={warn ? <Warnings w={warn} /> : ""}
        confirmLabel="확인하고 기록"
        onConfirm={() => send({ categoryLimits: true, lifeloveRepeat: true })}
      />
    </section>
  );
}

