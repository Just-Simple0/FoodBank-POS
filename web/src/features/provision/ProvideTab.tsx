import { useQueryClient } from "@tanstack/react-query";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { normalizeNote, provisionStatusKey, useCategoryPolicies, type Confirm, type CustomerHit, type Product, type ProvisionStatus } from "../../api/provision";
import { myTurn } from "../../api/turn";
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
import { dismissToast, toastInfo } from "../../components/toast";
import { alertBlocked } from "../../lib/alertSound";
import { cn } from "../../lib/cn";
import { formatCount, formatDateTime, formatDay, formatPhone } from "../../lib/format";
import { josa } from "../../lib/josa";
import { categoryViolations, formatPoints, isEan13, POINT_LIMIT, type Violation } from "../../lib/points";
import { hasRrn, stripRrn } from "../../lib/rrn";
import { isTouch } from "../../lib/touch";
import { CartTable } from "./CartTable";
import { cartCount, cartTotal, lineKey, type CartAction } from "./cart";
import { CATALOG_KEY, useCatalog } from "./catalog";
import { changeTexts } from "./changes";
import type { CounterSync, CounterView, CounterVisitor, NoteClash, Presence } from "./counterSync";
import { CustomerSearch, type CustomerSearchHandle, type Refusal } from "./CustomerSearch";
import { limitChips, pointParts, roomText, type ServerWarnings } from "./limits";
import { focusPanel } from "./NewProductPanel";
import { NoteField } from "./NoteField";
import { OverPanel } from "./OverPanel";
import { BAD_BARCODE, panelOpen, panelText, ProductEntry, SEARCHING, type EntryBusy, type ProductEntryHandle } from "./ProductEntry";
import { ChangedBar, RecordBar, Why, wideButton, type RecordBarHandle } from "./RecordBar";
import { cartSig, sameItems } from "./recordVisitor";
import { LimitChips, ScoreCard } from "./ScoreCard";
import { useCartShortcuts, useStrayDigits } from "./useCartShortcuts";
import { monthDay, monthlyText, putBack, recordNow, useCounter, useWatchCounter } from "./useCounter";
import { useLeaveGuard } from "./useLeaveGuard";
import { useOverLimitAlert } from "./useOverLimitAlert";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 고객을 바꿀 수 없는 까닭(바꾸면 하던 일이 끊긴다). */
const BUSY = "상품을 찾는 중이에요. 끝난 뒤에 고객을 바꿀 수 있어요.";
/** 상품 목록을 받지 못했을 때 다시 받는 간격. */
const CATALOG_RETRY_MS = 5_000;
/** 기록을 보내는 중. 이때 담은 것은 이 기록에 들어가지 않는다. */
const SENDING = "기록하는 중이라";

const nameOf = (v: CounterVisitor) => v.info?.customer.name ?? (v.id === null ? "불러오는 중…" : "볼 수 없는 고객");
/** 다른 PC에서 이 고객을 연 직원들. 같은 직원의 다른 PC면 이름 대신 PC 이름. */
function othersText(others: readonly Presence[], meId: number): string {
  const names = [...new Set(others.map((o) => (o.user.id === meId ? o.device.name : o.user.name)))];
  return names.length > 1 ? `${names[0]} 외 ${names.length - 1}명` : (names[0] ?? "");
}

