import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
  normalizeNote,
  useCategoryPolicies,
  useExchange,
  useExchangeable,
  type Confirm,
  type CustomerHit,
  type Product,
  type Provision,
} from "../../api/provision";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { PointBox } from "../../components/PointBox";
import { Tag } from "../../components/Tag";
import { dismissToast, toastError, toastInfo, toastSuccess } from "../../components/toast";
import { categorySlots } from "../../lib/category";
import { formatDateTime, formatDay } from "../../lib/format";
import { categoryViolations, formatPoints, fromTenths, POINT_LIMIT, toTenths } from "../../lib/points";
import { CartTable, sameLines } from "./CartTable";
import { cartReducer, cartTotal, emptyCart, lineKey, type CartAction, type CartLine } from "./cart";
import { useCatalog } from "./catalog";
import { CustomerSearch, KeyHint } from "./CustomerSearch";
import { exchangeParts, limitChips, pointParts, type ServerWarnings } from "./limits";
import { NoteField } from "./NoteField";
import { focusPanel } from "./NewProductPanel";
import { panelOpen, panelText, ProductEntry, SEARCHING, type EntryBusy, type ProductEntryHandle } from "./ProductEntry";
import { RecordBar, Why, wideButton, type RecordBarHandle } from "./RecordBar";
import { diffText, LimitChips, ScoreCard } from "./ScoreCard";
import { useCartShortcuts } from "./useCartShortcuts";
import { useHandoff } from "./useCounter";
import { useCurrentProducts } from "./useCurrentProducts";
import { useLeaveGuard } from "./useLeaveGuard";
import { useOverLimitAlert } from "./useOverLimitAlert";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { useHoldRenew } from "../../lib/useHoldRenew";

/** 제공 기록의 품목을 장바구니 줄로. 같은 상품이 두 줄이면 합친다. */
function linesOf(p: Provision): CartLine[] {
  const out: CartLine[] = [];
  for (const i of p.items) {
    const base = i.productId !== null ? { productId: i.productId } : { productId: null, originalItemId: i.id };
    const key = lineKey(base);
    const have = out.find((l) => l.key === key);
    if (have) have.quantity += i.quantity;
    else out.push({ ...base, key, name: i.name, category: i.category, price: i.price, quantity: i.quantity });
  }
  // 지워진 상품 줄은 다시 담을 수 없으니 원래 수량보다 늘릴 수도 없다(서버도 막는다).
  for (const l of out) if (l.productId === null) l.max = l.quantity;
  return out;
}

