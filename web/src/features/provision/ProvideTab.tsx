import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from "react";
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
import { Button, IconButton } from "../../components/Button";
import { Checkbox } from "../../components/Check";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { EmptyState } from "../../components/EmptyState";
import { GiftBox, Icon } from "../../components/Icon";
import { MotionItem, MotionList } from "../../components/Motion";
import { Note } from "../../components/Note";
import { PointBox } from "../../components/PointBox";
import { Tag } from "../../components/Tag";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { alertBlocked } from "../../lib/alertSound";
import { cn } from "../../lib/cn";
import { formatCount, formatDateTime, formatDay, formatPhone, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { categoryViolations, formatPoints, isEan13, POINT_LIMIT, type Violation } from "../../lib/points";
import { isTouch } from "../../lib/touch";
import { CartTable } from "./CartTable";
import { cartCount, cartReducer, cartTotal, emptyCart, lineKey, type Cart, type CartAction, type CartLine } from "./cart";
import { CustomerSearch, type CustomerSearchHandle, type Refusal } from "./CustomerSearch";
import { draftKey, loadDraft, saveDraft } from "./draft";
import { limitChips, pointParts, type ServerWarnings } from "./limits";
import { NoteField } from "./NoteField";
import { focusPanel } from "./NewProductPanel";
import { BAD_BARCODE, panelOpen, panelText, ProductEntry, SEARCHING, type EntryBusy, type ProductEntryHandle } from "./ProductEntry";
import { RecordBar, Why, wideButton, type RecordBarHandle } from "./RecordBar";
import { LimitChips, ScoreCard } from "./ScoreCard";
import { useCartShortcuts, useStrayDigits } from "./useCartShortcuts";
import { useCurrentProducts } from "./useCurrentProducts";
import { useLeaveGuard } from "./useLeaveGuard";
import { useOverLimitAlert } from "./useOverLimitAlert";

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
      // 넣기만 한다. 담을 고객은 직원이 대기에서 고른다(고객이 이어서 와도 담던 고객이 바뀌지 않게).
      if (q.visitors.some((v) => v.customerId === a.customerId)) return q;
      return { ...q, visitors: [...q.visitors, { customerId: a.customerId, cart: emptyCart(), lifelove: false, note: "" }] };
    case "select":
      return { ...q, active: a.customerId };
    case "remove":
      // 담던 고객이 빠지면(기록했거나 뺌) 아무도 고르지 않은 채로 둔다. 다음 고객은 직원이 고른다.
      return { visitors: q.visitors.filter((v) => v.customerId !== a.customerId), active: q.active === a.customerId ? null : q.active };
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

/** 고객을 바꿀 수 없는 까닭(바꾸면 하던 일이 끊긴다). */
const BUSY = "상품을 찾거나 기록하는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.";
/** 기록을 보내는 중. 이때 담은 것은 이 기록에 들어가지 않는다. */
const SENDING = "기록하는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.";

/** 'YYYY-MM-DD' → '12. 3.' */
const monthDay = (day: string) => day.split("-").slice(1).map((n) => `${Number(n)}.`).join(" ");

/** 다른 화면에 갔다 와도 되돌리기가 이어지게, 떠날 때의 담은 것을 기억한다(이 창에서만. 새로 고치면 담은 것만 임시 저장에서 살아난다). */
let lastQueue: { key: string; visitors: Visitor[] } | null = null;
function cartOf(key: string, customerId: number, lines: CartLine[]): Cart {
  const was = lastQueue?.key === key ? lastQueue.visitors.find((v) => v.customerId === customerId)?.cart : undefined;
  // 임시 저장과 다르면(다른 창에서 바꿈 등) 그 되돌리기 기록은 맞지 않는다.
  return was && JSON.stringify(was.lines) === JSON.stringify(lines) ? was : emptyCart(lines);
}

function initQueue(key: string): Queue {
  const d = loadDraft(key, key.slice(key.lastIndexOf(":") + 1));
  if (!d) return { visitors: [], active: null };
  const visitors = d.visitors.map((v) => ({ customerId: v.customerId, lifelove: v.lifelove, note: v.note, cart: cartOf(key, v.customerId, v.lines) }));
  const active = visitors.some((v) => v.customerId === d.active) ? d.active : null;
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
  // 담는 칸이 바코드를 찾거나 기록을 보내는 중이면 고객을 바꾸지 못하게 한다(바꾸면 그 일이 끊긴다). 대기에 넣는 것은 된다.
  const [panelBusy, setPanelBusy] = useState<string | null>(null);

  useEffect(() => {
    lastQueue = { key, visitors: queue.visitors };
    saveDraft(key, {
      v: 1,
      active: queue.active,
      visitors: queue.visitors.map((v) => ({ customerId: v.customerId, lifelove: v.lifelove, note: v.note, lines: v.cart.lines })),
    });
  }, [key, queue]);

  const active = queue.visitors.find((v) => v.customerId === queue.active) ?? null;

  const focusEntry = useCallback(() => entryRef.current?.focus(), []);
  const focusSearch = useCallback(() => searchRef.current?.focus(), []);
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

  // 화면을 열면 할 일이 있는 칸으로: 담던 고객이 있으면 상품 칸, 없으면 고객 찾기 칸(찾기 칸이 스스로 한다).
  const [startEmpty] = useState(!active);
  useEffect(() => {
    if (!startEmpty) focusEntry();
  }, [startEmpty]);
  /** 화면을 연 뒤인지. 열 때 이미 기다리던 고객은 움직이지 않고, 그 뒤에 넣은 고객만(빈 대기의 첫 고객도) 움직여 들어온다. */
  const opened = useRef(false);
  useEffect(() => {
    opened.current = true;
  }, []);

  const cardOf = (customerId: number | undefined) => document.querySelector<HTMLElement>(`[data-visitor="${customerId}"]`);

  /**
   * 대기에 넣기. 넣을 수 없으면 까닭을 돌려준다(찾기 칸에 뜬다).
   * 넣기만 하고 고르지는 않는다. 초점은 찾기 칸에 그대로 남아, 고객이 이어서 와도 다음 이름을 바로 친다.
   */
  async function addVisitor(c: CustomerHit, isCurrent: () => boolean): Promise<Refusal | void> {
    if (queue.visitors.some((v) => v.customerId === c.id)) {
      cardOf(c.id)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return { kind: "note", text: `${c.name}님은 이미 대기에 있어요.`, clear: true };
    }
    let s: ProvisionStatus;
    try {
      s = await qc.fetchQuery({ queryKey: provisionStatusKey(c.id), queryFn: () => fetchProvisionStatus(c.id), staleTime: 0 });
    } catch (err) {
      return { kind: "error", text: err instanceof ApiError ? err.message : "고객 정보를 불러오지 못했어요. 다시 찾아 주세요." };
    }
    // 막힌 순간(#40) 4: 이번 달에 이미 받은 고객. 대기에 넣지 않고 날짜와 함께 알린다.
    if (s.visitedThisMonth) {
      // 그사이 다른 이름을 적었으면 안내도 뜨지 않으니 소리도 내지 않는다.
      if (isCurrent()) alertBlocked();
      return { kind: "note", text: `${c.name}님은 이번 달 ${monthDay(s.visitedThisMonth)}에 이미 받아 갔어요.\n한 달에 한 번만 제공할 수 있어요.` };
    }
    // 확인하는 사이 찾기 칸에 다른 이름을 적었으면 이 고객은 넣지 않는다.
    if (!isCurrent()) return;
    // 대기가 길어 넘치면 방금 넣은 고객이 보이게.
    focusAfterQueue(() => cardOf(c.id)?.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
    dispatch({ type: "add", customerId: c.id });
  }

  /** 초점이 찾기 칸에 있을 때 찍힌 바코드. 담는 고객이 있으면 그 고객에게 담고, 없으면 먼저 고르게 한다. */
  function scanned(code: string): Refusal | void {
    if (!isEan13(code)) {
      // 상품 칸에서 잘못 읽힌 것과 같다(#40 1).
      alertBlocked();
      return { kind: "error", text: BAD_BARCODE };
    }
    if (!active) {
      return { kind: "note", text: queue.visitors.length > 0 ? `담을 고객을 먼저 골라 주세요.\n${isTouch() ? "대기 고객을 누르면 돼요." : "빈 찾기 칸에서 ↓로 대기 고객에 가서 Enter를 누르면 돼요."}` : "고객을 먼저 대기에 넣고 골라 주세요." };
    }
    if (panelBusy === SENDING || !entryRef.current) return { kind: "note", text: "기록하는 중이라 아직 담지 않았어요. 끝난 뒤에 다시 찍어 주세요.", afterRecord: true };
    entryRef.current.scan(code);
    focusEntry();
  }

  /** 대기 고객 사이를 화살표로 옮긴다. 첫 고객에서 더 올라가면 찾기 칸. 고르기는 Enter(단추라서 그대로 된다). */
  function onQueueKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey || !(e.target instanceof HTMLElement) || e.target.dataset.visitor === undefined) return;
    // 넓은 창은 세로로, 좁은 창은 가로로 늘어선다. 어느 쪽 화살표로도 옮긴다.
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const i = queue.visitors.findIndex((v) => String(v.customerId) === (e.target as HTMLElement).dataset.visitor) + d;
    if (i < 0) focusSearch();
    else cardOf(queue.visitors[i]?.customerId)?.focus();
  }

  /** 대기에서 뺀 뒤 초점: 담던 고객을 뺐으면 고객 찾기 칸, 다른 고객을 뺐으면 그다음 고객. */
  function removeVisitor(customerId: number) {
    // "이미 대기에 있어요" 같은 안내가 빠진 고객을 가리킨 채 남지 않게.
    searchRef.current?.clearNote();
    const i = queue.visitors.findIndex((v) => v.customerId === customerId);
    const next = queue.active === customerId ? undefined : (queue.visitors[i + 1] ?? queue.visitors[i - 1]);
    dispatch({ type: "remove", customerId });
    return () => {
      const el = next && cardOf(next.customerId);
      if (el) el.focus();
      else focusSearch();
    };
  }

  return (
    <div
      className={cn(
        "grid min-h-0 flex-1 gap-[18px]",
        // 세로로 세운 태블릿: 점수 쪽을 더 좁혀, 담은 물품의 빼기 단추가 옆으로 밀려나지 않게 한다.
        "@max-[699px]:grid-cols-[minmax(0,1fr)_240px] @max-[699px]:gap-3",
        // 좁은 창: 대기 줄이 위에 가로로, 아래에 담기와 점수. 넓으면(FHD) 왼쪽부터 대기 → 담기 → 점수·기록.
        "grid-cols-[minmax(0,1fr)_300px] grid-rows-[auto_minmax(0,1fr)] @min-[1000px]:grid-cols-[minmax(0,1fr)_360px]",
        "@min-[1180px]:grid-cols-[300px_minmax(0,1fr)_400px] @min-[1180px]:grid-rows-[minmax(0,1fr)]",
      )}
    >
      <section
        aria-labelledby="queue-title"
        className="relative col-span-2 grid min-h-0 min-w-0 grid-cols-[260px_minmax(0,1fr)] gap-3 @min-[1180px]:col-span-1 @min-[1180px]:flex @min-[1180px]:flex-col"
      >
        <div className="flex shrink-0 flex-col gap-3">
          <h2 id="queue-title" className="flex items-baseline gap-2 text-[16px] font-extrabold text-forest">
            대기 고객 <span aria-live="polite" className="num text-[15px] font-normal text-mut">{queue.visitors.length}명</span>
          </h2>
          <CustomerSearch ref={searchRef} label="고객 찾기" buttonLabel="대기에 넣기" wide onPick={addVisitor} onScan={scanned} onDown={() => cardOf(queue.visitors[0]?.customerId)?.focus()} autoFocus={startEmpty} />
        </div>
        {queue.visitors.length > 0 ? (
          <ul
            aria-label="대기 고객"
            data-fade-last=""
            onKeyDown={onQueueKeyDown}
            className="relative -m-1 flex min-h-0 min-w-0 gap-2 overflow-x-auto overscroll-contain p-1 @min-[1180px]:flex-1 @min-[1180px]:flex-col @min-[1180px]:overflow-x-visible @min-[1180px]:overflow-y-auto"
          >
            <MotionList initial={opened.current}>
              {queue.visitors.map((v) => (
                <QueueItem
                  key={v.customerId}
                  place={queue.visitors.map((x) => x.customerId).join()}
                  visitor={v}
                  selected={v.customerId === queue.active}
                  onSelect={() => {
                    if (v.customerId === queue.active) return focusEntry();
                    if (panelBusy) return toastInfo(panelBusy);
                    focusAfterQueue(focusEntry);
                    searchRef.current?.clearNote();
                    dispatch({ type: "select", customerId: v.customerId });
                  }}
                  removeLocked={panelBusy !== null && v.customerId === queue.active}
                  onRemove={() => removeVisitor(v.customerId)}
                />
              ))}
            </MotionList>
          </ul>
        ) : (
          <div className="flex items-center justify-center gap-2.5 rounded-toast bg-surface px-2 py-3 text-center text-[13.5px] text-mut @min-[1180px]:flex-col @min-[1180px]:py-7">
            <GiftBox size={34} outline />
            <p className="keep-lines">{"온 고객 이름을 찾아 넣으면\n고객마다 따로 담아요."}</p>
          </div>
        )}
      </section>

      {active ? (
        <VisitorPanel
          key={active.customerId}
          visitor={active}
          entryRef={entryRef}
          focusEntry={focusEntry}
          onBusyChange={setPanelBusy}
          dispatchCart={(action) => dispatch({ type: "cart", customerId: active.customerId, action })}
          setLifelove={(value) => dispatch({ type: "lifelove", customerId: active.customerId, value })}
          setNote={(value) => dispatch({ type: "note", customerId: active.customerId, value })}
          onDone={() => {
            // 기다리는 고객이 더 있어도 저절로 고르지 않는다. 고객이 이어서 오면 바로 이름을 치게 찾기 칸으로.
            focusAfterQueue(focusSearch);
            searchRef.current?.clearNote(true);
            dispatch({ type: "remove", customerId: active.customerId });
          }}
        />
      ) : (
        <NoVisitor waiting={queue.visitors.length > 0} focusSearch={focusSearch} />
      )}
    </div>
  );
}

