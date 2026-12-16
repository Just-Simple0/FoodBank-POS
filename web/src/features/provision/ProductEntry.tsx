import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import { ApiError } from "../../api/client";
import { lookupBarcode, useProductSearch, type Product } from "../../api/provision";
import { Spinner } from "../../components/Button";
import { cn } from "../../lib/cn";
import { formatPoints } from "../../lib/points";
import { inputClass } from "./Field";
import { MAX_QTY } from "./cart";
import { QuickProductModal } from "./QuickProductModal";

export interface ProductEntryHandle {
  focus: () => void;
}

/**
 * 바코드 또는 상품 이름 한 칸.
 * - 바코드(13자리)를 찍거나 적고 Enter → 담는다. 없는 바코드면 바로 등록 창.
 * - 이름 2글자 이상 → 아래 목록에서 ↑↓로 고르고 Enter. 후보가 여럿이면 저절로 첫 번째를 담지 않는다.
 */
export const ProductEntry = forwardRef<ProductEntryHandle, { onAdd: (p: Product, quantity: number) => void; disabled?: boolean }>(
  function ProductEntry({ onAdd, disabled }, ref) {
    const inputRef = useRef<HTMLInputElement>(null);
    useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);
    const listId = useId();
    const msgId = useId();
    const [text, setText] = useState("");
    const [qty, setQty] = useState("1");
    const [active, setActive] = useState(-1);
    const [open, setOpen] = useState(false);
    const [message, setMessage] = useState<{ tone: "info" | "error"; text: string; create?: { name?: string; barcode?: string } } | null>(null);
    const [busy, setBusy] = useState(false);
    const [creating, setCreating] = useState<{ name?: string; barcode?: string } | null>(null);

    const term = text.trim();
    const isDigits = /^\d+$/.test(term);
    const search = useProductSearch(term);
    // 적은 글자와 맞는 결과만 쓴다(이전 결과를 잠깐 보여 주는 동안 Enter로 엉뚱한 것을 담지 않게).
    const results = !isDigits && term.length >= 2 && !search.isPlaceholderData ? (search.data ?? []) : [];
    const showList = open && results.length > 0;

    useEffect(() => {
      setActive(-1);
    }, [term]);

    function quantity(): number | null {
      const q = Number(qty);
      if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) {
        setMessage({ tone: "error", text: `수량은 1부터 ${MAX_QTY}까지 적을 수 있어요.` });
        return null;
      }
      return q;
    }

    function add(p: Product, q: number) {
      onAdd(p, q);
      setText("");
      setQty("1");
      setOpen(false);
      setMessage(null);
      inputRef.current?.focus();
    }

    async function submit() {
      if (busy) return;
      const q = quantity();
      if (q === null) return;
      if (isDigits) {
        if (term.length !== 13) {
          setMessage({ tone: "error", text: "바코드는 13자리예요. 숫자를 다시 확인하세요." });
          return;
        }
        setBusy(true);
        try {
          add(await lookupBarcode(term), q);
        } catch (err) {
          if (err instanceof ApiError && err.code === "PRODUCT_NOT_FOUND") {
            setMessage({ tone: "info", text: "등록되지 않은 바코드예요.", create: { barcode: term } });
            setCreating({ barcode: term });
          } else if (err instanceof ApiError && err.code === "BAD_BARCODE") {
            setMessage({ tone: "error", text: "바코드 숫자가 맞지 않아요. 다시 찍거나 이름으로 찾으세요." });
          } else {
            setMessage({ tone: "error", text: err instanceof ApiError ? err.message : "상품을 찾지 못했어요." });
          }
        } finally {
          setBusy(false);
        }
        return;
      }
      if (term.length < 2) {
        setMessage({ tone: "error", text: "상품 이름은 두 글자 이상 적으세요." });
        return;
      }
      const picked = results[active];
      if (picked) {
        add(picked, q);
        return;
      }
      if (results.length === 1) {
        add(results[0]!, q);
        return;
      }
      if (results.length > 1) {
        setOpen(true);
        setActive(0);
        setMessage({ tone: "info", text: `${results.length}개가 맞아요. ↑↓로 고르고 Enter를 누르세요.` });
        return;
      }
      if (search.isFetching) {
        setMessage({ tone: "info", text: "찾고 있어요… 잠시 뒤 다시 Enter를 누르세요." });
        return;
      }
      setMessage({ tone: "info", text: `‘${term}’ 상품이 없어요.`, create: { name: term } });
    }

    function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        void submit();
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
      }
    }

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
              role="combobox"
              aria-expanded={showList}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
              aria-describedby={message ? msgId : undefined}
              autoComplete="off"
              spellCheck={false}
              disabled={disabled}
              placeholder="바코드를 찍거나 상품 이름을 적으세요…"
              className={inputClass(message?.tone === "error", "h-12 pr-10 text-base")}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setOpen(true);
                setMessage(null);
              }}
              onKeyDown={onKeyDown}
              onBlur={() => setOpen(false)}
            />
            {(busy || (search.isFetching && !isDigits && term.length >= 2)) && (
              <Spinner className="absolute top-1/2 right-3.5 -translate-y-1/2 text-ink-faint" />
            )}
          </div>
          <div className="w-24 shrink-0">
            <label htmlFor={`${listId}-qty`} className="sr-only">
              수량
            </label>
            <div className="relative">
              <input
                id={`${listId}-qty`}
                name="product-quantity"
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_QTY}
                autoComplete="off"
                disabled={disabled}
                className={inputClass(false, "num h-12 pr-8 text-base")}
                value={qty}
                onChange={(e) => setQty(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void submit();
                  }
                }}
              />
              <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-ink-faint">
                개
              </span>
            </div>
          </div>
        </div>
        {showList && (
          <ul
            id={listId}
            role="listbox"
            aria-label="찾은 상품"
            className="absolute inset-x-0 top-full z-20 mt-1 max-h-80 overflow-y-auto overscroll-contain rounded-panel border border-line bg-paper py-1 shadow-[0_10px_30px_-12px_rgb(27_35_30/0.3)]"
          >
            {results.map((p, i) => (
              <li
                key={p.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  const q = quantity();
                  if (q !== null) add(p, q);
                }}
                onMouseMove={() => setActive(i)}
                className={cn("flex cursor-pointer items-center gap-3 px-3 py-2", i === active && "bg-leaf-soft")}
              >
                <span className="min-w-0 flex-1 truncate font-semibold">{p.name}</span>
                {p.category && <span className="shrink-0 text-sm text-ink-soft">{p.category}</span>}
                <span className="num w-14 shrink-0 text-right font-semibold">{formatPoints(p.price)}점</span>
              </li>
            ))}
          </ul>
        )}
        <div id={msgId} aria-live="polite" className="min-h-0">
          {message && (
            <p className={cn("mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium", message.tone === "error" ? "text-danger" : "text-ink-soft")}>
              {message.text}
              {message.create && (
                <button
                  type="button"
                  className="font-semibold text-leaf underline underline-offset-2 hover:text-leaf-strong"
                  onClick={() => setCreating(message.create!)}
                >
                  새 상품으로 등록
                </button>
              )}
            </p>
          )}
        </div>
        <QuickProductModal
          open={creating !== null}
          onOpenChange={(o) => {
            if (!o) {
              setCreating(null);
              requestAnimationFrame(() => inputRef.current?.focus());
            }
          }}
          initial={creating ?? {}}
          onCreated={(p) => {
            const q = Number(qty);
            add(p, Number.isInteger(q) && q >= 1 && q <= MAX_QTY ? q : 1);
          }}
        />
      </div>
    );
  },
);