export function ProvideTab() {
  const me = useActiveMe();
  const { sync, view } = useCounter();
  useWatchCounter(sync);
  const { visitors } = view;
  const searchRef = useRef<CustomerSearchHandle>(null);
  const entryRef = useRef<ProductEntryHandle>(null);
  const qc = useQueryClient();
  const [, setParams] = useSearchParams();
  // 상품이 바뀌었으면(이 PC든 다른 PC든) 미리 받아 둔 목록을 새로 받는다. 받지 못했으면 창구의 답이 올 때마다(view) 보고 간격을 두고 다시 받는다.
  const tag = useCatalog()?.tag;
  const asked = useRef({ products: "", at: 0 });
  useEffect(() => {
    const { products } = view;
    if (products === null || products === tag || qc.getQueryState(CATALOG_KEY)?.fetchStatus !== "idle") return;
    const now = performance.now();
    if (asked.current.products === products && now - asked.current.at < CATALOG_RETRY_MS) return;
    asked.current = { products, at: now };
    void qc.invalidateQueries({ queryKey: CATALOG_KEY });
  }, [qc, tag, view]);
  // 담는 칸이 바코드를 찾는 중이거나 등록 칸이 열려 있으면 고객을 바꾸지 못하게 한다(바꾸면 그 일이 끊긴다). 대기에 넣는 것은 된다.
  const [panelBusy, setPanelBusy] = useState<string | null>(null);

  const active = visitors.find((v) => v.key === view.active) ?? null;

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
  }, [view]);

  // 화면을 열면 할 일이 있는 칸으로: 담던 고객이 있으면 상품 칸, 없으면 고객 찾기 칸(찾기 칸이 스스로 한다).
  const [startEmpty] = useState(!active);
  useChangeEffect(() => {
    if (!startEmpty) focusEntry();
  }, [startEmpty, focusEntry]);
  // 새로 고친 뒤에는 서버의 답이 와야 담던 고객이 다시 골라진다. 그사이 아무것도 치지 않았으면 상품 칸으로.
  const activeKey = view.active;
  const hadActive = useRef(activeKey !== null);
  useEffect(() => {
    if (hadActive.current || activeKey === null) return;
    hadActive.current = true;
    const at = document.activeElement;
    if (!at || at === document.body || (at instanceof HTMLInputElement && at.name === "customer-name" && at.value === "")) focusEntry();
  }, [activeKey, focusEntry]);
  // 담던 고객을 다른 자리에서 끝냈으면 담는 칸이 사라진다. 초점이 갈 곳을 잃었을 때만 찾기 칸으로 옮긴다.
  const { over } = view;
  useEffect(() => {
    if (over && (!document.activeElement || document.activeElement === document.body)) focusSearch();
  }, [over, focusSearch]);
  /** 화면을 연 뒤인지. 열 때 이미 기다리던 고객은 움직이지 않고, 그 뒤에 넣은 고객만(빈 대기의 첫 고객도) 움직여 들어온다. */
  const opened = useRef(false);
  const { ready } = view;
  useEffect(() => {
    opened.current = ready;
  }, [ready]);

  const cardOf = (key: number | undefined) => document.querySelector<HTMLElement>(`[data-visitor="${key}"]`);
  // 초점이 있던 대기 고객을 남이 끝내면 초점이 갈 곳을 잃는다. 그 자리의 옆 고객으로, 없으면 찾기 칸으로.
  const focused = useRef<number | null>(null);
  const shown = useRef(visitors);
  useEffect(() => {
    const at = shown.current.findIndex((v) => v.key === focused.current);
    shown.current = visitors;
    if (at < 0 || visitors.some((v) => v.key === focused.current)) return;
    focused.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const next = cardOf((visitors[at] ?? visitors.at(-1))?.key);
    if (next) next.focus();
    else focusSearch();
  }, [visitors, focusSearch]);

  /**
   * 대기에 넣기. 넣을 수 없으면 까닭을 돌려준다(찾기 칸에 뜬다).
   * 넣기만 하고 고르지는 않는다. 초점은 찾기 칸에 그대로 남아, 고객이 이어서 와도 다음 이름을 바로 친다.
   */
  function addVisitor(c: CustomerHit): Refusal | void {
    const there = visitors.find((v) => v.customerId === c.id);
    if (there) {
      cardOf(there.key)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
      return { kind: "note", text: `${c.name}님은 이미 대기에 있어요.`, clear: true };
    }
    // 고를 때 목록 옆에 미리 본 정보. 보통은 와 있어 바로 가린다. 아직 못 받았으면 먼저 넣고 서버가 가린다(안 되면 알림이 뜨고 빠진다).
    const info = qc.getQueryData<ProvisionStatus>(provisionStatusKey(c.id));
    // 막힌 순간(#40) 4: 이번 달에 이미 받은 고객. 대기에 넣지 않고 날짜와 함께 알린다.
    if (info?.visitedThisMonth) {
      alertBlocked();
      return { kind: "note", text: monthlyText(c.name, info.visitedThisMonth) };
    }
    // 대기가 길어 넘치면 방금 넣은 고객이 보이게.
    let key: number | undefined;
    focusAfterQueue(() => cardOf(key)?.scrollIntoView?.({ block: "nearest", inline: "nearest" }));
    const partial: ProvisionStatus = { customer: { ...c, status: "지원", address: "", note: "" }, lastVisit: null, visitedThisMonth: null, lifeloveThisQuarter: false, quarter: "", lastProvision: null };
    key = sync.addVisitor(c.id, { info: info ?? partial, partial: !info });
  }

  /** 초점이 찾기 칸에 있을 때 찍힌 바코드. 담는 고객이 있으면 그 고객에게 담고, 없으면 먼저 고르게 한다. */
  function scanned(code: string): Refusal | void {
    if (!isEan13(code)) {
      // 상품 칸에서 잘못 읽힌 것과 같다(#40 1).
      alertBlocked();
      return { kind: "error", text: BAD_BARCODE };
    }
    if (!active) {
      return { kind: "note", text: visitors.length > 0 ? `담을 고객을 먼저 골라 주세요.\n${isTouch() ? "대기 고객을 누르면 돼요." : "빈 찾기 칸에서 ↓로 대기 고객에 가서 Enter를 누르면 돼요."}` : "고객을 먼저 대기에 넣고 골라 주세요." };
    }
    if (sync.job(active.key).sending || !entryRef.current) return { kind: "note", text: "기록하는 중이라 아직 담지 않았어요. 끝난 뒤에 다시 찍어 주세요.", afterRecord: true };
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
    const i = visitors.findIndex((v) => String(v.key) === (e.target as HTMLElement).dataset.visitor) + d;
    if (i < 0) focusSearch();
    else cardOf(visitors[i]?.key)?.focus();
  }

  /** 대기에서 뺀 뒤 초점: 담던 고객을 뺐으면 고객 찾기 칸, 다른 고객을 뺐으면 그다음 고객. */
  function removeVisitor(key: number) {
    // "이미 대기에 있어요" 같은 안내가 빠진 고객을 가리킨 채 남지 않게.
    searchRef.current?.clearNote();
    focused.current = null;
    const i = visitors.findIndex((v) => v.key === key);
    const next = view.active === key ? undefined : (visitors[i + 1] ?? visitors[i - 1]);
    sync.removeVisitor(key);
    return () => {
      const el = next && cardOf(next.key);
      if (el) el.focus();
      else focusSearch();
    };
  }

  const hint = (
    <>
      <span className="touch:hidden">{"대기 고객을 누르거나, 빈 찾기 칸에서 ↓로 가서\nEnter를 누르면 담을 수 있어요."}</span>
      <span className="hidden touch:inline">대기 고객을 누르면 담을 수 있어요.</span>
    </>
  );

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
            대기 고객 <span aria-live="polite" className="num text-[15px] font-normal text-mut">{visitors.length}명</span>
          </h2>
          <CustomerSearch ref={searchRef} label="고객 찾기" buttonLabel="대기에 넣기" wide onPick={addVisitor} onScan={scanned} onDown={() => cardOf(visitors[0]?.key)?.focus()} autoFocus={startEmpty} />
        </div>
        {visitors.length > 0 ? (
          <ul
            aria-label="대기 고객"
            data-fade-last=""
            onKeyDown={onQueueKeyDown}
            className="relative -m-1 flex min-h-0 min-w-0 gap-2 overflow-x-auto overscroll-contain p-1 @min-[1180px]:flex-1 @min-[1180px]:flex-col @min-[1180px]:overflow-x-visible @min-[1180px]:overflow-y-auto"
          >
            <MotionList initial={opened.current}>
              {visitors.map((v) => (
                <QueueItem
                  key={v.customerId}
                  place={visitors.map((x) => x.customerId).join()}
                  visitor={v}
                  others={view.link === "off" ? "" : othersText(v.others, me.user.id)}
                  sending={sync.job(v.key).sending}
                  asking={sync.job(v.key).ask !== null}
                  selected={v.key === view.active}
                  onSelect={() => {
                    if (v.key === view.active) return focusEntry();
                    if (panelBusy) return toastInfo(panelBusy);
                    focusAfterQueue(focusEntry);
                    searchRef.current?.clearNote();
                    sync.select(v.key);
                  }}
                  removeLocked={(panelBusy !== null && v.key === view.active) || sync.job(v.key).sending}
                  onRemove={() => removeVisitor(v.key)}
                  onFocus={() => (focused.current = v.key)}
                  onBlur={(e) => {
                    // 다른 창으로 간 것뿐이면 초점은 그대로 있다.
                    if (document.activeElement !== e.target) focused.current = null;
                  }}
                />
              ))}
            </MotionList>
          </ul>
        ) : (
          <div className="flex items-center justify-center gap-2.5 rounded-toast bg-surface px-2 py-3 text-center text-[13.5px] text-mut @min-[1180px]:flex-col @min-[1180px]:py-7">
            <GiftBox size={34} outline />
            <p className="keep-lines">{ready ? "온 고객 이름을 찾아 넣으면\n고객마다 따로 담아요." : "대기 고객을 불러오는 중이에요…"}</p>
          </div>
        )}
      </section>

      {active ? (
        <VisitorPanel
          key={active.customerId}
          sync={sync}
          view={view}
          visitor={active}
          meId={me.user.id}
          entryRef={entryRef}
          focusEntry={focusEntry}
          onBusyChange={setPanelBusy}
          onDone={() => {
            // 기다리는 고객이 더 있어도 저절로 고르지 않는다. 고객이 이어서 오면 바로 이름을 치게 찾기 칸으로.
            focusSearch();
            searchRef.current?.clearNote(true);
          }}
        />
      ) : (
        <NoVisitor waiting={visitors.length > 0} focusSearch={focusSearch}>
          {over ? (
            <OverPanel
              over={over}
              meId={me.user.id}
              next={visitors.length > 0 && hint}
              onPutBack={() => {
                focusAfterQueue(focusEntry);
                const back = myTurn();
                putBack(sync, (_key, existed) => existed && void back().then(() => toastInfo("다른 자리에서 먼저 다시 넣었어요. 지금 담긴 것을 확인해 주세요.")));
              }}
              onExchange={() => {
                sync.handoff = over.visitor.info?.customer ?? null;
                sync.dismissOver();
                setParams({ tab: "exchange" }, { replace: true });
              }}
              onClose={() => {
                sync.dismissOver();
                focusSearch();
              }}
            />
          ) : visitors.length > 0 ? (
            <EmptyState title="담을 고객을 골라 주세요">{hint}</EmptyState>
          ) : (
            <EmptyState title="지금 담을 고객이 없어요">{"고객 찾기에서 온 고객 이름을 찾아 대기에 넣고 고르면,\n그 고객에게 담을 수 있어요."}</EmptyState>
          )}
        </NoVisitor>
      )}
    </div>
  );
}

