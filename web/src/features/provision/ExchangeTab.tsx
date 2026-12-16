import { useMemo, useReducer, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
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
import { PointsMeter } from "./PointsMeter";
import { ProductEntry, type ProductEntryHandle } from "./ProductEntry";
import { useCartShortcuts } from "./useCartShortcuts";
import { Warnings, type ServerWarnings } from "./Warnings";

/** 제공 기록의 품목을 장바구니 줄로. 같은 상품이 두 줄이면 합친다. */
export function linesOf(p: Provision): CartLine[] {
  const out: CartLine[] = [];
  for (const i of p.items) {
    const base = i.productId !== null ? { productId: i.productId } : { productId: null, originalItemId: i.id };
    const key = lineKey(base);
    const have = out.find((l) => l.key === key);
    if (have) have.quantity += i.quantity;
    else out.push({ ...base, key, name: i.name, category: i.category, price: i.price, quantity: i.quantity });
  }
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
  const list = useExchangeable(customer?.id ?? null);

  return (
    <div className="grid gap-6">
      <section aria-labelledby="ex-customer" className="max-w-xl">
        <h2 id="ex-customer" className="mb-2 text-[17px] font-bold">
          교환할 고객
        </h2>
        <CustomerSearch
          onPick={(c) => {
            setCustomer(c);
            setSelected(null);
          }}
        />
      </section>

      {customer && !selected && (
        <section aria-labelledby="ex-list">
          <h2 id="ex-list" className="text-[17px] font-bold">
            {customer.name}
            <span className="num ml-2 text-[15px] font-medium text-ink-soft">{formatDay(customer.birth)}</span>
          </h2>
          <p className="mt-1 text-sm text-ink-soft">최근 {list.data?.days ?? 50}일 안에 받은 것만 교환할 수 있어요.</p>
          <div className="mt-3">
            {list.isPending ? (
              <p className="text-ink-soft">불러오는 중…</p>
            ) : list.isError ? (
              <p className="text-danger">목록을 불러오지 못했어요. 잠시 뒤 다시 시도하세요.</p>
            ) : list.data.provisions.length === 0 ? (
              <div className="rounded-panel border border-dashed border-line bg-paper/60 px-6 py-10 text-center text-ink-soft">
                교환할 수 있는 제공 기록이 없어요.
              </div>
            ) : (
              <ul className="grid gap-2">
                {list.data.provisions.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border border-line bg-paper px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="num font-semibold">
                        {formatDateTime(p.providedAt)}
                        <span className="ml-2 text-ink-soft">{formatPoints(p.total)}점</span>
                        {p.lifelove && <span className="ml-2 text-sm font-medium text-leaf-strong">생명사랑</span>}
                        {p.exchanges > 0 && <span className="ml-2 text-sm font-medium text-grain-ink">교환 {p.exchanges}번</span>}
                      </p>
                      <p className="mt-0.5 truncate text-sm text-ink-soft">
                        {p.items.map((i) => `${i.name} ${i.quantity}`).join(", ")}
                      </p>
                    </div>
                    <Button onClick={() => setSelected(p)} aria-label={`${formatDateTime(p.providedAt)} 제공 교환하기`}>
                      교환하기
                    </Button>
                  </li>
                ))}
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
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function ExchangeEditor({ customerId, provision, onClose }: { customerId: number; provision: Provision; onClose: () => void }) {
  const original = useMemo(() => linesOf(provision), [provision]);
  const originalMap = useMemo(() => new Map(original.map((l) => [l.key, { quantity: l.quantity, name: l.name }])), [original]);
  const [cart, dispatch] = useReducer(cartReducer, original, emptyCart);
  const entryRef = useRef<ProductEntryHandle>(null);
  const policies = useCategoryPolicies();
  const exchange = useExchange();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [warn, setWarn] = useState<ServerWarnings | null>(null);

  const lines = cart.lines;
  const total = cartTotal(lines);
  const from = provision.total;
  const diff = fromTenths(toTenths(total) - toTenths(from));
  const violations = useMemo(() => categoryViolations(lines, policies.data ?? []), [lines, policies.data]);
  const unchanged = sameLines(original, lines);
  const blocked =
    lines.length === 0
      ? "담은 물건이 없어요."
      : unchanged
        ? "바뀐 품목이 없어요."
        : total < from
          ? `원래 합계(${formatPoints(from)}점)보다 적을 수 없어요.`
          : total > POINT_LIMIT
            ? `합계가 ${POINT_LIMIT}점을 넘어요.`
            : null;

  async function send(confirm: Confirm) {
    const items = lines.map((l) =>
      l.productId !== null ? { productId: l.productId, quantity: l.quantity } : { originalItemId: l.originalItemId!, quantity: l.quantity },
    );
    try {
      const p = await exchange.mutateAsync({ id: provision.id, customerId, version: provision.version, items, confirm });
      toastSuccess(`교환을 기록했어요(${formatPoints(from)}점 → ${formatPoints(p.total)}점).`);
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
        setWarn(err.details as unknown as ServerWarnings);
        return;
      }
      if (err instanceof ApiError && (err.code === "STALE" || err.code === "EXCHANGE_WINDOW")) {
        toastError(err);
        onClose();
        return;
      }
      throw err;
    }
  }

  useCartShortcuts({
    undo: () => dispatch({ type: "undo" }),
    redo: () => dispatch({ type: "redo" }),
    submit: () => !blocked && !exchange.isPending && setConfirmOpen(true),
  });

  function add(p: Product, quantity: number) {
    dispatch({ type: "add", line: { productId: p.id, name: p.name, category: p.category, price: p.price }, quantity });
  }

  return (
    <section aria-labelledby="ex-edit" className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="ex-edit" className="text-[17px] font-bold">
          <span className="num">{formatDateTime(provision.providedAt)}</span> 제공 교환
          <span className="num ml-2 font-semibold text-ink-soft">원래 {formatPoints(from)}점</span>
        </h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          목록으로
        </Button>
      </div>
      <div className="mt-4">
        <ProductEntry ref={entryRef} onAdd={add} />
      </div>
      <div className="mt-4 flex items-center justify-end gap-1">
        <Button size="sm" variant="ghost" onClick={() => dispatch({ type: "undo" })} disabled={!cart.past.length}>
          되돌리기
        </Button>
        <Button size="sm" variant="ghost" onClick={() => dispatch({ type: "redo" })} disabled={!cart.future.length}>
          다시 하기
        </Button>
        <Button size="sm" variant="ghost" onClick={() => dispatch({ type: "reset", lines: original })} disabled={unchanged}>
          원래대로
        </Button>
      </div>
      <div className="mt-2">
        <CartTable lines={lines} dispatch={dispatch} original={originalMap} emptyText="모두 뺐어요. 바꿀 물건을 담으세요." />
      </div>

      <div className="sticky bottom-0 z-10 -mx-5 mt-6 border-t border-line bg-rice/95 px-5 pt-4 pb-5 backdrop-blur md:-mx-10 md:px-10">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <div className="min-w-0">
            <PointsMeter total={total} floor={from} label="교환 후 합계 점수" />
            <p className="num mt-2 text-sm font-semibold text-ink-soft">
              원래 {formatPoints(from)}점 → 교환 {formatPoints(total)}점 (차액 {diff > 0 ? "+" : ""}
              {formatPoints(diff)}점)
            </p>
            {violations.length > 0 && (
              <ul aria-label="분류 한도를 넘은 것" className="mt-2 flex flex-wrap gap-1.5">
                {violations.map((v) => (
                  <li key={`${v.category}:${v.mode === "price" ? v.price : ""}`} className="rounded-full bg-grain px-2.5 py-0.5 text-[13px] font-semibold text-grain-ink">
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
              교환 기록하기
              <kbd className="hidden rounded border border-white/30 px-1 text-xs font-medium md:inline">Ctrl+Enter</kbd>
            </Button>
            {blocked && !unchanged && <p className="text-sm font-medium text-ink-soft md:text-right">{blocked}</p>}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="교환을 기록할까요?"
        description={
          <span className="num">
            기존 {formatPoints(from)}점 → 교환 {formatPoints(total)}점 (차액 {diff > 0 ? "+" : ""}
            {formatPoints(diff)}점)
          </span>
        }
        confirmLabel="교환 기록"
        onConfirm={() => send({})}
      />
      <ConfirmDialog
        open={warn !== null}
        onOpenChange={(o) => !o && setWarn(null)}
        title="이대로 교환할까요?"
        description={warn ? <Warnings w={warn} /> : ""}
        confirmLabel="확인하고 교환"
        onConfirm={() => send({ categoryLimits: true })}
      />
    </section>
  );
}