/** 아직 아무도 고르지 않은 화면. waiting이면 기다리는 고객이 있어 고르기만 하면 된다. */
function NoVisitor({ waiting, focusSearch }: { waiting: boolean; focusSearch: () => void }) {
  // 단추나 빈 곳에 초점이 있을 때 찍힌 바코드가 사라지거나 고객을 고르지 않게, 찾기 칸이 받아 먼저 고르라고 알린다.
  useStrayDigits(focusSearch);
  return (
    <>
      <section aria-label="담기" className="flex min-h-0 min-w-0 items-center justify-center rounded-panel bg-surface shadow-card">
        {waiting ? (
          <EmptyState title="담을 고객을 골라 주세요">
            <span className="touch:hidden">{"대기 고객을 누르거나, 빈 찾기 칸에서 ↓로 가서\nEnter를 누르면 담을 수 있어요."}</span>
            <span className="hidden touch:inline">대기 고객을 누르면 담을 수 있어요.</span>
          </EmptyState>
        ) : (
          <EmptyState title="지금 담을 고객이 없어요">{"고객 찾기에서 온 고객 이름을 찾아 대기에 넣고 고르면,\n그 고객에게 담을 수 있어요."}</EmptyState>
        )}
      </section>
      <aside aria-label="점수와 기록" className="flex min-h-0 min-w-0 flex-col justify-between gap-3">
        <ScoreCard total={0} parts={[]} ghost />
        <div>
          <Why>{waiting ? "담을 고객을 고르면 기록할 수 있어요." : "대기에 고객을 넣고 고르면 기록할 수 있어요."}</Why>
          <Button variant="primary" size="lg" className={wideButton} keys={["Ctrl", "Enter"]} disabled>
            <span>제공 기록</span>
          </Button>
        </div>
      </aside>
    </>
  );
}

