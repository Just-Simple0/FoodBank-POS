import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../../api/client";
import { lookupBarcode, useProductSearch, type Product } from "../../api/provision";
import { Spinner } from "../../components/Button";
import { cn } from "../../lib/cn";
import { formatPoints } from "../../lib/points";
import { MAX_QTY } from "./cart";
import { inputClass } from "./Field";
import { QuickProductModal } from "./QuickProductModal";
import { useScanBurst } from "./scanBurst";

export interface ProductEntryHandle {
  focus: () => void;
  /** 다른 칸(수량 칸 등)에 잘못 찍힌 바코드를 넘겨받는다. */
  scan: (code: string) => void;
}

type Message = { tone: "info" | "error" | "done"; text: string; create?: { name?: string; barcode?: string } };

/** 글자를 칠 때마다 찾지 않고 잠깐 멈췄을 때 찾는다(한글은 글자를 조합하는 동안 값이 계속 바뀐다). */
function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function readQty(s: string): number | null {
  const q = Number(s.trim() || "1");
  return Number.isInteger(q) && q >= 1 && q <= MAX_QTY ? q : null;
}

/**
 * 바코드 또는 상품 이름 한 칸.
 * - 바코드(13자리)를 찍고 Enter → 칸을 바로 비우고 찾아서 담는다(찾는 동안 다음 바코드를 찍어도 된다).
 *   없는 바코드면 바로 등록 창.
 * - 이름 2글자 이상 → 아래 목록에서 ↑↓로 고르고 Enter. 후보가 여럿이면 저절로 첫 번째를 담지 않는다.
 */
export const ProductEntry = forwardRef<
  ProductEntryHandle,
  {
    onAdd: (p: Product, quantity: number) => void;
    disabled?: boolean;
    /** 바코드를 찾는 중인지. 찾는 동안 저장하면 그 물건이 빠지므로 부모가 저장을 막는다. */
    onBusyChange?: (busy: boolean) => void;
  }