/** 아직 아무도 고르지 않은 화면. waiting이면 기다리는 고객이 있어 고르기만 하면 된다. */
function NoVisitor({ waiting, focusSearch, children }: { waiting: boolean; focusSearch: () => void; children: ReactNode }) {
  // 단추나 빈 곳에 초점이 있을 때 찍힌 바코드가 사라지거나 고객을 고르지 않게, 찾기 칸이 받아 먼저 고르라고 알린다.
  useStrayDigits(focusSearch);
  return (
    <>
      <section aria-label="담기" className="flex min-h-0 min-w-0 items-center justify-center overflow-y-auto rounded-panel bg-surface shadow-card">
        {children}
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
  others,
  sending,
  asking,
  place,
  selected,
  removeLocked,
  onSelect,
  onRemove,
  onFocus,
  onBlur,
}: {
  visitor: CounterVisitor;
  /** 다른 PC에서 담는 중인 직원. 없으면 빈 글자. */
  others: string;
  sending: boolean;
  /** 기록하려다 물을 것이 생겨 멈췄다. */
  asking: boolean;
  /** 대기 차례. 바뀌면 남은 고객이 자리를 채운다. */
  place: string;
  selected: boolean;
  removeLocked: boolean;
  onSelect: () => void;
  /** 뺀 뒤 초점을 옮기는 함수를 돌려준다. */
  onRemove: () => () => void;
  /** 이 고객(빼기 단추와 확인 창까지)에 초점이 오고 갈 때. */
  onFocus: () => void;
  onBlur: (e: FocusEvent) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const afterRemove = useRef<(() => void) | null>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const { info, lines, categories } = visitor;
  const name = nameOf(visitor);
  const called = info ? `${info.customer.name}님` : "이 고객";
  const count = cartCount(lines);
  const total = cartTotal(lines);
  return (
    <MotionItem
      place={place}
      onFocus={onFocus}
      onBlur={onBlur}
      className={cn(
        "relative w-[220px] shrink-0 rounded-toast transition-colors duration-150 ease-out @min-[1180px]:w-auto",
        selected ? "bg-mint shadow-[inset_3px_0_0_var(--pine)]" : "bg-surface shadow-card hover:bg-off",
      )}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        data-visitor={visitor.key}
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
          {info ? `${formatDay(info.customer.birth)} · ` : ""}
          {count > 0 ? `${formatCount(count)}개 담음` : "아직 안 담음"}
          {/* 기다리는 사이 지원이 멈춘 고객. 골라 보기 전에도 보이게. */}
          {info && info.customer.status !== "지원" && <Tag tone="red">{info.customer.status}</Tag>}
          {info?.visitedThisMonth && !sending && <Tag tone="yellow">이번 달 받음</Tag>}
          {!selected && (sending ? <Tag>기록하는 중</Tag> : asking && <Tag tone="yellow">확인 필요</Tag>)}
          {others && (
            <span className="ml-auto inline-flex min-w-0 items-center gap-[5px] font-semibold text-pine [animation:overlay-in_var(--dur-base)_var(--ease-out-quick)_both]">
              <Dot />
              <span className="truncate">{others} 담는 중</span>
            </span>
          )}
        </span>
        <PointBox line parts={pointParts(lines, [], categories)} className="w-full" />
      </button>
      <IconButton
        ref={removeRef}
        icon="x"
        size="sm"
        label={`${info?.customer.name ?? "고객"} 대기에서 빼기`}
        className="absolute top-3 right-2.5"
        disabled={removeLocked}
        onClick={() => {
          if (lines.length || others) setConfirm(true);
          else requestAnimationFrame(onRemove());
        }}
      />
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`${josa(called, "을/를")} 대기에서 뺄까요?`}
        description={<span className="keep-lines">{[others && `${/PC$/.test(others) ? `${others}에서` : `${others}님이`} 담는 중이에요.`, lines.length && `담아 둔 물품 ${lines.length}가지도 함께 지워져요. 다시 넣으면 처음부터 담아요.`].filter(Boolean).join("\n")}</span>}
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

const Dot = () => <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-leaf" />;

/** 담는 판(가운데)과 점수·기록(오른쪽). */
function VisitorPanel({
  sync,
  view,
  visitor,
  meId,
  entryRef,
  focusEntry,
  onBusyChange,
  onDone,
}: {
  sync: CounterSync;
  view: CounterView;
  visitor: CounterVisitor;
  meId: number;
  entryRef: React.RefObject<ProductEntryHandle | null>;
  focusEntry: () => void;
  /** 고객을 바꿀 수 없는 까닭. 없으면 null. */
  onBusyChange: (why: string | null) => void;
  /** 이 고객을 연 채로 기록이 끝났다. */
  onDone: () => void;
}) {
  const qc = useQueryClient();
  const policies = useCategoryPolicies();
  const { key, info: s, lines, categories } = visitor;
  // 보내는 중인지, 확인받을 것이 있는지. 다른 고객으로 옮겼다 돌아와도 이어지게 창구 상태에 둔다.
  const { sending, unanswered, ask } = sync.job(key);
  const barRef = useRef<RecordBarHandle>(null);
  const noteRef = useRef<SharedNoteHandle>(null);
  // 서버에 묻는 중이거나 등록 칸이 열려 있을 때 기록하면 그 물품이 빠진다.
  const [entryBusy, setEntryBusy] = useState<EntryBusy>(null);

  const total = cartTotal(lines);
  const violations: Violation[] = useMemo(() => categoryViolations(lines, policies.data ?? []), [lines, policies.data]);
  // 막힌 순간(#40) 3: 합계가 30점을 넘거나(기록이 막힘) violations가 생김(기록할 때 물음). 담는 동안 바로 바뀐다.
  useOverLimitAlert(lines, total, violations, view.mine);
  const pointsOver = total > POINT_LIMIT;
  const parts = useMemo(() => pointParts(lines, violations, categories), [lines, violations, categories]);
  const chips = useMemo(() => limitChips(lines, policies.data ?? [], categories), [lines, policies.data, categories]);
  const name = s?.customer.name ?? "이 고객";
  const others = view.link === "off" ? "" : othersText(visitor.others, meId);

  const blocked = !s
    ? visitor.id === null
      ? "고객 정보를 불러오는 중이에요."
      : "지금은 볼 수 없는 고객이에요. 대기에서 빼 주세요."
    : s.customer.status !== "지원"
      ? `지원 중인 고객이 아니에요(${s.customer.status}).`
      : s.visitedThisMonth && !unanswered && !sending
        ? "이번 달에 이미 받아 간 고객이에요."
        : panelOpen(entryBusy)
          ? `${panelText(entryBusy)} 등록하거나 닫으면 기록할 수 있어요.`
          : lines.length === 0
            ? "담은 물품이 없어요."
            : pointsOver
              ? `합계가 ${POINT_LIMIT}점을 넘어요. 물품을 빼 주세요.`
              : lines.some((l) => l.productId === null)
                ? "지워진 상품이 있어요. 빼고 다시 담아 주세요."
                : view.link === "off"
                  ? "다시 연결되면 기록할 수 있어요."
                  : null;
  // 찾는 것은 잠깐이다. 단추를 흐리게 하면 그때마다 깜빡이므로 모습은 두고, 그 사이 누르면 까닭을 알린다.
  const searching = entryBusy === "scan" || entryBusy === "search" ? SEARCHING[entryBusy] : null;

  useEffect(
    () => onBusyChange(panelOpen(entryBusy) ? `${panelText(entryBusy)} 등록하거나 닫은 뒤에 고객을 바꿀 수 있어요.` : entryBusy ? BUSY : null),
    [onBusyChange, entryBusy],
  );
  useEffect(() => () => onBusyChange(null), [onBusyChange]);
  /** 담은 것 바꾸기. 바로 보이고 서버에는 뒤에서 보낸다. 기록을 보내는 중이면 아무 일도 없다. */
  const edit = (a: CartAction) => {
    if (a.type === "setQty") sync.setQty(key, a.key, a.quantity);
    else if (a.type === "remove") sync.removeLine(key, a.key);
    else if (a.type === "clear") sync.clear(key);
    else if (a.type === "undo") sync.undo(key);
    else if (a.type === "redo") sync.redo(key);
  };

  // 담은 것과 비고는 창구에 그대로 있지만, 등록 칸에 적던 것은 떠나면 사라진다. 교환처럼 묻는다.
  const leave = useLeaveGuard({
    when: panelOpen(entryBusy),
    sending: entryBusy === "save",
    title: "적던 새 상품을 버릴까요?",
    description: "아직 등록하지 않은 상품이 사라져요. 담아 둔 물품은 그대로 남아요.",
    onStay: () => focusPanel() || focusEntry(),
  });

  const sig = cartSig(visitor);
  const changes = useMemo(() => (ask?.kind === "changed" ? changeTexts(ask.seen, visitor) : []), [ask, visitor]);
  // 한도를 확인하는 사이 담은 것이 바뀌면 띠를 닫고 다시 기록하게 한다. 바뀐 것을 묻는 사이 도로 같아졌으면 물을 것이 없다.
  const stale = !sending && ((ask?.kind === "limits" && ask.cart !== sig) || (ask?.kind === "changed" && changes.length === 0));
  useEffect(() => {
    if (!stale) return;
    sync.setJob(key, { ask: null });
    toastInfo("확인하는 사이 담은 내용이 바뀌었어요. 다시 기록해 주세요.", "cart-changed");
    if (document.activeElement === document.body) focusEntry();
  }, [stale, sync, key, focusEntry]);

  function closeAsk() {
    sync.setJob(key, { ask: null });
    // 띠가 사라진 다음 화면에서 옮긴다.
    requestAnimationFrame(focusEntry);
  }

  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  async function send(confirm: Confirm) {
    // 적던 비고도 함께 보낸다.
    noteRef.current?.commit();
    const r = await recordNow(qc, sync, key, confirm);
    // 끝나기 전에 다른 고객이나 화면으로 옮겼으면 초점을 건드리지 않는다.
    if (r.type === "recorded") {
      if (sync.snapshot().active === null) onDone();
    } else if (alive.current && r.type !== "asked" && r.type !== "busy" && !sync.job(key).ask) requestAnimationFrame(focusEntry);
  }

  /** 화면이 아는 경고(분류 한도, 생명사랑 겹침). 서버에 다녀오지 않고 먼저 묻는다. 정책이 그사이 바뀌었으면 서버가 다시 묻는다. */
  const warnings: ServerWarnings | null =
    violations.length || (visitor.lifelove && s?.lifeloveThisQuarter) ? { violations, lifeloveRepeat: visitor.lifelove && s?.lifeloveThisQuarter ? { quarter: s.quarter } : null } : null;
  /** 30점이 안 되면 한 번 알린다(#99). 막지는 않는다. */
  const room = roomText(total);
  /** told: 덜 담은 것은 앞의 띠에서 이미 알렸다. */
  function askOrSend(told = false) {
    // 답을 못 받은 그대로 다시 보내는 것이면 그때 확인받은 것으로 보낸다. 그 뒤에 담은 것이 달라졌으면 새로 묻는다.
    const { body } = sync.job(key);
    if (unanswered && body && sameItems(body, visitor)) void send(body.confirm);
    else if (warnings || (room && !told)) sync.setJob(key, { ask: { kind: "limits", w: warnings ?? { violations: [], lifeloveRepeat: null }, cart: sig, changed: false } });
    else void send({});
  }
  function submit() {
    if (blocked || sync.job(key).sending) return;
    // 다시 눌렀으니 「다시 기록해 주세요」는 끝난 말이다. 남아 있으면 기록된 뒤에 또 누르게 된다.
    dismissToast("cart-changed");
    if (searching) return toastInfo(searching);
    // 보낼 수 없는 비고를 두고 기록하면 적은 것이 조용히 빠진다.
    if (noteRef.current?.stop()) return toastInfo("비고에 주민등록번호가 있어요. 지우고 기록해 주세요.");
    // 이미 묻는 중이면 한 번 더 보내지 않고 확인 단추로.
    if (ask) return barRef.current?.focus();
    askOrSend();
  }
  function confirmAsk() {
    if (!ask || sync.job(key).sending) return;
    if (blocked ?? searching) return toastInfo((blocked ?? searching)!);
    if (noteRef.current?.stop()) return toastInfo("비고에 주민등록번호가 있어요. 지우고 기록해 주세요.");
    // 보여 준 경고만 승인해서 보낸다.
    if (ask.kind === "limits") void send(confirmOf(ask.w));
    else askOrSend(true);
  }

  useCartShortcuts({
    undo: () => edit({ type: "undo" }),
    redo: () => edit({ type: "redo" }),
    submit,
    focusEntry,
  });

  const [added, setAdded] = useState<{ key: string } | null>(null);
  function add(p: Product, quantity: number) {
    const ok = sync.addLine(key, p, quantity);
    if (ok) setAdded({ key: lineKey({ productId: p.id }) });
    return ok;
  }

  return (
    <>
      <section aria-label="담기" className="flex min-h-0 min-w-0 flex-col gap-3">
        {s && s.customer.status !== "지원" && (
          <Note tone="red" role="alert" className="shrink-0">
            지금 {s.customer.status} 상태인 고객이에요. 지원 중인 고객에게만 제공할 수 있어요.
          </Note>
        )}
        {unanswered ? (
          <Note tone="yellow" role="alert" className="shrink-0">
            방금 보낸 기록의 답을 받지 못했어요. 다시 누르면 같은 기록인지 확인해요.
          </Note>
        ) : (
          s?.visitedThisMonth &&
          !sending && (
            <Note tone="red" role="alert" className="shrink-0">
              {`이번 달 ${monthDay(s.visitedThisMonth)}에 이미 받아 갔어요. `}
              {/* 좁아서 줄이 바뀌면 문장 사이에서. */}
              <span className="inline-block">한 달에 한 번만 제공할 수 있어요.</span>
            </Note>
          )
        )}
        <CustomerCard visitor={visitor} />
        {/* 기록을 보내는 동안에도 칸은 열어 둔다. 찍힌 바코드가 갈 곳을 잃지 않고, 담지 않았다고 알린다. */}
        <ProductEntry
          ref={entryRef}
          customerName={name}
          onAdd={add}
          onBusyChange={setEntryBusy}
          hold={sending ? SENDING : null}
          aside={
            others && (
              <p className="flex shrink-0 items-center gap-[7px] text-[13.5px] text-mut [animation:overlay-in_var(--dur-base)_var(--ease-out-quick)_both]">
                <Dot />
                <span>
                  <b className="font-semibold text-pine">{/PC$/.test(others) ? `${others}에서` : `${others}님`}</b>도 담고 있어요. 같이 담아도 돼요.
                </span>
              </p>
            )
          }
        />
        <fieldset disabled={sending} className="m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0">
          <CartTable
            cart={{ lines, ...sync.history(key) }}
            dispatch={edit}
            violations={violations}
            categories={categories}
            seen={ask?.kind === "changed" ? ask.seen.lines : undefined}
            added={added}
            remote={view.remote}
            onBarcode={(code) => entryRef.current?.scan(code)}
            onLostFocus={focusEntry}
          />
        </fieldset>
      </section>

      <aside aria-label="점수와 기록" className="flex min-h-0 min-w-0 flex-col gap-3">
        {/* 창이 낮아도 기록 단추는 늘 보이게, 위쪽만 넘긴다. */}
        <fieldset disabled={sending} className="-m-1 flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto border-0 p-1">
          <ScoreCard total={total} parts={parts} />
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-toast bg-surface px-3.5 py-3 text-[13px] shadow-card">
            <Checkbox name="lifelove" className="text-[14.5px] font-semibold" checked={visitor.lifelove} onChange={(e) => sync.setLifelove(key, e.target.checked)}>
              생명사랑
            </Checkbox>
            {s && !visitor.partial && (s.lifeloveThisQuarter ? <Tag tone="yellow">이번 분기에 이미 받음</Tag> : <span className="text-mut">이번 분기에 아직 안 받음</span>)}
          </div>
          <SharedNote ref={noteRef} sync={sync} visitor={visitor} clash={view.noteClash.get(key)} />
          <LimitChips chips={chips} />
        </fieldset>
        {ask?.kind === "limits" ? (
          <RecordBar ref={barRef} warnings={ask.w} room={room} customerName={name} changed={ask.changed} pending={sending} onBack={closeAsk} onConfirm={confirmAsk} />
        ) : ask?.kind === "changed" ? (
          <ChangedBar
            ref={barRef}
            changes={changes}
            asked={ask}
            // 누가 바꿨는지는 지금 함께 담는 직원이 한 사람일 때만 안다.
            who={visitor.others.length === 1 && visitor.others[0]!.user.id !== meId ? visitor.others[0]!.user.name : null}
            from={cartTotal(ask.seen.lines)}
            to={total}
            room={room}
            pending={sending}
            onBack={closeAsk}
            onConfirm={confirmAsk}
          />
        ) : (
          <div className="shrink-0">
            {blocked && !sending ? <Why>{blocked}</Why> : searching && <Why late>{searching}</Why>}
            <Button variant="primary" size="lg" className={wideButton} keys={["Ctrl", "Enter"]} onClick={submit} pending={sending} disabled={!!blocked && !sending}>
              <span className="num">제공 기록 · {formatPoints(total)}점</span>
            </Button>
          </div>
        )}
      </aside>
      {leave.dialog}
    </>
  );
}

/** 덜 담은 것만 물었으면 서버에 확인했다고 할 것이 없다. */
const confirmOf = (w: ServerWarnings): Confirm => (w.violations.length || w.lifeloveRepeat ? { categoryLimits: w.violations, lifeloveRepeat: w.lifeloveRepeat !== null } : {});

/** 치기를 멈추고 이만큼 지나면 다른 PC에도 보낸다. */
const NOTE_WAIT_MS = 700;
interface SharedNoteHandle {
  /** 기록하기 바로 전에: 적던 것을 보낸다. */
  commit: () => void;
  /** 받지 않는 글(주민번호 모양)이 적혀 있으면 그 칸으로 가고 true. */
  stop: () => boolean;
}
/**
 * 모든 PC가 함께 보는 이번 제공 비고. 치는 글자는 내 것이고, 멈추거나 칸을 떠나거나 기록할 때 보낸다.
 * 남이 먼저 고쳤으면 어느 쪽도 지우지 않고 알린다: 내 글은 칸에 두고, 그 비고를 아래에 보여 고르게 한다.
 */
const SharedNote = forwardRef<SharedNoteHandle, { sync: CounterSync; visitor: CounterVisitor; clash: NoteClash | undefined }>(function SharedNote({ sync, visitor, clash }, ref) {
  const { key, note } = visitor;
  const [text, setText] = useState(clash?.mine ?? note);
  /** 칸의 글이 어느 비고에서 시작했는지(서버에서 본 것이나 내가 보낸 것). */
  const from = useRef(clash?.note ?? note);
  const focused = useRef(false);
  const latest = useRef(text);
  latest.current = text;

  const clashed = useRef(clash);
  clashed.current = clash;

  /** decided: 부딪힌 것을 보고 정했다(「내 글로 두기」, 기록). 그 전에는 저절로 남의 비고를 덮지 않는다. */
  const commit = useCallback((decided = false, leaving = false) => {
    if (clashed.current && !decided) return;
    let next = normalizeNote(latest.current);
    // 떠나면 칸의 글이 사라지니 그 부분만 빼고 남긴다.
    if (leaving && hasRrn(next)) next = stripRrn(next);
    // 주민번호 모양은 서버도 받지 않는다. 칸 아래에 알리고 있으니 보내지 않는다.
    if (next === from.current || hasRrn(next) || sync.job(key).sending) return;
    sync.setNote(key, next, from.current);
    from.current = next;
  }, [sync, key]);
  const id = `provision-note-${visitor.customerId}`;
  useImperativeHandle(
    ref,
    () => ({
      commit: () => commit(true),
      stop: () => {
        const bad = hasRrn(normalizeNote(latest.current));
        if (bad) document.getElementById(id)?.focus();
        return bad;
      },
    }),
    [commit, id],
  );
  useEffect(() => {
    const t = setTimeout(() => commit(), NOTE_WAIT_MS);
    return () => clearTimeout(t);
  }, [text, commit]);
  // 다른 고객이나 화면으로 옮길 때.
  useEffect(
    () => () => {
      if (clashed.current) sync.keepNote(key, latest.current);
      else commit(false, true);
    },
    [commit, sync, key],
  );

  // 남이 고친 비고. 내가 고치지 않았고 칸에 커서가 없을 때만 따라간다(커서가 튀지 않게).
  const follow = useCallback(() => {
    if (focused.current || normalizeNote(latest.current) !== from.current || note === from.current) return;
    from.current = note;
    setText(note);
  }, [note]);
  useEffect(follow, [follow]);

  // 보낸 비고가 남의 것과 부딪혔다. 다음에 보내면 보고 고친 것이 된다.
  useEffect(() => {
    if (!clash) return;
    from.current = clash.note;
    // 치던 글이 어느새 같아졌으면 정할 것이 없다.
    if (normalizeNote(latest.current) === clash.note) sync.settleNote(key);
  }, [clash, sync, key, text]);

  return (
    <div
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        commit();
        follow();
      }}
    >
      <NoteField id={id} value={text} onChange={setText} />
      {clash && (
        <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-warn2">
          <span className="keep-lines min-w-0">{clash.note ? `다른 자리에서 비고를 먼저 고쳤어요: “${clash.note}”` : "다른 자리에서 비고를 지웠어요."}</span>
          <Button size="sm" onClick={() => setText(clash.note)}>
            {clash.note ? "그 비고로 바꾸기" : "비워 두기"}
          </Button>
          <Button size="sm" onClick={() => commit(true)}>
            내 글로 두기
          </Button>
        </div>
      )}
    </div>
  );
});

/** 지금 고객 머리: 이름·상태·인적 사항, 지난 제공, 고객 비고. */
function CustomerCard({ visitor }: { visitor: CounterVisitor }) {
  const { info: s, partial } = visitor;
  const c = s?.customer;
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-panel bg-surface px-[18px] py-3.5 shadow-card">
      {/* 넓으면 이쪽이 남는 폭을 가져가 지난 제공이 오른쪽 끝에, 좁아 줄이 바뀌면 지난 제공이 왼쪽부터 시작한다. */}
      <div className="flex min-w-0 grow flex-wrap items-center gap-x-2.5 gap-y-1">
        <h2 className="text-[22px] leading-tight font-extrabold tracking-[-0.03em] text-forest">{nameOf(visitor)}</h2>
        {c && <Tag tone={c.status === "지원" ? "green" : "neutral"}>{c.status}</Tag>}
        {c && (
          <span className="num text-[14px] text-ink2">
            {[c.gender, c.birth ? formatDay(c.birth) : "생년월일 없음", c.region1, c.phone ? formatPhone(c.phone) : "전화번호 없음"].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>
      {s && !partial && (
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