function QueueItem({
  visitor,
  place,
  selected,
  removeLocked,
  onSelect,
  onRemove,
}: {
  visitor: Visitor;
  /** 대기 차례. 바뀌면 남은 고객이 자리를 채운다. */
  place: string;
  selected: boolean;
  removeLocked: boolean;
  onSelect: () => void;
  /** 뺀 뒤 초점을 옮기는 함수를 돌려준다. */
  onRemove: () => () => void;
}) {
  const status = useProvisionStatus(visitor.customerId);
  const [confirm, setConfirm] = useState(false);
  const afterRemove = useRef<(() => void) | null>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const name = status.data?.customer.name ?? (status.isError ? "찾을 수 없는 고객" : "불러오는 중…");
  const called = status.data ? `${status.data.customer.name}님` : "이 고객";
  const { lines } = visitor.cart;
  const count = cartCount(lines);
  const total = cartTotal(lines);
  return (
    <MotionItem
      place={place}
      className={cn(
        "relative w-[220px] shrink-0 rounded-toast transition-colors duration-150 ease-out @min-[1180px]:w-auto",
        selected ? "bg-mint shadow-[inset_3px_0_0_var(--pine)]" : "bg-surface shadow-card hover:bg-off",
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        data-visitor={visitor.customerId}
        onClick={onSelect}
        className="flex w-full flex-col gap-1.5 rounded-toast pt-[11px] pr-2.5 pb-3 pl-3.5 text-left"
      >
        <span className="flex h-[30px] w-full min-w-0 items-center justify-between gap-2 pr-8">
          <b className="truncate text-[15.5px]">{name}</b>
          {/* 고른 줄은 바탕도 옅은 초록이라, 초록·회색 꼬리표는 흰 바탕으로 띄운다. */}
          <Tag tone={total > POINT_LIMIT ? "red" : count > 0 ? "green" : "neutral"} className={cn("num", selected && total <= POINT_LIMIT && "bg-surface!")}>
            {formatPoints(total)}점
          </Tag>
        </span>
        <span className="num flex min-h-[22px] flex-wrap items-center gap-x-1.5 text-[12.5px] text-mut">
          {status.data ? `${formatDay(status.data.customer.birth)} · ` : ""}
          {count > 0 ? `${formatCount(count)}개 담음` : "아직 안 담음"}
          {/* 기다리는 사이 지원이 멈춘 고객. 골라 보기 전에도 보이게. */}
          {status.data && status.data.customer.status !== "지원" && <Tag tone="red">{status.data.customer.status}</Tag>}
          {status.data?.visitedThisMonth && <Tag tone="yellow">이번 달 받음</Tag>}
        </span>
        <PointBox line parts={pointParts(lines, [])} className="w-full" />
      </button>
      <IconButton
        ref={removeRef}
        icon="x"
        size="sm"
        label={`${status.data?.customer.name ?? "고객"} 대기에서 빼기`}
        className="absolute top-3 right-2.5"
        disabled={removeLocked}
        onClick={() => {
          if (lines.length) setConfirm(true);
          else requestAnimationFrame(onRemove());
        }}
      />
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`${josa(called, "을/를")} 대기에서 뺄까요?`}
        description={`담아 둔 물품 ${lines.length}가지도 함께 지워져요. 다시 넣으면 처음부터 담아요.`}
        confirmLabel="대기에서 빼기"
        initialFocus="confirm"
        onConfirm={() => {
          afterRemove.current = onRemove();
        }}
        restoreFocus={() => {
          const run = afterRemove.current;
          afterRemove.current = null;
          if (run) run();
          else removeRef.current?.focus();
        }}
      />
    </MotionItem>
  );
}

/** 기록하려고 보내는 내용. */
interface Payload {
  items: { productId: number; quantity: number }[];
  lifelove: boolean;
  note: string;
}

/** 담는 판(가운데)과 점수·기록(오른쪽). */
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
  /** 고객을 바꿀 수 없는 까닭. 없으면 null. */
  onBusyChange: (why: string | null) => void;
  dispatchCart: (a: CartAction) => void;
  setLifelove: (v: boolean) => void;
  setNote: (v: string) => void;
  onDone: () => void;
}) {
  const status = useProvisionStatus(visitor.customerId);
  const policies = useCategoryPolicies();
  const create = useCreateProvision();
  // 서버가 확인을 요청한 경고와 그때 담은 내용. 있으면 기록 단추 자리에 확인 띠가 보인다.
  const [warn, setWarn] = useState<{ w: ServerWarnings; cart: string; changed: boolean } | null>(null);
  const barRef = useRef<RecordBarHandle>(null);
  const request = useRef<{ id: string; sig: string } | null>(null);
  // 보냈는데 답을 못 받았다(연결 끊김). 서버에는 기록됐을 수 있으니 같은 요청 번호로 다시 보내 확인하게 한다.
  const [unanswered, setUnanswered] = useState(false);
  // 바코드를 찾는 중이거나 등록 칸이 열려 있을 때 기록하면 그 물품이 빠진다.
  const [entryBusy, setEntryBusy] = useState<EntryBusy>(null);

  const lines = visitor.cart.lines;
  const total = cartTotal(lines);
  const violations: Violation[] = useMemo(() => categoryViolations(lines, policies.data ?? []), [lines, policies.data]);
  // 막힌 순간(#40) 3: 합계가 30점을 넘거나(기록이 막힘) violations가 생김(기록할 때 물음). 담는 동안 바로 바뀐다.
  useOverLimitAlert(lines, total, violations);
  const pointsOver = total > POINT_LIMIT;
  const parts = useMemo(() => pointParts(lines, violations), [lines, violations]);
  const chips = useMemo(() => limitChips(lines, policies.data ?? []), [lines, policies.data]);
  const s = status.data;
  const name = s?.customer.name ?? "이 고객";

  const blocked = !s
    ? status.isError
      ? "고객 정보를 불러오지 못했어요."
      : "고객 정보를 불러오는 중이에요."
    : s.customer.status !== "지원"
      ? `지원 중인 고객이 아니에요(${s.customer.status}).`
      : s.visitedThisMonth && !unanswered
        ? "이번 달에 이미 받아 간 고객이에요."
        : panelOpen(entryBusy)
          ? `${panelText(entryBusy)} 등록하거나 닫으면 기록할 수 있어요.`
          : lines.length === 0
            ? "담은 물품이 없어요."
            : pointsOver
              ? `합계가 ${POINT_LIMIT}점을 넘어요. 물품을 빼 주세요.`
              : lines.some((l) => l.productId === null)
                ? "지워진 상품이 있어요. 빼고 다시 담아 주세요."
                : null;
  // 찾는 것은 바코드를 찍을 때마다 잠깐이다. 단추를 흐리게 하면 찍을 때마다 깜빡이므로 모습은 두고, 그 사이 누르면 까닭을 알린다.
  const searching = entryBusy === "scan" || entryBusy === "search" ? SEARCHING[entryBusy] : null;

  // 보내는 동안에는 담은 내용을 바꾸지 못하게 한다(보낸 것과 화면이 어긋나지 않게).
  const [locked, setLocked] = useState(false);
  // 화면이 잠기기 전에 온 두 번째 누르기도 막게, 보내는 중인지는 이것으로 바로 본다.
  const lockedRef = useRef(false);
  async function once(run: () => Promise<void>) {
    if (lockedRef.current) return;
    lockedRef.current = true;
    setLocked(true);
    try {
      await run();
    } finally {
      lockedRef.current = false;
      setLocked(false);
    }
  }
  useEffect(
    () => onBusyChange(panelOpen(entryBusy) ? `${panelText(entryBusy)} 등록하거나 닫은 뒤에 고객을 바꿀 수 있어요.` : locked ? SENDING : entryBusy ? BUSY : null),
    [onBusyChange, entryBusy, locked],
  );
  useEffect(() => () => onBusyChange(null), [onBusyChange]);
  const edit = (a: CartAction) => {
    if (!lockedRef.current) dispatchCart(a);
  };
  const products = useCurrentProducts({ lines, onChange: (now) => dispatchCart({ type: "refresh", products: now }) });

  // 담은 것과 비고는 임시 저장되지만, 등록 칸에 적던 것은 떠나면 사라진다. 교환처럼 묻는다.
  const leave = useLeaveGuard({
    when: panelOpen(entryBusy),
    sending: entryBusy === "save",
    title: "적던 새 상품을 버릴까요?",
    description: "아직 등록하지 않은 상품이 사라져요. 담아 둔 물품은 그대로 남아요.",
    onStay: () => focusPanel() || focusEntry(),
  });

  const payload = (): Payload => ({
    items: lines.map((l) => ({ productId: l.productId!, quantity: l.quantity })),
    lifelove: visitor.lifelove,
    note: normalizeNote(visitor.note),
  });
  /** 경고에 걸리는 내용(담은 물품·생명사랑). 비고는 띠가 떠 있는 동안에도 적을 수 있다. */
  const cartSig = JSON.stringify([lines.map((l) => [l.key, l.quantity]), visitor.lifelove]);

  // 확인하는 사이 담은 것이 바뀌면 띠를 닫고 다시 기록하게 한다.
  const warnedCart = warn?.cart;
  useEffect(() => {
    if (warnedCart === undefined || warnedCart === cartSig) return;
    setWarn(null);
    toastInfo("확인하는 사이 담은 내용이 바뀌었어요. 다시 기록해 주세요.");
    if (document.activeElement === document.body) focusEntry();
  }, [warnedCart, cartSig, focusEntry]);

  function closeWarn() {
    setWarn(null);
    // 띠가 사라진 다음 화면에서 옮긴다.
    requestAnimationFrame(focusEntry);
  }

  /** 서버가 받았는지 모르는 실패(연결 끊김, 서버 오류)인지. */
  const unknownOutcome = (err: unknown) => !(err instanceof ApiError) || err.status === 0 || err.status >= 500;

  /** 보여 준 경고만 승인해서 보낸다. confirm이 비면 처음 보내는 것이다. */
  async function send(confirm: Confirm) {
    // 서버는 지금 점수로 적는다. 담은 뒤 점수가 바뀌었으면 화면을 고치고, 바뀐 합계를 보고 다시 누르게 한다.
    // 답을 못 받아 다시 보내는 것이면 이미 기록됐을 수 있으니 먼저 물어본다.
    const changed = unanswered ? null : await products.check();
    if (changed) {
      closeWarn();
      toastError(null, `담은 뒤 점수가 바뀐 상품이 있어 아직 기록하지 않았어요: ${changed}. \n바뀐 합계를 확인하고 다시 기록해 주세요.`);
      return;
    }
    const body = payload();
    // 같은 물품을 다시 보내면(응답을 못 받음 등) 같은 요청 번호를 써서 두 번 기록되지 않게.
    // 비고는 보지 않는다: 응답을 못 받은 사이 비고만 고쳐 다시 보내도 같은 제공이다.
    const sig = cartSig;
    if (!request.current || request.current.sig !== sig) request.current = { id: crypto.randomUUID(), sig };
    try {
      const p = await create.mutateAsync({ requestId: request.current.id, customerId: visitor.customerId, ...body, confirm });
      request.current = null;
      setUnanswered(false);
      toastSuccess(`${s?.customer.name ?? "고객"}님 제공을 기록했어요(${formatPoints(p.total)}점).`);
      // 앞서 보낸 것이 이미 기록돼 있었으면 비고는 그때 것이다.
      // 고친 비고가 저장되지 않은 것이라, 읽고 닫을 때까지 남는 오류 알림으로 알린다(오류로 꽉 차 있어도 뜬다).
      if (p.note !== body.note) toastError(null, "먼저 보낸 기록이 이미 남아 있어 고친 비고는 저장하지 못했어요. 비고는 처음 적은 대로예요. \n물품 교환에서 비고를 고칠 수 있어요.");
      onDone();
    } catch (err) {
      failed(err, confirm);
    }
  }

  function failed(err: unknown, confirm: Confirm) {
    if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
      // 확인하고 보냈는데도 다시 물으면, 그사이 분류 정책이 바뀌어 경고가 달라진 것이다.
      setWarn({ w: err.details as unknown as ServerWarnings, cart: cartSig, changed: confirm.categoryLimits !== undefined });
      return;
    }
    if (unknownOutcome(err)) {
      setUnanswered(true);
      toastError(err instanceof ApiError && err.status > 0 ? err : null, "서버에 연결할 수 없어 기록하지 못했어요. 다시 눌러 주세요.");
      // 확인 띠에서 보낸 것이면 띠를 그대로 두고 그 단추로 다시 보낸다.
      if (!warn) requestAnimationFrame(focusEntry);
      return;
    }
    // 처음 보낸 것이 기록됐다가 다른 자리에서 지워졌으면 이 요청 번호를 끝낸다. 다시 보내도 같은 답만 오므로 다음에는 새 번호로.
    if (err instanceof ApiError && err.code === "REQUEST_DELETED") {
      request.current = null;
      setUnanswered(false);
    }
    closeWarn();
    if (err instanceof ApiError && err.code === "PRODUCT_GONE") {
      const ids = (err.details?.productIds as number[] | undefined) ?? [];
      const names = lines.filter((l) => l.productId !== null && ids.includes(l.productId)).map((l) => l.name);
      if (names.length) return toastError(null, `지워진 상품이 있어요: ${names.join(", ")}. 빼고 다시 담아 주세요.`);
    }
    toastError(err);
  }

  function submit() {
    if (blocked || lockedRef.current) return;
    if (searching) return toastInfo(searching);
    // 이미 묻는 중이면 한 번 더 보내지 않고 확인 단추로.
    if (warn) return barRef.current?.focus();
    void once(() => send({}));
  }

  function confirmWarn() {
    if (!warn || lockedRef.current) return;
    if (blocked ?? searching) return toastInfo((blocked ?? searching)!);
    void once(() => send({ categoryLimits: warn.w.violations, lifeloveRepeat: warn.w.lifeloveRepeat !== null }));
  }

  useCartShortcuts({
    undo: () => edit({ type: "undo" }),
    redo: () => edit({ type: "redo" }),
    submit,
    focusEntry,
  });

  const [added, setAdded] = useState<{ key: string } | null>(null);
  function add(p: Product, quantity: number) {
    products.seen(p);
    edit({ type: "add", line: { productId: p.id, name: p.name, category: p.category, price: p.price }, quantity });
    if (!lockedRef.current) setAdded({ key: lineKey({ productId: p.id }) });
  }

  return (
    <>
      {/* 보내는 동안에는 담기·수량을 잠근다. */}
      <fieldset aria-label="담기" disabled={locked} className="m-0 flex min-h-0 min-w-0 flex-col gap-3 border-0 p-0">
        {s && s.customer.status !== "지원" && (
          <Note tone="red" role="alert" className="shrink-0">
            지금 {s.customer.status} 상태인 고객이에요. 지원 중인 고객에게만 제공할 수 있어요.
          </Note>
        )}
        {status.isError && !s && (
          <Note tone="red" role="alert" className="shrink-0">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              고객 정보를 불러오지 못했어요.
              <Button size="sm" onClick={() => void status.refetch()} pending={status.isFetching}>
                다시 불러오기
              </Button>
            </span>
          </Note>
        )}
        {unanswered ? (
          <Note tone="yellow" role="alert" className="shrink-0">
            방금 보낸 기록의 답을 받지 못했어요. 다시 누르면 같은 기록인지 확인해요.
          </Note>
        ) : (
          s?.visitedThisMonth && (
            <Note tone="red" role="alert" className="shrink-0">
              {`이번 달 ${monthDay(s.visitedThisMonth)}에 이미 받아 갔어요. `}
              {/* 좁아서 줄이 바뀌면 문장 사이에서. */}
              <span className="inline-block">한 달에 한 번만 제공할 수 있어요.</span>
            </Note>
          )
        )}
        <CustomerCard status={s} failed={status.isError} />
        <ProductEntry ref={entryRef} customerName={name} onAdd={add} onBusyChange={setEntryBusy} />
        <CartTable cart={visitor.cart} dispatch={edit} violations={violations} added={added} onBarcode={(code) => entryRef.current?.scan(code)} onLostFocus={focusEntry} />
      </fieldset>

      <aside aria-label="점수와 기록" className="flex min-h-0 min-w-0 flex-col gap-3">
        {/* 창이 낮아도 기록 단추는 늘 보이게, 위쪽만 넘긴다. */}
        <fieldset disabled={locked} className="-m-1 flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto border-0 p-1">
          <ScoreCard total={total} parts={parts} />
          <LimitChips chips={chips} />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-toast bg-surface px-3.5 py-3 text-[13px] shadow-card">
            <Checkbox
              name="lifelove"
              className="text-[14.5px] font-semibold"
              checked={visitor.lifelove}
              onChange={(e) => !lockedRef.current && setLifelove(e.target.checked)}
            >
              생명사랑
            </Checkbox>
            {s && (s.lifeloveThisQuarter ? <Tag tone="yellow">이번 분기에 이미 받음</Tag> : <span className="text-mut">이번 분기에 아직 안 받음</span>)}
          </div>
          <NoteField id={`provision-note-${visitor.customerId}`} value={visitor.note} onChange={(v) => !lockedRef.current && setNote(v)} />
        </fieldset>
        {warn ? (
          <RecordBar
            ref={barRef}
            warnings={warn.w}
            customerName={name}
            changed={warn.changed}
            pending={locked}
            onBack={closeWarn}
            onConfirm={confirmWarn}
          />
        ) : (
          <div className="shrink-0">
            {blocked ? <Why>{blocked}</Why> : searching && <Why late>{searching}</Why>}
            <Button
              variant="primary"
              size="lg"
              className={wideButton}
              keys={["Ctrl", "Enter"]}
              onClick={submit}
              pending={locked}
              disabled={!!blocked}
            >
              <span className="num">제공 기록 · {formatPoints(total)}점</span>
            </Button>
          </div>
        )}
      </aside>
      {leave.dialog}
    </>
  );
}