>(function ProductEntry({ onAdd, disabled, onBusyChange }, ref) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const msgId = useId();
  const [text, setText] = useState("");
  const [qty, setQty] = useState("1");
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [creating, setCreating] = useState<{ name?: string; barcode?: string; quantity: number } | null>(null);
  // 찾고 있는 바코드들. 찍은 순서대로 담는다.
  const [pending, setPending] = useState<string[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  // 이름을 적고 결과가 오기 전에 Enter를 누른 것. 결과가 오면 이어서 처리한다.
  const [waiting, setWaiting] = useState<{ term: string; quantity: number; since: number } | null>(null);
  const onAddRef = useRef(onAdd);
  onAddRef.current = onAdd;
  // 등록 창이 열려 있는 동안 또 없는 바코드가 나오면 줄을 세워 두고, 창을 닫으면 다음 것을 연다.
  const creatingRef = useRef<typeof creating>(null);
  const unknown = useRef<{ barcode: string; quantity: number }[]>([]);
  const qtyBurst = useScanBurst();

  function openCreate(c: NonNullable<typeof creating>) {
    if (creatingRef.current) {
      if (c.barcode) unknown.current.push({ barcode: c.barcode, quantity: c.quantity });
      return;
    }
    creatingRef.current = c;
    setCreating(c);
  }
  function closeCreate() {
    const next = unknown.current.shift() ?? null;
    creatingRef.current = next;
    setCreating(next);
    if (next) setMessage({ tone: "info", text: `등록되지 않은 바코드가 하나 더 있어요(${next.barcode}).`, create: { barcode: next.barcode } });
  }

  const term = text.trim();
  const isDigits = /^\d+$/.test(term);
  const isName = !isDigits && term.length >= 2;
  const debounced = useDebounced(isName ? term : "", 150);
  const search = useProductSearch(debounced);
  // 지금 적은 글자에 맞는 결과인지. 아니면(앞 글자의 결과) 흐리게 보여 주기만 하고 고를 수 없다.
  const fresh = isName && debounced === term && !search.isPlaceholderData && search.isSuccess;
  // 지금 적은 글자로 찾다가 실패했는지(이때는 결과를 기다리지 않고 다시 Enter를 누르게 한다).
  const failed = isName && debounced === term && search.isError && !search.isFetching;
  const shown = isName ? (search.data ?? []) : [];
  const results = fresh ? shown : [];
  const showList = open && shown.length > 0;
  const searching = isName && !failed && (!fresh || search.isFetching);

  useEffect(() => setActive(-1), [term]);

  useEffect(() => {
    if (!showList || active < 0) return;
    document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, showList, listId]);

  function added(p: Product, q: number) {
    onAddRef.current(p, q);
    setMessage({ tone: "done", text: `${p.name} ${q}개를 담았어요.` });
  }

  function add(p: Product, q: number) {
    added(p, q);
    setText("");
    setQty("1");
    setOpen(false);
    setActive(-1);
    inputRef.current?.focus();
  }

  function scan(code: string, q = 1) {
    setPending((list) => [...list, code]);
    chain.current = chain.current.then(async () => {
      try {
        added(await lookupBarcode(code), q);
      } catch (err) {
        if (err instanceof ApiError && err.code === "PRODUCT_NOT_FOUND") {
          if (!creatingRef.current) setMessage({ tone: "info", text: `등록되지 않은 바코드예요(${code}).`, create: { barcode: code } });
          openCreate({ barcode: code, quantity: q });
        } else {
          const text =
            err instanceof ApiError && err.code === "BAD_BARCODE"
              ? "바코드 숫자가 맞지 않아요. 다시 찍거나 이름으로 찾으세요."
              : err instanceof ApiError && err.code !== "NETWORK"
                ? err.message
                : "상품을 찾지 못했어요. 연결을 확인하고 Enter를 다시 누르세요.";
          setMessage({ tone: "error", text });
          // 못 찾은 바코드는 칸에 되돌려 둔다(칸이 비어 있을 때만, 새로 찍은 것을 지우지 않게).
          setText((t) => (t === "" ? code : t));
        }
      } finally {
        setPending((list) => {
          const i = list.indexOf(code);
          return i < 0 ? list : [...list.slice(0, i), ...list.slice(i + 1)];
        });
      }
    });
  }

  // scan은 setState와 ref만 쓰므로 처음 것을 계속 써도 된다.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus(), scan: (code: string) => scan(code) }), []);

  function pickFrom(list: readonly Product[], q: number, t: string) {
    if (list.length === 1) {
      add(list[0]!, q);
    } else if (list.length > 1) {
      setOpen(true);
      setActive(0);
      setMessage({ tone: "info", text: `${list.length}개가 맞아요. ↑↓로 고르고 Enter를 누르세요.` });
    } else {
      setMessage({ tone: "info", text: `‘${t}’ 상품이 없어요.`, create: { name: t } });
    }
  }

  // 결과가 오기 전에 Enter를 눌렀으면 결과가 오는 대로 이어서.
  useEffect(() => {
    if (!waiting) return;
    if (waiting.term !== term) {
      setWaiting(null);
      return;
    }
    // 기다리기 시작한 뒤에 난 실패만 본다(앞서 실패한 걸 다시 찾는 중이면 그 결과를 기다린다).
    if (failed && search.errorUpdatedAt >= waiting.since) {
      setWaiting(null);
      return;
    }
    if (!fresh) return;
    setWaiting(null);
    pickFrom(results, waiting.quantity, waiting.term);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting, fresh, failed, search.errorUpdatedAt, term, results]);

  function submit() {
    const q = readQty(qty);
    if (q === null) {
      setMessage({ tone: "error", text: `수량은 1부터 ${MAX_QTY}까지 적을 수 있어요.` });
      return;
    }
    if (isDigits) {
      if (term.length !== 13) {
        setMessage({ tone: "error", text: "바코드는 13자리예요. 숫자를 다시 확인하세요." });
        return;
      }
      // 칸을 바로 비워서 다음 바코드를 이어 찍을 수 있게.
      setText("");
      setQty("1");
      setMessage(null);
      scan(term, q);
      return;
    }
    if (term.length < 2) {
      setMessage({ tone: "error", text: "상품 이름은 두 글자 이상 적으세요." });
      return;
    }
    const picked = showList && fresh && active >= 0 ? results[active] : undefined;
    if (picked) {
      add(picked, q);
      return;
    }
    if (!fresh) {
      // 찾다가 실패했으면 Enter가 다시 찾기다.
      if (failed) void search.refetch();
      setWaiting({ term, quantity: q, since: Date.now() });
      return;
    }
    pickFrom(results, q, term);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
      // 한글을 조합하는 중의 Enter는 글자를 끝내는 것뿐이다.
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      submit();
    } else if (e.key === "ArrowDown" && results.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a + 1) % results.length);
    } else if (e.key === "ArrowUp" && results.length) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a <= 0 ? results.length - 1 : a - 1));
    } else if (e.key === "Escape" && showList) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  }

  const busy = pending.length > 0;
  const working = busy || waiting !== null;
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  useEffect(() => onBusyRef.current?.(working), [working]);

  return (
    <div className="relative">
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <label htmlFor={`${listId}-input`} className="sr-only">
            바코드 또는 상품 이름
          </label>
          <input
            ref={inputRef}
            id={`${listId}-input`}
            name="product-query"
            data-product-entry=""
            role="combobox"
            aria-expanded={showList}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
            aria-describedby={msgId}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            placeholder="바코드를 찍거나 상품 이름을 적으세요…"
            className={inputClass(message?.tone === "error", "h-12 pr-10 text-base")}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOpen(true);
              if (message?.tone !== "done") setMessage(null);
            }}
            onKeyDown={onKeyDown}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              setOpen(false);
              setActive(-1);
            }}
          />
          {(busy || searching) && <Spinner className="absolute top-1/2 right-3.5 -translate-y-1/2 text-ink-faint" />}
        </div>
        <div className="w-24 shrink-0">
          <label htmlFor={`${listId}-qty`} className="sr-only">
            수량
          </label>
          <div className="relative">
            <input
              id={`${listId}-qty`}
              name="product-quantity"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              disabled={disabled}
              className={inputClass(false, "num h-12 pr-8 text-base")}
              value={qty}
              onChange={(e) => {
                const v = e.target.value.replace(/\D/g, "");
                qtyBurst.track(qty, v);
                // 수량 칸에 바코드가 찍히면 몰아 들어온 숫자만 바코드 칸으로 넘기고, 사람이 친 수량은 둔다.
                if (v.length > 3) {
                  const { base, burst } = qtyBurst.split(v);
                  qtyBurst.reset();
                  setQty(base || "1");
                  setText(burst);
                  inputRef.current?.focus();
                  return;
                }
                setQty(v);
              }}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-ink-faint">
              개
            </span>
          </div>
        </div>
      </div>
      <ul
        id={listId}
        role="listbox"
        aria-label="찾은 상품"
        aria-busy={!fresh || undefined}
        hidden={!showList}
        className={cn(
          "absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto overscroll-contain rounded-panel border border-line bg-paper py-1 shadow-[0_10px_30px_-12px_rgb(27_35_30/0.3)]",
          "transition-opacity duration-150 ease-out",
          !fresh && "opacity-60",
        )}
      >
        {shown.map((p, i) => (
          <li
            key={p.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={fresh && i === active}
            aria-disabled={!fresh || undefined}
            title={p.name}
            onMouseDown={(e) => {
              e.preventDefault();
              if (!fresh) return;
              const q = readQty(qty);
              if (q === null) {
                setMessage({ tone: "error", text: `수량은 1부터 ${MAX_QTY}까지 적을 수 있어요.` });
                return;
              }
              add(p, q);
            }}
            onMouseMove={() => fresh && setActive(i)}
            className={cn("flex items-center gap-3 px-3 py-2", fresh && "cursor-pointer", fresh && i === active && "bg-leaf-soft")}
          >
            <span className="line-clamp-2 min-w-0 flex-1 font-semibold break-words">{p.name}</span>
            {p.category && <span className="shrink-0 text-sm text-ink-soft">{p.category}</span>}
            <span className="num w-14 shrink-0 text-right font-semibold">{formatPoints(p.price)}점</span>
          </li>
        ))}
      </ul>
      <div id={msgId} aria-live="polite">
        {busy && <p className="num mt-2 text-sm text-ink-soft">바코드 찾는 중… {pending.join(", ")}</p>}
        {waiting && <p className="mt-2 text-sm text-ink-soft">찾는 중이에요. 결과가 오면 이어서 담을게요…</p>}
        {failed && <p className="mt-2 text-sm font-medium text-danger">상품을 찾지 못했어요. 연결을 확인하고 Enter를 다시 누르세요.</p>}
        {message && (
          <p
            className={cn(
              "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium",
              message.tone === "error" ? "text-danger" : message.tone === "done" ? "text-leaf-strong" : "text-ink-soft",
            )}
          >
            {message.text}
            {message.create && (
              <button
                type="button"
                className="font-semibold text-leaf underline underline-offset-2 hover:text-leaf-strong"
                onClick={() => openCreate({ ...message.create!, quantity: readQty(qty) ?? 1 })}
              >
                새 상품으로 등록
              </button>
            )}
          </p>
        )}
      </div>
      <QuickProductModal
        open={creating !== null}
        onOpenChange={(o) => !o && closeCreate()}
        initial={creating ?? {}}
        restoreFocus={() => inputRef.current?.focus()}
        onCreated={(p) => {
          const q = creating?.quantity ?? 1;
          // 이름으로 찾다가 등록했으면 칸을 비운다. 바코드는 이미 비웠다.
          if (creating?.name) add(p, q);
          else added(p, q);
        }}
      />
    </div>
  );
});
