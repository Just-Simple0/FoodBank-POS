import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
  fetchProvisionStatus,
  normalizeNote,
  provisionStatusKey,
  useCategoryPolicies,
  useCreateProvision,
  useProvisionStatus,
  type Confirm,
  type CustomerHit,
  type Product,
  type ProvisionStatus,
} from "../../api/provision";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDay, formatMonthDay, formatPhone, todayKst } from "../../lib/format";
import { categoryViolations, formatPoints, POINT_LIMIT, violationText, type Violation } from "../../lib/points";
import { CartTable } from "./CartTable";
import { cartCount, cartReducer, cartTotal, emptyCart, type Cart, type CartAction } from "./cart";
import { CustomerSearch, type CustomerSearchHandle } from "./CustomerSearch";
import { draftKey, loadDraft, saveDraft } from "./draft";
import { NoteField } from "./NoteField";
import { PointsMeter } from "./PointsMeter";
import { ProductEntry, type ProductEntryHandle } from "./ProductEntry";
import { useCartShortcuts } from "./useCartShortcuts";
import { CONFIRM_CHANGED, Warnings, type ServerWarnings } from "./Warnings";

interface Visitor {
  customerId: number;
  cart: Cart;
  lifelove: boolean;
  /** 이번 제공 비고(비워도 된다). */
  note: string;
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
  | { type: "lifelove"; customerId: number; value: boolean }
  | { type: "note"; customerId: number; value: string };

function queueReducer(q: Queue, a: QueueAction): Queue {
  switch (a.type) {
    case "add":
      if (q.visitors.some((v) => v.customerId === a.customerId)) return { ...q, active: a.customerId };
      return { visitors: [...q.visitors, { customerId: a.customerId, cart: emptyCart(), lifelove: false, note: "" }], active: a.customerId };
    case "select":
      return { ...q, active: a.customerId };
    case "remove": {
      const i = q.visitors.findIndex((v) => v.customerId === a.customerId);
      if (i < 0) return q;
      const visitors = q.visitors.filter((v) => v.customerId !== a.customerId);
      // 지금 보던 고객을 빼면 그다음(없으면 앞) 고객으로.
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
    case "note":
      return { ...q, visitors: q.visitors.map((v) => (v.customerId === a.customerId ? { ...v, note: a.value } : v)) };
  }
}

const BUSY = "바코드를 찾거나 기록하는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.";

function initQueue(key: string): Queue {
  const d = loadDraft(key, key.slice(key.lastIndexOf(":") + 1));
  if (!d) return { visitors: [], active: null };
  const visitors = d.visitors.map((v) => ({ customerId: v.customerId, lifelove: v.lifelove, note: v.note, cart: emptyCart(v.lines) }));
  const active = visitors.some((v) => v.customerId === d.active) ? d.active : (visitors[0]?.customerId ?? null);
  return { visitors, active };
}

export function ProvideTab() {
  const me = useActiveMe();
  // 임시 저장은 화면을 연 날의 것이다. 자정을 넘겨도 다음 날 칸에 옮겨 적지 않는다(다음 날 열면 지워진다).
  const [day] = useState(todayKst);
  const key = draftKey(me.user.id, me.device.id, day);
  const [queue, dispatch] = useReducer(queueReducer, key, initQueue);
  const searchRef = useRef<CustomerSearchHandle>(null);
  const entryRef = useRef<ProductEntryHandle>(null);
  const qc = useQueryClient();
  // 담는 칸이 바코드를 찾거나 기록을 보내는 중이면 고객을 바꾸지 못하게 한다(바꾸면 그 일이 끊긴다).
  const [panelBusy, setPanelBusy] = useState(false);
  // 고객 확인을 기다리는 사이에 바코드 조회가 시작될 수 있으니, 바꾸기 직전에는 이 값을 다시 본다.
  const panelBusyRef = useRef(false);
  const onPanelBusy = useCallback((busy: boolean) => {
    panelBusyRef.current = busy;
    setPanelBusy(busy);
  }, []);

  useEffect(() => {
    saveDraft(key, {
      v: 1,
      active: queue.active,
      visitors: queue.visitors.map((v) => ({ customerId: v.customerId, lifelove: v.lifelove, note: v.note, lines: v.cart.lines })),
    });
  }, [key, queue]);

  const active = queue.visitors.find((v) => v.customerId === queue.active) ?? null;

  const focusEntry = () => entryRef.current?.focus();
  // 대기를 바꾼 뒤(넣기·고르기·끝내기) 초점은 바뀐 화면이 그려진 다음에 옮긴다.
  // 다음 프레임에 옮기면 느린 PC에서 화면이 아직 안 그려져 초점이 그대로 남을 수 있다.
  const afterQueue = useRef<(() => void) | null>(null);
  const focusAfterQueue = (run: () => void) => {
    afterQueue.current = run;
  };
  useEffect(() => {
    const run = afterQueue.current;
    afterQueue.current = null;
    run?.();
  }, [queue]);

  /** 대기에 넣기. 이번 달에 이미 받아 간 고객은 넣지 않고 까닭을 돌려준다(찾기 칸에 뜬다). */
  async function addVisitor(c: CustomerHit, isCurrent: () => boolean): Promise<string | void> {
    if (panelBusyRef.current) return BUSY;
    if (!queue.visitors.some((v) => v.customerId === c.id)) {
      let s: ProvisionStatus;
      try {
        s = await qc.fetchQuery({ queryKey: provisionStatusKey(c.id), queryFn: () => fetchProvisionStatus(c.id), staleTime: 0 });
      } catch (err) {
        return err instanceof ApiError ? err.message : "고객 정보를 불러오지 못했어요. 다시 찾아 주세요.";
      }
      if (s.visitedThisMonth) {
        return `${c.name} 고객은 이번 달 ${formatMonthDay(s.visitedThisMonth)}에 이미 받아 갔어요. 한 달에 한 번만 제공할 수 있어요.`;
      }
      // 확인하는 사이 찾기 칸에 다른 이름을 적었으면 이 고객은 넣지 않는다.
      if (!isCurrent()) return;
      // 기다리는 사이 지금 고객의 바코드 조회나 기록이 시작됐으면 바꾸지 않는다.
      if (panelBusyRef.current) return BUSY;
    }
    focusAfterQueue(focusEntry);
    dispatch({ type: "add", customerId: c.id });
  }

  /** 대기에서 뺀 뒤 초점: 그다음 고객, 없으면 고객 찾기 칸. */
  function removeVisitor(customerId: number) {
    const i = queue.visitors.findIndex((v) => v.customerId === customerId);
    const next = queue.visitors[i + 1] ?? queue.visitors[i - 1];
    dispatch({ type: "remove", customerId });
    return () => {
      const el = next && document.querySelector<HTMLElement>(`[data-visitor="${next.customerId}"]`);
      if (el) el.focus();
      else searchRef.current?.focus();
    };
  }

  return (
    <div className="grid gap-6 xl:grid-cols-[17rem_minmax(0,1fr)] xl:items-start">
      <section aria-labelledby="queue-title" className="rounded-panel border border-line bg-surface p-4 xl:sticky xl:top-6">
        <h2 id="queue-title" className="text-[17px] font-bold">
          대기 중인 고객
          <span className="num ml-1.5 text-mut">{queue.visitors.length}</span>
        </h2>
        <div className="mt-3">
          <CustomerSearch ref={searchRef} onPick={addVisitor} buttonLabel="추가" focusAfterPick={focusEntry} />
        </div>
        {queue.visitors.length > 0 ? (
          <ul className="mt-3 grid gap-1">
            {queue.visitors.map((v) => (
              <QueueItem
                key={v.customerId}
                visitor={v}
                selected={v.customerId === queue.active}
                onSelect={() => {
                  if (v.customerId === queue.active) return focusEntry();
                  if (panelBusy) return void toastError(null, BUSY);
                  focusAfterQueue(focusEntry);
                  dispatch({ type: "select", customerId: v.customerId });
                }}
                removeLocked={panelBusy && v.customerId === queue.active}
                onRemove={() => removeVisitor(v.customerId)}
              />
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-mut">고객 이름을 찾아 넣으면 고객마다 따로 담을 수 있어요.</p>
        )}
      </section>

      {active ? (
        <VisitorPanel
          key={active.customerId}
          visitor={active}
          entryRef={entryRef}
          focusEntry={focusEntry}
          onBusyChange={onPanelBusy}
          dispatchCart={(action) => dispatch({ type: "cart", customerId: active.customerId, action })}
          setLifelove={(value) => dispatch({ type: "lifelove", customerId: active.customerId, value })}
          setNote={(value) => dispatch({ type: "note", customerId: active.customerId, value })}
          onDone={() => {
            const others = queue.visitors.length > 1;
            // 기다리는 고객이 더 있으면 다음 고객을 바로 담게, 없으면 새 고객을 찾게.
            focusAfterQueue(() => (others ? focusEntry() : searchRef.current?.focus()));
            dispatch({ type: "remove", customerId: active.customerId });
          }}
        />
      ) : (
        <div className="rounded-panel border border-dashed border-line bg-surface/60 px-6 py-16 text-center text-mut">
          고객 이름을 찾아 대기에 넣으세요.
        </div>
      )}
    </div>
  );
}

function QueueItem({
  visitor,
  selected,
  removeLocked,
  onSelect,
  onRemove,
}: {
  visitor: Visitor;
  selected: boolean;
  removeLocked: boolean;
  onSelect: () => void;
  /** 뺀 뒤 초점을 옮기는 함수를 돌려준다. */
  onRemove: () => () => void;
}) {
  const status = useProvisionStatus(visitor.customerId);
  const [confirm, setConfirm] = useState(false);
  const afterRemove = useRef<(() => void) | null>(null);
  const name = status.data?.customer.name ?? (status.isError ? "찾을 수 없는 고객" : "불러오는 중…");
  const count = cartCount(visitor.cart.lines);
  return (
    <li
      className={cn(
        "group flex items-center rounded-ctl transition-colors duration-150 ease-out",
        selected ? "bg-mint" : "hover:bg-chip",
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        data-visitor={visitor.customerId}
        onClick={onSelect}
        className="flex min-w-0 flex-1 flex-col items-start px-3 py-2 text-left"
      >
        <span className="flex w-full min-w-0 items-center gap-2">
          <span className={cn("truncate font-semibold", selected && "text-forest")}>{name}</span>
          {status.data?.visitedThisMonth && (
            <span className="shrink-0 rounded-full bg-redbg px-1.5 text-xs font-semibold text-red2">이번 달 받음</span>
          )}
        </span>
        <span className="num text-[13px] text-mut">
          {status.data ? formatDay(status.data.customer.birth) : ""}
          {count > 0 && ` · ${count}개 ${formatPoints(cartTotal(visitor.cart.lines))}점`}
        </span>
      </button>
      <Button
        size="sm"
        variant="quiet"
        className="mr-1 w-8 px-0"
        aria-label={`${status.data?.customer.name ?? "고객"} 대기에서 빼기`}
        disabled={removeLocked}
        onClick={() => {
          if (visitor.cart.lines.length) setConfirm(true);
          else requestAnimationFrame(onRemove());
        }}
      >
        <span aria-hidden className="text-lg leading-none">
          ×
        </span>
      </Button>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="대기에서 뺄까요?"
        description={`${status.data?.customer.name ?? "이 고객"}님에게 담아 둔 ${count}개가 함께 지워져요.`}
        confirmLabel="빼기"
        destructive
        onConfirm={() => {
          afterRemove.current = onRemove();
        }}
        restoreFocus={() => afterRemove.current?.()}
      />
    </li>
  );
}

/** 기록하려고 보낸 내용(보낸 그대로 다시 보낼 수 있게 묶어 둔다). */
interface Payload {
  items: { productId: number; quantity: number }[];
  lifelove: boolean;
  note: string;
  sig: string;
}

function VisitorPanel({
  visitor,
  entryRef,
  focusEntry,
  onBusyChange,
  dispatchCart,
  setLifelove,
  setNote,
  onDone,
}: {
  visitor: Visitor;
  entryRef: React.RefObject<ProductEntryHandle | null>;
  focusEntry: () => void;
  onBusyChange: (busy: boolean) => void;
  dispatchCart: (a: CartAction) => void;
  setLifelove: (v: boolean) => void;
  setNote: (v: string) => void;
  onDone: () => void;
}) {
  const status = useProvisionStatus(visitor.customerId);
  const policies = useCategoryPolicies();
  const create = useCreateProvision();
  // 서버가 확인을 요청한 경고와, 그때 보낸 내용. 확인하면 이 내용 그대로 다시 보낸다.
  const [warn, setWarn] = useState<{ w: ServerWarnings; payload: Payload } | null>(null);
  const request = useRef<{ id: string; sig: string } | null>(null);
  // 보냈는데 답을 못 받았다(연결 끊김). 서버에는 기록됐을 수 있으니 같은 요청 번호로 다시 보내 확인하게 한다.
  const [unanswered, setUnanswered] = useState(false);
  // 바코드를 찾는 중에 기록하면 그 물건이 빠진다.
  const [scanning, setScanning] = useState(false);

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
      : s.visitedThisMonth && !unanswered
        ? "이번 달에 이미 받아 간 고객이에요."
        : scanning
          ? "바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요."
          : lines.length === 0
            ? "담은 물건이 없어요."
            : total > POINT_LIMIT
              ? `합계가 ${POINT_LIMIT}점을 넘어요. 물건을 빼세요.`
              : lines.some((l) => l.productId === null)
                ? "지워진 상품이 있어요. 빼고 다시 담으세요."
                : null;

  // 보내는 동안에는 담은 내용을 바꾸지 못하게 한다(보낸 것과 화면이 어긋나지 않게).
  const locked = create.isPending;
  useEffect(() => onBusyChange(scanning || locked), [onBusyChange, scanning, locked]);
  useEffect(() => () => onBusyChange(false), [onBusyChange]);
  const lockedRef = useRef(false);
  lockedRef.current = locked;
  const edit = (a: CartAction) => {
    if (!lockedRef.current) dispatchCart(a);
  };

  const current = (): Payload => {
    const items = lines.map((l) => ({ productId: l.productId!, quantity: l.quantity }));
    const note = normalizeNote(visitor.note);
    return { items, lifelove: visitor.lifelove, note, sig: JSON.stringify([items, visitor.lifelove, note]) };
  };

  async function send(payload: Payload, confirm: Confirm) {
    // 같은 내용을 다시 보내면(응답을 못 받음 등) 같은 요청 번호를 써서 두 번 기록되지 않게.
    if (!request.current || request.current.sig !== payload.sig) request.current = { id: crypto.randomUUID(), sig: payload.sig };
    const p = await create.mutateAsync({
      requestId: request.current.id,
      customerId: visitor.customerId,
      items: payload.items,
      lifelove: payload.lifelove,
      note: payload.note,
      confirm,
    });
    request.current = null;
    setUnanswered(false);
    toastSuccess(`${s?.customer.name ?? "고객"}님 제공을 기록했어요(${formatPoints(p.total)}점).`);
    onDone();
  }

  /**
   * 처음 보낸 것이 기록됐다가 다른 자리에서 지워졌으면(REQUEST_DELETED) 이 요청 번호를 끝낸다.
   * 다시 보내도 같은 답만 오므로, 새 제공은 제공 기록하기를 다시 눌러 새 요청 번호로 시작한다.
   */
  function endIfDeleted(err: unknown): boolean {
    if (!(err instanceof ApiError && err.code === "REQUEST_DELETED")) return false;
    request.current = null;
    setUnanswered(false);
    return true;
  }

  /** 서버가 받았는지 모르는 실패(연결 끊김, 서버 오류)인지. */
  const unknownOutcome = (err: unknown) => !(err instanceof ApiError) || err.status === 0 || err.status >= 500;

  async function submit() {
    if (blocked || create.isPending) return;
    const payload = current();
    try {
      await send(payload, {});
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
        setWarn({ w: err.details as unknown as ServerWarnings, payload });
        return;
      }
      requestAnimationFrame(focusEntry);
      if (unknownOutcome(err)) setUnanswered(true);
      endIfDeleted(err);
      if (err instanceof ApiError && err.code === "PRODUCT_GONE") {
        const ids = (err.details?.productIds as number[] | undefined) ?? [];
        const names = lines.filter((l) => l.productId !== null && ids.includes(l.productId)).map((l) => l.name);
        toastError(null, names.length ? `지워진 상품이 있어요: ${names.join(", ")}. 빼고 다시 담으세요.` : err.message);
        return;
      }
      toastError(err);
    }
  }

  /** 경고를 확인했다. 그사이 담은 내용이 바뀌었으면 다시 검사하게 한다. 보여 준 경고만 승인한다. */
  async function confirmWarn() {
    if (!warn) return;
    if (warn.payload.sig !== current().sig) {
      toastError(null, "확인하는 사이 담은 내용이 바뀌었어요. 제공 기록하기를 다시 누르세요.");
      return;
    }
    try {
      await send(warn.payload, { categoryLimits: warn.w.violations, lifeloveRepeat: warn.w.lifeloveRepeat !== null });
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
        // 확인하는 사이 분류 정책이 바뀌어 경고가 달라졌다. 새 경고를 보여 주고 다시 확인받는다.
        setWarn({ w: err.details as unknown as ServerWarnings, payload: warn.payload });
        throw new ApiError(409, "CONFIRM_CHANGED", CONFIRM_CHANGED);
      }
      if (endIfDeleted(err)) {
        // 확인창을 닫고 알린다(창은 돌려준 뒤 닫힌다).
        toastError(err);
        return;
      }
      if (unknownOutcome(err)) setUnanswered(true);
      throw err;
    }
  }

  useCartShortcuts({
    undo: () => edit({ type: "undo" }),
    redo: () => edit({ type: "redo" }),
    submit: () => void submit(),
    focusEntry,
  });

  function add(p: Product, quantity: number) {
    edit({ type: "add", line: { productId: p.id, name: p.name, category: p.category, price: p.price }, quantity });
    // 담은 줄이 아래 막대에 가려져 있으면 보이게.
    requestAnimationFrame(() => document.querySelector(`[data-row="p${p.id}"]`)?.scrollIntoView?.({ block: "nearest" }));
  }

  return (
    <section aria-label="담기" className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h2 className="truncate text-[22px] leading-tight font-bold">{s?.customer.name ?? (status.isError ? "고객 정보 없음" : "불러오는 중…")}</h2>
          {s && (
            <p className="num mt-1 text-mut">
              {formatDay(s.customer.birth)}
              {s.customer.gender && ` · ${s.customer.gender}`} · {formatPhone(s.customer.phone)}
              {s.customer.region1 && ` · ${s.customer.region1}`}
            </p>
          )}
        </div>
        {s?.lastProvision && (
          <p className="num text-sm text-mut">
            지난 제공 {formatDateTime(s.lastProvision.providedAt)} · {formatPoints(s.lastProvision.total)}점
          </p>
        )}
      </div>
      {status.isError && !s && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-ctl bg-redbg px-3 py-2 font-medium text-red2">
          고객 정보를 불러오지 못했어요.
          <Button size="sm" onClick={() => void status.refetch()} pending={status.isFetching}>
            다시 불러오기
          </Button>
        </div>
      )}
      {s && s.customer.status !== "지원" && (
        <p role="alert" className="mt-3 rounded-ctl bg-redbg px-3 py-2 font-medium text-red2">
          지금 {s.customer.status} 상태인 고객이에요. 지원 중인 고객에게만 제공할 수 있어요.
        </p>
      )}
      {s?.customer.note && <p className="mt-3 rounded-ctl bg-chip px-3 py-2 text-sm whitespace-pre-line">{s.customer.note}</p>}
      {unanswered ? (
        <p role="alert" className="mt-3 rounded-ctl bg-warnbg px-3 py-2 font-medium text-warn">
          방금 보낸 기록의 답을 받지 못했어요. 제공 기록하기를 다시 누르면 같은 기록인지 확인해요(두 번 기록되지 않아요).
        </p>
      ) : (
        s?.visitedThisMonth && (
          <p role="alert" className="mt-3 rounded-ctl bg-redbg px-3 py-2 font-medium text-red2">
            이번 달 {formatMonthDay(s.visitedThisMonth)}에 이미 받아 갔어요. 한 달에 한 번만 제공할 수 있어요.
          </p>
        )
      )}

      {/* 보내는 동안에는 담기·수량·생명사랑을 잠근다. */}
      <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
        <div className="mt-5">
          <ProductEntry ref={entryRef} onAdd={add} onBusyChange={setScanning} />
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <h3 className="text-[15px] font-bold">
            담은 물건 <span className="num font-semibold text-mut">{cartCount(lines)}개</span>
          </h3>
          <div className="flex gap-1">
            <Button size="sm" variant="quiet" onClick={() => edit({ type: "undo" })} disabled={!visitor.cart.past.length}>
              되돌리기
            </Button>
            <Button size="sm" variant="quiet" onClick={() => edit({ type: "redo" })} disabled={!visitor.cart.future.length}>
              다시 하기
            </Button>
            <Button size="sm" variant="quiet" onClick={() => edit({ type: "clear" })} disabled={!lines.length}>
              모두 비우기
            </Button>
          </div>
        </div>
        <div className="mt-2">
          <CartTable lines={lines} dispatch={edit} onBarcode={(code) => entryRef.current?.scan(code)} onEmpty={focusEntry} />
        </div>

        <div className="mt-4 max-w-xl">
          <NoteField id={`provision-note-${visitor.customerId}`} value={visitor.note} onChange={(v) => !lockedRef.current && setNote(v)} />
        </div>

        <div className="sticky bottom-0 z-10 -mx-5 mt-6 border-t border-line bg-bg px-5 pt-3 pb-4 md:-mx-10 md:px-10 xl:mx-0 xl:px-0">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end md:gap-6">
            <div className="min-w-0">
              <PointsMeter total={total} />
              {violations.length > 0 && (
                <ul aria-label="분류 한도를 넘은 것" className="mt-3 flex flex-wrap gap-1.5">
                  {violations.map((v) => (
                    <li key={`${v.category}:${v.mode === "price" ? v.price : ""}`} className="rounded-full bg-warnbg px-2.5 py-0.5 text-[13px] font-semibold text-warn">
                      {violationText(v)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="flex flex-col items-stretch gap-2 md:items-end">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 md:justify-end">
                <label className="flex cursor-pointer items-center gap-2 font-semibold select-none">
                  <input
                    type="checkbox"
                    name="lifelove"
                    className="size-4.5 accent-pine"
                    checked={visitor.lifelove}
                    onChange={(e) => !lockedRef.current && setLifelove(e.target.checked)}
                  />
                  생명사랑
                  {s?.lifeloveThisQuarter && (
                    <span className="text-sm font-medium text-warn">이번 분기에 이미 받음</span>
                  )}
                </label>
                <Button variant="primary" className="h-12 px-6 text-base" onClick={() => void submit()} pending={create.isPending} disabled={!!blocked}>
                  제공 기록하기
                  <kbd className="hidden rounded border border-on/30 px-1 text-xs font-medium pointer-fine:inline">Ctrl+Enter</kbd>
                </Button>
              </div>
              {blocked && lines.length > 0 && <p className="text-sm font-medium text-mut md:text-right">{blocked}</p>}
            </div>
          </div>
        </div>
      </fieldset>

      <ConfirmDialog
        open={warn !== null}
        onOpenChange={(o) => !o && setWarn(null)}
        title="이대로 기록할까요?"
        description={warn ? <Warnings w={warn.w} /> : ""}
        confirmLabel="확인하고 기록"
        onConfirm={confirmWarn}
        restoreFocus={focusEntry}
      />
    </section>
  );
}