/** 지금 고객 머리: 이름·상태·인적 사항, 지난 제공, 고객 비고. */
function CustomerCard({ status: s, failed }: { status: ProvisionStatus | undefined; failed: boolean }) {
  const c = s?.customer;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-panel bg-surface px-[18px] py-3.5 shadow-card">
      {/* 넓으면 이쪽이 남는 폭을 가져가 지난 제공이 오른쪽 끝에, 좁아 줄이 바뀌면 지난 제공이 왼쪽부터 시작한다. */}
      <div className="flex min-w-0 grow flex-wrap items-center gap-x-2.5 gap-y-1">
        <h2 className="text-[22px] leading-tight font-extrabold tracking-[-0.03em] text-forest">{c?.name ?? (failed ? "고객 정보 없음" : "불러오는 중…")}</h2>
        {c && <Tag tone={c.status === "지원" ? "green" : "neutral"}>{c.status}</Tag>}
        {c && (
          <span className="num text-[14px] text-ink2">
            {[c.gender, c.birth ? formatDay(c.birth) : "생년월일 없음", c.region1, c.phone ? formatPhone(c.phone) : "전화번호 없음"].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>
      {s && (
        <p className="num text-[13.5px] text-mut">
          {s.lastProvision ? (
            <>
              지난 제공 <b className="font-semibold text-ink">{formatDateTime(s.lastProvision.providedAt)}</b> · {formatPoints(s.lastProvision.total)}점
            </>
          ) : (
            "지난 제공 없음"
          )}
        </p>
      )}
      {c?.note && (
        <p className="mt-0.5 flex max-h-24 basis-full gap-[7px] overflow-y-auto rounded-[10px] bg-bg px-2.5 py-2 text-[13.5px] text-ink2">
          <Icon name="info" size={16} className="mt-0.5 shrink-0" />
          <span className="whitespace-pre-line">고객 비고: {c.note}</span>
        </p>
      )}
    </div>
  );
}
