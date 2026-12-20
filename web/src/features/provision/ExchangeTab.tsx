import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useBlocker } from "react-router";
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
import { toastError, toastSuccess } from "../../components/toast";
import { formatDateTime, formatDay } from "../../lib/format";
import { categoryViolations, formatPoints, fromTenths, POINT_LIMIT, toTenths, violationText } from "../../lib/points";
import { CartTable } from "./CartTable";
import { cartReducer, cartTotal, emptyCart, lineKey, type CartLine } from "./cart";
import { CustomerSearch } from "./CustomerSearch";
import { NoteField } from "./NoteField";
import { PointsMeter } from "./PointsMeter";
import { ProductEntry, type ProductEntryHandle } from "./ProductEntry";
import { useCartShortcuts } from "./useCartShortcuts";
import { CONFIRM_CHANGED, Warnings, type ServerWarnings } from "./Warnings";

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

function sameLines(a: readonly CartLine[], b: readonly CartLine[]) {
  if (a.length !== b.length) return false;
  const m = new Map(a.map((l) => [l.key, l.quantity]));
  return b.every((l) => m.get(l.key) === l.quantity);
}

export function ExchangeTab() {
  const [customer, setCustomer] = useState<CustomerHit | null>(null);
  const [selected, setSelected] = useState<Provision | null>(null);
  const [dirty, setDirty] = useState(false);
  /** 바꾼 내용을 버릴지 물을 때 그 뒤에 할 일. */
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const list = useExchangeable(customer?.id ?? null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const lastId = useRef<number | null>(null);
  const confirmedDiscard = useRef(false);

  // 탭을 바꾸거나 다른 화면으로 가려 할 때도 묻는다.
  const blocker = useBlocker(
    ({ currentLocation: a, nextLocation: b }) => dirty && (a.pathname !== b.pathname || a.search !== b.search),
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function guard(then: () => void) {
    if (dirty) setDiscard(() => then);
    else then();
  }

  /** 편집을 닫고 그 제공의 '교환하기' 버튼으로(사라졌으면 목록 제목으로) 초점을 돌린다. */
  function closeEditor() {
    setDirty(false);
    setSelected(null);
    requestAnimationFrame(() => {
      const b = document.querySelector<HTMLElement>(`[data-provision="${lastId.current}"]`);
      (b ?? listHeading.current)?.focus();
    });
  }

  return (
    <div className="grid gap-6">
      <section aria-labelledby="ex-customer" className="max-w-xl">
        <h2 id="ex-customer" className="mb-2 text-[17px] font-bold">
          교환할 고객
        </h2>
        <CustomerSearch
          onPick={(c) =>
            guard(() => {
              setDirty(false);
              setCustomer(c);
              setSelected(null);
            })
          }
          focusAfterPick={() => listHeading.current?.focus()}
        />
      </section>

      {customer && !selected && (
        <section aria-labelledby="ex-list">
          <h2 id="ex-list" ref={listHeading} tabIndex={-1} className="rounded-key text-[17px] font-bold">
            {customer.name}
            <span className="num ml-2 text-[15px] font-medium text-mut">{formatDay(customer.birth)}</span>
          </h2>
          <p className="mt-1 text-sm text-mut">최근 {list.data?.days ?? 50}일 안에 받은 것만 교환할 수 있어요.</p>
          <div className="mt-3">
            {list.isPending ? (
              <p className="text-mut">불러오는 중…</p>
            ) : list.isError ? (
              <div role="alert" className="flex flex-wrap items-center gap-3 rounded-ctl bg-redbg px-3 py-2 text-[15px] font-medium text-red2">
                목록을 불러오지 못했어요.
                <Button size="sm" onClick={() => void list.refetch()} pending={list.isFetching}>
                  다시 불러오기
                </Button>
              </div>
            ) : list.data.provisions.length === 0 ? (
              <div className="rounded-panel border border-dashed border-line bg-surface/60 px-6 py-10 text-center text-mut">
                최근 {list.data.days}일 안에 받은 기록이 없어 교환할 수 없어요.
              </div>
            ) : (
              <ul className="grid gap-2">
                {list.data.provisions.map((p) => {
                  const summary = p.items.map((i) => `${i.name} ${i.quantity}`).join(", ");
                  return (
                    <li key={p.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border border-line bg-surface px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="num font-semibold">
                          {formatDateTime(p.providedAt)}
                          <span className="ml-2 text-mut">{formatPoints(p.total)}점</span>
                          {p.lifelove && <span className="ml-2 text-sm font-medium text-forest">생명사랑</span>}
                          {p.exchanges > 0 && <span className="ml-2 text-sm font-medium text-warn">교환 {p.exchanges}번</span>}
                        </p>
                        <p className="mt-0.5 truncate text-sm text-mut" title={summary}>
                          {summary}
                        </p>
                        {p.note && (
                          <p className="mt-0.5 truncate text-sm" title={p.note}>
                            <span className="font-semibold text-mut">제공 비고</span> {p.note}
                          </p>
                        )}
                      </div>
                      <Button
                        data-provision={p.id}
                        onClick={() => {
                          lastId.current = p.id;
                          setSelected(p);
                        }}
                        aria-label={`${formatDateTime(p.providedAt)} 제공 교환하기`}
                      >
                        교환하기
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      )}

      {customer && selected && (
        <ExchangeEditor
          key={`${selected.id}:${selected.version}`}
          customerId={customer.id}
          provision={selected}
          onDirtyChange={setDirty}
          onBack={() => guard(closeEditor)}
          onDone={closeEditor}
        />
      )}

      <ConfirmDialog
        open={discard !== null || blocker.state === "blocked"}
        onOpenChange={(o) => {
          if (o) return;
          setDiscard(null);
          // 버리기를 눌러 닫힌 것이면 이미 진행했다.
          if (!confirmedDiscard.current && blocker.state === "blocked") blocker.reset();
          confirmedDiscard.current = false;
        }}
        title="바꾼 내용을 버릴까요?"
        description="아직 기록하지 않은 교환 내용이 사라져요."
        confirmLabel="버리기"
        cancelLabel="계속 고치기"
        destructive
        onConfirm={() => {
          confirmedDiscard.current = true;
          setDirty(false);
          const then = discard;
          setDiscard(null);
          if (blocker.state === "blocked") blocker.proceed();
          else then?.();
        }}
      />
    </div>
  );
}

function ExchangeEditor({
  customerId,
  provision,
  onDirtyChange,
  onBack,
  onDone,
}: {
  customerId: number;
  provision: Provision;
  onDirtyChange: (dirty: boolean) => void;
  onBack: () => void;
  onDone: () => void;
}) {
  const original = useMemo(() => linesOf(provision), [provision]);
  const originalMap = useMemo(() => new Map(original.map((l) => [l.key, { quantity: l.quantity, name: l.name }])), [original]);
  const [cart, dispatch] = useReducer(cartReducer, original, emptyCart);
  const [note, setNote] = useState(provision.note);
  const entryRef = useRef<ProductEntryHandle>(null);
  const policies = useCategoryPolicies();
  const exchange = useExchange();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [warn, setWarn] = useState<ServerWarnings | null>(null);
  // 바코드를 찾는 중에 기록하면 그 물건이 빠진다.
  const [scanning, setScanning] = useState(false);
  const focusEntry = () => entryRef.current?.focus();

  useEffect(() => {
    focusEntry();
  }, []);

  const lines = cart.lines;
  const total = cartTotal(lines);
  const from = provision.total;
  const diff = fromTenths(toTenths(total) - toTenths(from));
  const violations = useMemo(() => categoryViolations(lines, policies.data ?? []), [lines, policies.data]);
  const unchanged = sameLines(original, lines);
  const nextNote = normalizeNote(note);
  const noteChanged = nextNote !== provision.note;
  /** 품목은 그대로 두고 비고만 고친다(교환 기록은 남지 않는다). */
  const noteOnly = unchanged && noteChanged;
  const nothing = unchanged && !noteChanged;

  useEffect(() => {
    onDirtyChange(!nothing);
  }, [nothing, onDirtyChange]);

  const blocked = scanning
    ? "바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요."
    : lines.length === 0
      ? "담은 물건이 없어요. 바꿀 물건을 담으세요."
      : nothing
        ? "바뀐 품목이나 비고가 없어요."
        : noteOnly
          ? null
          : total < from
            ? `원래 합계(${formatPoints(from)}점)보다 적을 수 없어요. 물건을 더 담으세요.`
            : total > POINT_LIMIT
              ? `합계가 ${POINT_LIMIT}점을 넘어요. 물건을 빼세요.`
              : null;

  async function send(confirm: Confirm) {
    const items = lines.map((l) =>
      l.productId !== null ? { productId: l.productId, quantity: l.quantity } : { originalItemId: l.originalItemId!, quantity: l.quantity },
    );
    try {
      const p = await exchange.mutateAsync({ id: provision.id, customerId, version: provision.version, items, note: nextNote, confirm });
      toastSuccess(noteOnly ? "이번 제공 비고를 고쳤어요." : `교환을 기록했어요(${formatPoints(from)}점 → ${formatPoints(p.total)}점).`);
      onDone();
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
        setWarn(err.details as unknown as ServerWarnings);
        // 경고 확인창에서 보냈는데 경고가 달라졌으면(그사이 분류 정책이 바뀜) 창을 닫지 않고 새 경고로 다시 묻는다.
        if (confirm.categoryLimits) throw new ApiError(409, "CONFIRM_CHANGED", CONFIRM_CHANGED);
        return;
      }
      if (err instanceof ApiError && err.code === "PRODUCT_GONE") {
        const ids = (err.details?.productIds as number[] | undefined) ?? [];
        const names = lines.filter((l) => l.productId !== null && ids.includes(l.productId)).map((l) => l.name);
        toastError(null, names.length ? `지워진 상품이 있어요: ${names.join(", ")}. 빼고 다시 기록하세요.` : err.message);
        return;
      }
      if (err instanceof ApiError && (err.code === "STALE" || err.code === "EXCHANGE_WINDOW")) {
        toastError(err);
        onDone();
        return;
      }
      throw err;
    }
  }

  useCartShortcuts({
    undo: () => dispatch({ type: "undo" }),
    redo: () => dispatch({ type: "redo" }),
    submit: () => !blocked && !exchange.isPending && setConfirmOpen(true),
    focusEntry,
  });

  /** 원래 받은 상품을 다시 담으면 원래 값(그때 점수·이름)으로 센다. 서버도 그렇게 계산한다. */
  function add(p: Product, quantity: number) {
    const was = original.find((l) => l.productId === p.id);
    const line = was
      ? { productId: p.id, name: was.name, category: was.category, price: was.price }
      : { productId: p.id, name: p.name, category: p.category, price: p.price };
    dispatch({ type: "add", line, quantity });
    requestAnimationFrame(() => document.querySelector(`[data-row="p${p.id}"]`)?.scrollIntoView?.({ block: "nearest" }));
  }

  return (
    <section aria-labelledby="ex-edit" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="ex-edit" className="text-[17px] font-bold">
          <span className="num">{formatDateTime(provision.providedAt)}</span> 제공 교환
          <span className="num ml-2 font-semibold text-mut">원래 {formatPoints(from)}점</span>
        </h2>
        <Button size="sm" variant="quiet" onClick={onBack}>
          목록으로
        </Button>
      </div>
      <div className="mt-4">
        <ProductEntry ref={entryRef} onAdd={add} onBusyChange={setScanning} />
      </div>
      <div className="mt-4 flex items-center justify-end gap-1">
        <Button size="sm" variant="quiet" onClick={() => dispatch({ type: "undo" })} disabled={!cart.past.length}>
          되돌리기
        </Button>
        <Button size="sm" variant="quiet" onClick={() => dispatch({ type: "redo" })} disabled={!cart.future.length}>
          다시 하기
        </Button>
        <Button size="sm" variant="quiet" onClick={() => dispatch({ type: "reset", lines: original })} disabled={unchanged}>
          원래대로
        </Button>
      </div>
      <div className="mt-2">
        <CartTable
          lines={lines}
          dispatch={dispatch}
          original={originalMap}
          emptyText="모두 뺐어요. 바꿀 물건을 담으세요."
          onBarcode={(code) => entryRef.current?.scan(code)}
          onEmpty={focusEntry}
        />
      </div>

      <div className="mt-4 max-w-xl">
        <NoteField id={`exchange-note-${provision.id}`} value={note} onChange={setNote} />
        <p className="mt-1 text-[12.5px] text-mut">비고를 고치면 누가 언제 고쳤는지 기록에 남아요.</p>
      </div>

      <div className="sticky bottom-0 z-10 -mx-5 mt-6 border-t border-line bg-bg px-5 pt-3 pb-4 md:-mx-10 md:px-10">
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end md:gap-6">
          <div className="min-w-0">
            <PointsMeter total={total} floor={from} label="교환 후 합계 점수" />
            <p className="num mt-2 text-sm font-semibold text-mut">
              원래 {formatPoints(from)}점 → 교환 {formatPoints(total)}점 (차액 {diff > 0 ? "+" : ""}
              {formatPoints(diff)}점)
            </p>
            {violations.length > 0 && (
              <ul aria-label="분류 한도를 넘은 것" className="mt-2 flex flex-wrap gap-1.5">
                {violations.map((v) => (
                  <li key={`${v.category}:${v.mode === "price" ? v.price : ""}`} className="rounded-full bg-warnbg px-2.5 py-0.5 text-[13px] font-semibold text-warn">
                    {violationText(v)}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="flex flex-col items-stretch gap-2 md:items-end">
            <Button
              variant="primary"
              className="h-12 px-6 text-base"
              pending={exchange.isPending}
              disabled={!!blocked}
              onClick={() => setConfirmOpen(true)}
            >
              {noteOnly ? "비고 고치기" : "교환 기록하기"}
              <kbd className="hidden rounded border border-on/30 px-1 text-xs font-medium pointer-fine:inline">Ctrl+Enter</kbd>
            </Button>
            {blocked && (scanning || !nothing) && <p className="text-sm font-medium text-mut md:text-right">{blocked}</p>}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={noteOnly ? "이번 제공 비고를 고칠까요?" : "교환을 기록할까요?"}
        description={
          noteOnly ? (
            "품목은 그대로 두고 비고만 고쳐요."
          ) : (
            <>
              <span className="num">
                기존 {formatPoints(from)}점 → 교환 {formatPoints(total)}점 (차액 {diff > 0 ? "+" : ""}
                {formatPoints(diff)}점)
              </span>
              {noteChanged && " 이번 제공 비고도 함께 고쳐요."}
            </>
          )
        }
        confirmLabel={noteOnly ? "비고 고치기" : "교환 기록"}
        onConfirm={() => send({})}
        restoreFocus={focusEntry}
      />
      <ConfirmDialog
        open={warn !== null}
        onOpenChange={(o) => !o && setWarn(null)}
        title="이대로 교환할까요?"
        description={warn ? <Warnings w={warn} /> : ""}
        confirmLabel="확인하고 교환"
        onConfirm={() => send({ categoryLimits: warn?.violations ?? [] })}
        restoreFocus={focusEntry}
      />
    </section>
  );
}