export function ExchangeTab() {
  const handed = useHandoff();
  useCatalog(true);
  const [customer, setCustomer] = useState<CustomerHit | null>(handed);
  useHoldRenew(customer !== null);
  const [selected, setSelected] = useState<Provision | null>(null);
  const [dirty, setDirty] = useState(false);
  const [sending, setSending] = useState(false);
  const list = useExchangeable(customer?.id ?? null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusRows = useRef<(() => void) | null>(null);
  /** 목록이 보이면 초점을 둘 줄. 편집을 닫고 돌아오면 그 제공, 고객을 막 골랐으면 첫 줄. */
  const focusOn = useRef<number | "first" | null>(handed ? "first" : null);
  const [focusAsk, setFocusAsk] = useState(0);
  const focusWhenShown = (target: number | "first") => {
    focusOn.current = target;
    setFocusAsk((n) => n + 1);
  };
  /** 편집 화면의 상품 칸으로. 「계속 고치기」로 돌아올 때 쓴다. */
  const focusEditor = useRef<(() => void) | null>(null);
  const leave = useLeaveGuard({
    when: dirty,
    sending,
    title: "바꾼 내용을 버릴까요?",
    description: "아직 기록하지 않은 교환 내용이 사라져요.",
    onDiscard: () => setDirty(false),
    onStay: () => focusPanel() || focusEditor.current?.(),
  });

  /** 편집을 닫고 그 제공의 줄로(사라졌으면 첫 줄로) 초점을 돌린다. */
  function closeEditor() {
    focusWhenShown(selected?.id ?? "first");
    setDirty(false);
    setSelected(null);
  }

  // 목록이 그려진 다음에 옮긴다. 불러오지 못했으면 「다시 불러오기」로. 기다리는 사이 다른 칸으로 갔으면 뺏지 않는다.
  const listState = !customer || selected ? null : list.isPending ? "loading" : list.isError && !list.data ? "error" : "ready";
  useEffect(() => {
    if (listState !== "ready" && listState !== "error") return;
    const target = focusOn.current;
    focusOn.current = null;
    if (target === null) return;
    const at = document.activeElement;
    const stillThere = !at || at === document.body || (at instanceof HTMLInputElement && at.value === customer?.name);
    if (!stillThere) return;
    if (listState === "error") return listRef.current?.querySelector<HTMLElement>("button")?.focus();
    const row = listRef.current?.querySelector(`[data-provision="${target}"]`)?.closest("tr");
    if (row) row.focus();
    else focusRows.current?.();
  }, [listState, customer, focusAsk]);

  const days = list.data?.days ?? 50;

  if (customer && selected)
    return (
      <>
        <ExchangeEditor
          key={`${selected.id}:${selected.version}`}
          customer={customer}
          provision={selected}
          onDirtyChange={setDirty}
          onSendingChange={setSending}
          onBack={() => leave.guard(closeEditor)}
          focusRef={focusEditor}
          onDone={closeEditor}
        />
        {leave.dialog}
      </>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3.5">
      <div className="flex shrink-0 flex-wrap items-end gap-x-[18px] gap-y-3">
        <CustomerSearch
          label="교환할 고객"
          showLabel
          buttonLabel="고르기"
          wide
          keepName={customer?.name ?? ""}
          autoFocus={!customer}
          className="w-[360px] max-w-full"
          onPick={(c) => {
            focusWhenShown("first");
            setCustomer(c);
          }}
        />
        {customer && (
          <div className="flex min-h-11.5 min-w-0 flex-1 basis-[380px] flex-wrap items-center gap-x-2.5 gap-y-1 rounded-ctl-lg bg-surface px-[18px] py-2 shadow-card">
            <h2 className="text-[22px] leading-tight font-extrabold tracking-[-0.03em] text-forest">{customer.name}</h2>
            {/* 찾기 목록에는 지원 중인 고객만 나온다. */}
            <Tag tone="green">지원</Tag>
            <span className="num text-[14px] text-ink2">{[customer.gender, formatDay(customer.birth), customer.region1].filter(Boolean).join(" · ")}</span>
            <span className="num ml-auto text-[14px] text-mut">최근 {days}일 안에 받은 것만 바꿀 수 있어요</span>
          </div>
        )}
      </div>
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col">
        {!customer ? (
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-panel bg-surface shadow-card">
            <EmptyState title="교환할 고객을 찾아 주세요">{"왼쪽 위에서 고객 이름을 찾으면,\n최근 50일 안에 받은 제공이 여기에 보여요."}</EmptyState>
          </div>
        ) : list.isError && !list.data ? (
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-panel bg-surface shadow-card">
            <ErrorBox title="교환할 기록을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
          </div>
        ) : (
          <DataTable
            key={customer.id}
            label="교환할 제공"
            fill
            columns={listColumns(setSelected)}
            data={list.data?.provisions}
            getRowId={(p) => String(p.id)}
            loading={list.isPending}
            refreshing={list.isFetching}
            empty={`최근 ${days}일 안에 받은 기록이 없어 교환할 수 없어요.`}
            onOpenRow={setSelected}
            focusRowsRef={focusRows}
            footHint={
              <span className="flex items-center gap-2 text-[12.5px]">
                <KeyHint keys={["↑", "↓"]}>옮기기</KeyHint>·<KeyHint keys={["Enter"]}>교환하기</KeyHint>
              </span>
            }
          />
        )}
      </div>
      {leave.dialog}
    </div>
  );
}

/** 최근 제공 목록의 칸: 제공일시 / 받은 것(한 줄 점수 상자 + 품목 + 제공 비고) / 점수 / 생명사랑·교환 횟수 / 교환하기 */
function listColumns(onPick: (p: Provision) => void): ColumnDef<Provision>[] {
  return [
    {
      id: "providedAt",
      header: "제공일시",
      enableSorting: false,
      meta: { className: "w-px whitespace-nowrap" },
      cell: ({ row }) => <b className="num font-bold">{formatDateTime(row.original.providedAt)}</b>,
    },
    {
      id: "items",
      header: "받은 것",
      enableSorting: false,
      cell: ({ row: { original: p } }) => (
        // 좁은 창에서 막대가 품목 위로 올라가도 줄의 윗선에 붙지 않게 위아래를 띄운다.
        <span className="flex min-h-[55px] flex-wrap items-center gap-x-3.5 gap-y-1.5 py-2">
          <PointBox line parts={pointParts(p.items, [])} className="w-[150px] shrink-0" />
          <span className="min-w-0 flex-1 basis-[200px]">
            {p.items.map((i) => (i.quantity > 1 ? `${i.name} ×${i.quantity}` : i.name)).join(", ")}
            {p.note && <small className="mt-0.5 block text-[12.5px] text-mut">제공 비고: {p.note}</small>}
          </span>
        </span>
      ),
    },
    {
      id: "total",
      header: "점수",
      enableSorting: false,
      meta: { align: "right", className: "whitespace-nowrap" },
      cell: ({ row }) => <b className="num">{formatPoints(row.original.total)}점</b>,
    },
    {
      id: "tags",
      header: () => <span className="sr-only">표시</span>,
      enableSorting: false,
      // 꼬리표가 처음 생겨도 옆 칸이 밀리지 않게 두 개의 자리를 잡아 둔다.
      meta: { className: "min-[1280px]:w-[180px]" },
      cell: ({ row: { original: p } }) => (
        <span className="flex flex-wrap gap-1.5">
          {p.lifelove && <Tag tone="green">생명사랑</Tag>}
          {p.exchanges > 0 && <Tag className="num">교환 {p.exchanges}번</Tag>}
        </span>
      ),
    },
    {
      id: "pick",
      header: () => <span className="sr-only">교환하기</span>,
      enableSorting: false,
      // 고른 줄에만 키 꼬리표가 붙는다. 붙고 떨어져도 옆 칸이 움직이지 않게 너비를 잡아 둔다.
      meta: { align: "right", className: "w-[168px]" },
      cell: ({ row: { original: p } }) => (
        <Button size="sm" tabIndex={-1} data-provision={p.id} aria-label={`${formatDateTime(p.providedAt)} 제공 교환하기`} onClick={() => onPick(p)}>
          교환하기
          <span className="contents touch:hidden">
            <Kbd keys={["Enter"]} className="ml-0.5 hidden! [tr:focus-visible_&]:inline-flex!" />
          </span>
        </Button>
      ),
    },
  ];
}

function ExchangeEditor({
  customer,
  provision,
  onDirtyChange,
  onSendingChange,
  focusRef,
  onBack,
  onDone,
}: {
  customer: CustomerHit;
  provision: Provision;
  onDirtyChange: (dirty: boolean) => void;
  /** 새 상품 등록이나 교환 기록의 답을 기다리는 동안 true. */
  onSendingChange: (sending: boolean) => void;
  /** 상품 칸으로 초점을 옮기는 함수를 넣어 준다. */
  focusRef: React.RefObject<(() => void) | null>;
  onBack: () => void;
  onDone: () => void;
}) {
  const original = useMemo(() => linesOf(provision), [provision]);
  const [cart, dispatch] = useReducer(cartReducer, original, emptyCart);
  const [note, setNote] = useState(provision.note);
  const entryRef = useRef<ProductEntryHandle>(null);
  const policies = useCategoryPolicies();
  const exchange = useExchange();
  const [confirmOpen, setConfirmOpen] = useState(false);
  // 분류 한도를 넘었을 때의 확인 띠. 물을 때 담은 내용도 함께 기억한다.
  const [warn, setWarn] = useState<{ w: ServerWarnings; cart: string; changed: boolean } | null>(null);
  const barRef = useRef<RecordBarHandle>(null);
  // 바코드를 찾는 중이거나 등록 칸이 열려 있을 때 기록하면 그 물품이 빠진다.
  const [entryBusy, setEntryBusy] = useState<EntryBusy>(null);
  const focusEntry = useCallback(() => entryRef.current?.focus(), []);

  useChangeEffect(focusEntry, [focusEntry]);
  useEffect(() => {
    focusRef.current = focusEntry;
    return () => {
      focusRef.current = null;
    };
  }, [focusEntry, focusRef]);

  const lines = cart.lines;
  const total = cartTotal(lines);
  const from = provision.total;
  const diff = fromTenths(toTenths(total) - toTenths(from));
  const violations = useMemo(() => categoryViolations(lines, policies.data ?? []), [lines, policies.data]);
  useOverLimitAlert(lines, total, violations);
  // 뺀 원래 물품도 그은 채 보이니 자리를 지킨다.
  const [slots, setSlots] = useState<readonly string[]>([]);
  const categories = categorySlots(slots, [...original, ...lines].map((l) => l.category));
  if (categories !== slots) setSlots(categories);
  const parts = useMemo(() => exchangeParts(lines, violations, original, categories), [lines, violations, original, categories]);
  const chips = useMemo(() => limitChips(lines, policies.data ?? [], categories), [lines, policies.data, categories]);
  const unchanged = sameLines(original, lines);
  const nextNote = normalizeNote(note);
  const noteChanged = nextNote !== provision.note;
  /** 품목은 그대로 두고 비고만 고친다(교환 기록은 남지 않는다). */
  const noteOnly = unchanged && noteChanged;
  const nothing = unchanged && !noteChanged;

  // 등록 칸에 적던 것도 떠나면 사라지니, 열려 있으면 고친 것으로 본다.
  const dirty = !nothing || panelOpen(entryBusy);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  const [locked, setLocked] = useState(false);
  const sending = locked || entryBusy === "save";
  useEffect(() => {
    onSendingChange(sending);
    return () => onSendingChange(false);
  }, [sending, onSendingChange]);

  const blocked = panelOpen(entryBusy)
    ? `${panelText(entryBusy)} 등록하거나 닫으면 기록할 수 있어요.`
    : lines.length === 0
      ? "담은 물품이 없어요. 바꿀 물품을 담아 주세요."
      : nothing
        ? "바뀐 품목이나 비고가 없어요."
        : noteOnly
          ? null
          : total < from
            ? `원래 합계(${formatPoints(from)}점)보다 적을 수 없어요. 물품을 더 담아 주세요.`
            : total > POINT_LIMIT
              ? `합계가 ${POINT_LIMIT}점을 넘어요. 물품을 빼 주세요.`
              : null;
  // 찾는 동안에는 단추 모습을 두고, 누르면 까닭을 알린다(ProvideTab과 같다).
  const searching = entryBusy === "scan" || entryBusy === "search" ? SEARCHING[entryBusy] : null;

  // 보내는 동안에는 담은 내용을 바꾸지 못하게 한다.
  // 화면이 잠기기 전에 온 두 번째 누르기도 막게, 보내는 중인지는 이것으로 바로 본다.
  const lockedRef = useRef(false);
  const edit = (a: CartAction) => {
    if (!lockedRef.current) dispatch(a);
  };

  // 새로 담은 상품만 지금 점수로 센다. 원래 받은 상품은 그때 점수 그대로다.
  const wasReceived = useMemo(() => new Set(original.flatMap((l) => (l.productId === null ? [] : [l.productId]))), [original]);
  const products = useCurrentProducts({ lines, except: wasReceived, onChange: (now) => dispatch({ type: "refresh", products: now }) });

  // 확인하는 사이 담은 것이 바뀌면 띠를 닫고 다시 기록하게 한다. 비고는 띠가 떠 있는 동안에도 적을 수 있다.
  const cartSig = JSON.stringify(lines.map((l) => [l.key, l.quantity]));
  const warnedCart = warn?.cart;
  useEffect(() => {
    if (warnedCart === undefined || warnedCart === cartSig) return;
    setWarn(null);
    toastInfo("확인하는 사이 담은 내용이 바뀌었어요. 다시 기록해 주세요.", "cart-changed");
    if (document.activeElement === document.body) focusEntry();
  }, [warnedCart, cartSig, focusEntry]);

  function closeWarn() {
    setWarn(null);
    requestAnimationFrame(focusEntry);
  }

  /** 한 번에 하나만 보낸다. */
  async function send(confirm: Confirm) {
    if (lockedRef.current) return;
    lockedRef.current = true;
    setLocked(true);
    try {
      await record(confirm);
    } finally {
      lockedRef.current = false;
      setLocked(false);
    }
  }

  /** 스스로 알릴 수 있는 오류는 처리하고, 나머지는 던진다(확인 창이 창 안에, 확인 띠가 알림으로 보인다). */
  async function record(confirm: Confirm) {
    // 새로 담은 상품의 점수가 그사이 바뀌었으면 화면을 고치고, 바뀐 합계를 보고 다시 누르게 한다.
    const changed = await products.check();
    if (changed) {
      closeWarn();
      toastError(null, `담은 뒤 점수가 바뀐 상품이 있어 아직 기록하지 않았어요: ${changed}. \n바뀐 합계를 확인하고 다시 기록해 주세요.`);
      return;
    }
    const items = lines.map((l) =>
      l.productId !== null ? { productId: l.productId, quantity: l.quantity } : { originalItemId: l.originalItemId!, quantity: l.quantity },
    );
    try {
      const p = await exchange.mutateAsync({ id: provision.id, customerId: customer.id, version: provision.version, items, note: nextNote, confirm });
      toastSuccess(noteOnly ? "이번 제공 비고를 고쳤어요." : `교환을 기록했어요(${formatPoints(from)}점 → ${formatPoints(p.total)}점).`);
      onDone();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      if (err.code === "CONFIRM_REQUIRED") {
        // 확인하고 보냈는데도 다시 물으면, 그사이 분류 정책이 바뀌어 경고가 달라진 것이다.
        setWarn({ w: err.details as unknown as ServerWarnings, cart: cartSig, changed: confirm.categoryLimits !== undefined });
        return;
      }
      if (err.code === "PRODUCT_GONE") {
        const ids = (err.details?.productIds as number[] | undefined) ?? [];
        const names = lines.filter((l) => l.productId !== null && ids.includes(l.productId)).map((l) => l.name);
        toastError(names.length ? null : err, `지워진 상품이 있어요: ${names.join(", ")}. 빼고 다시 기록해 주세요.`);
        closeWarn();
        return;
      }
      if (err.code === "STALE" || err.code === "EXCHANGE_WINDOW") {
        toastError(err);
        onDone();
        return;
      }
      throw err;
    }
  }

  function submit() {
    if (blocked || lockedRef.current) return;
    // 다시 눌렀으니 「다시 기록해 주세요」는 끝난 말이다. 남아 있으면 기록된 뒤에 또 누르게 된다.
    dismissToast("cart-changed");
    if (searching) return toastInfo(searching);
    // 이미 묻는 중이면 한 번 더 묻지 않고 확인 단추로.
    if (warn) return barRef.current?.focus();
    // 분류 한도를 넘었으면 확인 창 대신 단추 자리 띠로 묻는다.
    if (!noteOnly && violations.length) return setWarn({ w: { violations, lifeloveRepeat: null }, cart: cartSig, changed: false });
    setConfirmOpen(true);
  }

  async function confirmWarn() {
    if (!warn || lockedRef.current) return;
    if (blocked ?? searching) return toastInfo((blocked ?? searching)!);
    try {
      await send({ categoryLimits: warn.w.violations });
    } catch (err) {
      toastError(err instanceof ApiError && err.status > 0 ? err : null, "서버에 연결할 수 없어 기록하지 못했어요. 다시 눌러 주세요.");
    }
  }

  useCartShortcuts({
    undo: () => edit({ type: "undo" }),
    redo: () => edit({ type: "redo" }),
    submit,
    focusEntry,
  });

  const [added, setAdded] = useState<{ key: string } | null>(null);
  /** 원래 받은 상품을 다시 담으면 원래 값(그때 점수·이름)으로 센다. 서버도 그렇게 계산한다. */
  function add(p: Product, quantity: number) {
    if (lockedRef.current) return false;
    products.seen(p);
    const was = original.find((l) => l.productId === p.id);
    const line = was
      ? { productId: p.id, name: was.name, category: was.category, price: was.price }
      : { productId: p.id, name: p.name, category: p.category, price: p.price };
    edit({ type: "add", line, quantity });
    setAdded({ key: lineKey({ productId: p.id }) });
    return true;
  }

  const totals = `원래 ${formatPoints(from)}점 → 교환 ${formatPoints(total)}점(${diffText(diff)})`;
  return (
    <section aria-labelledby="ex-edit" className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1">
        {/* 바코드를 찾거나 새 상품을 등록하는 사이 닫히면, 상품만 등록되고 교환에는 담기지 않는다. */}
        <Button variant="quiet" icon="left" onClick={onBack} disabled={locked || entryBusy !== null}>
          교환 목록
        </Button>
        <h2 id="ex-edit" className="num text-[14.5px] font-normal">
          <b className="text-forest">{customer.name}</b> · {formatDateTime(provision.providedAt)} 제공 · 원래 {formatPoints(from)}점
        </h2>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_300px] grid-rows-[minmax(0,1fr)] gap-[18px] @max-[699px]:grid-cols-[minmax(0,1fr)_240px] @max-[699px]:gap-3 @min-[1000px]:grid-cols-[minmax(0,1fr)_400px]">
        <fieldset aria-label="바꿔 담기" disabled={locked} className="m-0 flex min-h-0 min-w-0 flex-col gap-3 border-0 p-0">
          <ProductEntry ref={entryRef} customerName={customer.name} onAdd={add} onBusyChange={setEntryBusy} />
          <CartTable
            cart={cart}
            dispatch={edit}
            violations={violations}
            original={original}
            categories={categories}
            added={added}
            onBarcode={(code) => entryRef.current?.scan(code)}
            onLostFocus={focusEntry}
          />
        </fieldset>
        <aside aria-label="점수와 기록" className="flex min-h-0 min-w-0 flex-col gap-3">
          <fieldset disabled={locked} className="-m-1 flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto border-0 p-1">
            <ScoreCard total={total} parts={parts} original={from} />
            <NoteField
              id={`exchange-note-${provision.id}`}
              value={note}
              onChange={(v) => !lockedRef.current && setNote(v)}
              help="비고를 고치면 누가 언제 고쳤는지 기록에 남아요."
            />
            <LimitChips chips={chips} />
          </fieldset>
          {warn ? (
            <RecordBar
              ref={barRef}
              warnings={warn.w}
              customerName={customer.name}
              changed={warn.changed}
              pending={locked}
              onBack={closeWarn}
              onConfirm={() => void confirmWarn()}
            />
          ) : (
            <div className="shrink-0">
              {blocked ? <Why>{blocked}</Why> : searching && <Why late>{searching}</Why>}
              <Button variant="primary" size="lg" className={wideButton} keys={["Ctrl", "Enter"]} pending={locked} disabled={!!blocked} onClick={submit}>
                <span className="num min-w-0 truncate">
                  {noteOnly ? (
                    "비고 고치기"
                  ) : (
                    <>
                      교환 기록{" "}
                      {/* 좁은 기둥(300px)에서는 키 꼬리표가 밀려 나가서 뺀다. 두 점수는 위 점수 상자에 있다. */}
                      <span className="@max-[1000px]:hidden">{`· ${formatPoints(from)}점 → ${formatPoints(total)}점`}</span>
                    </>
                  )}
                </span>
              </Button>
            </div>
          )}
        </aside>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={noteOnly ? "이번 제공 비고를 고칠까요?" : "교환을 기록할까요?"}
        description={noteOnly ? (
            "품목은 그대로 두고 비고만 고쳐요."
          ) : (
            <span className="keep-lines num">{`${totals}${noteChanged ? "\n이번 제공 비고도 함께 고쳐요." : ""}`}</span>
          )
        }
        confirmLabel={noteOnly ? "비고 고치기" : "교환 기록"}
        onConfirm={() => send({})}
        // 확인 띠로 이어지면 초점은 띠가 가진다.
        restoreFocus={() => (barRef.current ?? entryRef.current)?.focus()}
      />
    </section>
  );
}
