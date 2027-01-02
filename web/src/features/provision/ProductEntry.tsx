import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import { lookupBarcode, useProductSearch, type Product } from "../../api/provision";
import { Spinner } from "../../components/Button";
import { chosungRegex } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { alertBlocked } from "../../lib/alertSound";
import { formatPoints, isEan13 } from "../../lib/points";
import { GUARD_MS } from "../../lib/pressGuard";
import { isTouch } from "../../lib/touch";
import { MAX_QTY } from "./cart";
import { CategoryTag } from "../../components/CategoryTag";
import { inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { Mark } from "../../components/Mark";
import { toastError } from "../../components/toast";
import { josa } from "../../lib/josa";
import { searchCatalog, useCatalog } from "./catalog";
import { KeyHint } from "./CustomerSearch";
import { NewProductPanel } from "./NewProductPanel";
import { useScanBurst } from "./scanBurst";
import { useChangeEffect } from "../../lib/useChangeEffect";

export interface ProductEntryHandle {
  focus: () => void;
  /** 다른 칸(수량 칸 등)에 잘못 찍힌 바코드를 넘겨받는다. */
  scan: (code: string) => void;
}

/** 담는 칸이 하는 일. scan 바코드를 찾는 중, search 이름으로 찾는 중, create 처음 보는 바코드로, named 이름으로 등록 칸이 열림, save 그 상품을 등록하는 중(끝나야 담긴다). */
export type EntryBusy = "scan" | "search" | "create" | "named" | "save" | null;

/** 새 상품 등록 칸이 열려 있는지(등록하는 중까지). */
export const panelOpen = (busy: EntryBusy) => busy === "create" || busy === "named" || busy === "save";
/** 등록 칸이 열려 있어 다른 일을 못 하는 까닭의 앞 문장. */
export const panelText = (busy: EntryBusy) => (busy === "named" ? "새 상품 등록 칸이 열려 있어요." : "처음 보는 바코드 칸이 열려 있어요.");

/** 찾는 동안 기록 단추를 못 누르는 까닭. */
export const SEARCHING = {
  scan: "바코드를 찾는 중이에요. 다 담기면 기록할 수 있어요.",
  search: "상품을 찾는 중이에요. 다 담기면 기록할 수 있어요.",
} as const;

interface NewProduct {
  name?: string;
  barcode?: string;
  quantity: number;
}
/** qty: 수량 칸이 틀린 것(상품 칸이 아니라 수량 칸이 빨개진다). */
type Message = { tone: "info" | "error" | "done"; text: string; create?: NewProduct; qty?: boolean };

/** 담았다는 글이 떠 있는 시간. */
const DONE_MS = 3000;
export const BAD_BARCODE = "바코드 숫자가 맞지 않아요. 다시 찍거나 이름으로 찾아 주세요.";
const NOT_FOUND_NOW = "상품을 찾지 못했어요. 연결을 확인하고 Enter를 다시 눌러 주세요.";
/** 못 찾은 바코드를 모두 적는다. 하나이고 칸에 되돌려 놓았으면 Enter로 다시 찾는다. */
const missedText = (codes: readonly string[], text: string) =>
  `${codes.length === 1 && codes[0] === text ? NOT_FOUND_NOW : `${codes.length === 1 ? "상품을" : `상품 ${codes.length}개를`} 찾지 못했어요. 연결을 확인하고 다시 찍어 주세요.`} (${codes.join(", ")})`;
const BAD_QTY: Message = { tone: "error", text: `수량은 1부터 ${MAX_QTY}까지 적을 수 있어요.`, qty: true };
/** 한꺼번에 몰아 들어온 숫자가 이만큼이면 바코드로 본다. 사람 손으로는 이렇게 몰아 칠 수 없다. */
const SCAN_BURST = 4;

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
 * 바코드 또는 상품 이름 한 칸. 상품은 미리 받아 둔 목록(catalog.ts)에서 찾아 그 자리에서 담는다. 서버에는 목록에 없는 바코드만 한 번 묻고,
 * 목록을 아직 못 받았을 때만 전처럼 서버에서 찾는다.
 * - 바코드(13자리)를 찍고 Enter → 칸을 바로 비우고 찾아서 담는다(찾는 동안 다음 바코드를 찍어도 된다).
 *   처음 보는 바코드면 칸 아래에 등록 칸이 열린다(창을 띄우지 않아 이어 찍을 수 있다).
 * - 이름 2글자 이상 → 아래 목록에서 ↑↓로 고르고 Enter. 후보가 여럿이면 저절로 첫 번째를 담지 않는다.
 *   초성으로 찾았으면 하나뿐이어도 다른 상품일 수 있어, 골라 두기만 하고 한 번 더 눌러야 담는다.
 */
export const ProductEntry = forwardRef<
  ProductEntryHandle,
  {
    /** 담았으면 true. 그사이 담을 수 없게 됐으면(기록이 시작됐거나 고객이 사라짐) false. */
    onAdd: (p: Product, quantity: number) => boolean;
    /** 누구에게 담기는지(등록 칸 안내에 쓴다). */
    customerName: string;
    /** 찾거나 등록하는 중인지. 그동안 저장하면 그 물품이 빠지므로 부모가 저장을 막는다. */
    onBusyChange?: (busy: EntryBusy) => void;
    /** 지금은 담을 수 없는 까닭(기록을 보내는 중). 칸은 그대로 열어 두어 찍힌 바코드가 사라지지 않고, 담지 않았다고 알린다. */
    hold?: string | null;
    /** 칸 아래 글 줄의 오른쪽에 둘 것(같이 담는 직원). */
    aside?: ReactNode;
  }
>(function ProductEntry({ onAdd, customerName, onBusyChange, hold = null, aside }, ref) {
  const catalog = useCatalog();
  const latest = useRef({ catalog, hold });
  latest.current = { catalog, hold };
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const msgId = useId();
  const [text, setText] = useState("");
  const [qty, setQty] = useState("1");
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [creating, setCreating] = useState<NewProduct | null>(null);
  const [saving, setSaving] = useState(false);
  // 찾고 있는 바코드들. 찍은 순서대로 담는다.
  const [pending, setPending] = useState<string[]>([]);
  /** 연결이 끊겨 찾지 못한 바코드. 그 뒤에 다른 상품을 담아도 묻히지 않게, 찾거나 글을 닫을 때까지 보인다. */
  const [missed, setMissed] = useState<readonly string[]>([]);
  const forget = (code: string) => setMissed((list) => (list.includes(code) ? list.filter((c) => c !== code) : list));
  const chain = useRef<Promise<void>>(Promise.resolve());
  // 이름을 적고 결과가 오기 전에 Enter를 누른 것. 결과가 오면 이어서 처리한다.
  const [waiting, setWaiting] = useState<{ term: string; quantity: number; since: number } | null>(null);
  const onAddRef = useRef(onAdd);
  onAddRef.current = onAdd;
  // 등록 칸이 열려 있는 동안 또 모르는 바코드가 나오면 줄을 세워 두고, 칸을 닫거나 등록하면 다음 것을 연다.
  const creatingRef = useRef<NewProduct | null>(null);
  const unknown = useRef<{ barcode: string; quantity: number }[]>([]);
  /** 줄 서 있는 바코드(보이는 것). 그사이 다른 상품을 담아도 남아 있다는 안내가 지워지지 않게 따로 둔다. */
  const [queued, setQueued] = useState<string[]>([]);
  const syncQueued = () => setQueued([...new Set(unknown.current.map((u) => u.barcode))]);
  const qtyBurst = useScanBurst();

  // 막힌 순간(#40) 1: 잘못된 바코드(13자리가 아니거나 검사 숫자가 틀림). 칸의 숫자는 남기고, 다음에 찍으면 덮어쓰이게 골라 둔다.
  function rejectBarcode(code: string, text: string) {
    alertBlocked();
    setMessage({ tone: "error", text });
    selectCode(code);
  }
  /** 칸에 남은 바코드를 골라 두어, 다음에 찍으면 뒤에 붙지 않고 덮어쓰이게 한다. 되돌려 놓은 숫자가 칸에 그려지는 바로 그때 고른다. */
  const [toSelect, selectCode] = useReducer((_: { code: string } | null, code: string) => ({ code }), null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (toSelect && el && document.activeElement === el && el.value === toSelect.code) el.select();
  }, [toSelect]);
  /** 등록 칸을 연다. 막힌 순간(#40) 2(처음 보는 바코드를 찍음, 줄 서 있던 다음 바코드)는 부르는 쪽이 울린다: 직원이 단추로 직접 연 것은 막힌 일이 아니다. */
  function showCreate(c: NewProduct) {
    creatingRef.current = c;
    setCreating(c);
  }

  function openCreate(c: NewProduct, scanned = false) {
    if (!creatingRef.current) {
      if (scanned) alertBlocked();
      return showCreate(c);
    }
    if (c.barcode) {
      unknown.current.push({ barcode: c.barcode, quantity: c.quantity });
      syncQueued();
      setMessage(null);
    }
  }
  /** 등록 칸을 닫고, 줄 서 있는 바코드가 있으면 이어서 연다. 같은 바코드로 여러 번 찍힌 것은 함께 끝낸다. */
  function closeCreate(product?: Product) {
    const done = creatingRef.current;
    if (!done) return;
    const code = product?.barcode ?? done.barcode;
    const same = unknown.current.filter((u) => u.barcode === code);
    unknown.current = unknown.current.filter((u) => u.barcode !== code);
    creatingRef.current = null;
    setCreating(null);
    if (product) {
      if (done.name !== undefined) {
        // 이름으로 찾다가 등록했으면 칸을 비운다. 바코드는 이미 비웠다.
        setText("");
        setQty("1");
      }
      added(product, same.reduce((n, u) => n + u.quantity, done.quantity));
    } else if (done.barcode) {
      setMessage({ tone: "info", text: `처음 보는 바코드예요(${done.barcode}).`, create: done });
    }
    const next = unknown.current.shift();
    if (next) {
      // 아직 더 있으면 줄 서 있는 것을 알리는 글이 대신 보인다.
      setMessage(unknown.current.length ? null : { tone: "info", text: `처음 보는 바코드가 하나 더 있어요(${next.barcode}).` });
      alertBlocked();
      showCreate(next);
    } else inputRef.current?.focus();
    syncQueued();
  }

  // 담았다는 글은 잠깐만.
  useEffect(() => {
    if (message?.tone !== "done") return;
    const t = setTimeout(() => setMessage((m) => (m === message ? null : m)), DONE_MS);
    return () => clearTimeout(t);
  }, [message]);

  const term = text.trim();
  const isDigits = /^\d+$/.test(term);
  // 한 글자 상품(쌀 등)도 이름으로 찾을 수 있게 한 글자부터 찾는다.
  const isName = !isDigits && term.length >= 1;
  const local = useMemo(() => (catalog && isName ? searchCatalog(catalog, term) : null), [catalog, isName, term]);
  const debounced = useDebounced(isName && !catalog ? term : "", 150);
  const search = useProductSearch(debounced);
  // 지금 적은 글자에 맞는 결과인지. 아니면(앞 글자의 결과) 흐리게 보여 주기만 하고 고를 수 없다.
  const fresh = isName && (local !== null || (debounced === term && !search.isPlaceholderData && search.isSuccess));
  // 지금 적은 글자로 찾다가 실패했는지(이때는 결과를 기다리지 않고 다시 Enter를 누르게 한다).
  const failed = isName && !local && debounced === term && search.isError && !search.isFetching;
  const shown = isName ? (local ?? search.data ?? []) : [];
  const results = fresh ? shown : [];
  const showList = open && shown.length > 0;
  /** 칸 아래 글(담았다는 글 말고)이 있으면 목록을 그 아래로 내린다. "3개가 맞아요" 같은 안내를 목록이 덮지 않게. */
  const listBelowMessage = failed || pending.length > 0 || waiting !== null || missed.length > 0 || (message !== null && message.tone !== "done");
  const searching = isName && !failed && !local && (!fresh || search.isFetching);

  useChangeEffect(() => setActive(-1), [term]);

  useChangeEffect(() => {
    if (!showList || active < 0) return;
    document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, showList, listId]);

  /** 지금은 담을 수 없으면 알리고 true. 화면이 바뀌어도(기록이 끝남) 읽을 수 있게 알림으로 남긴다. */
  function held(what: string) {
    const why = latest.current.hold;
    if (why) {
      alertBlocked();
      toastError(null, `${why} ${josa(what, "은/는")} 담지 않았어요. \n끝난 뒤에 다시 담아 주세요.`, "held-scan");
    }
    return why !== null;
  }
  /** 담는다. 못 찾았던 것이면 정말 담은 때에만 글에서 뺀다. */
  function added(p: Product, q: number) {
    if (held(p.name)) return;
    if (!onAddRef.current(p, q)) {
      alertBlocked();
      toastError(null, `${josa(p.name, "은/는")} 담지 않았어요. 화면을 확인하고 다시 담아 주세요.`, "held-scan");
      return;
    }
    if (p.barcode) forget(p.barcode);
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
    const known = latest.current.catalog?.byBarcode.get(code);
    if (known) return added(known, q);
    if (held(`바코드 ${code}`)) return;
    setPending((list) => [...list, code]);
    chain.current = chain.current.then(async () => {
      try {
        added(await lookupBarcode(code), q);
      } catch (err) {
        const why = err instanceof ApiError ? err.code : null;
        if (why === "PRODUCT_NOT_FOUND") {
          forget(code);
          openCreate({ barcode: code, quantity: q }, true);
        } else {
          // 못 찾은 바코드는 칸에 되돌려 둔다(칸이 비어 있을 때만, 새로 찍은 것을 지우지 않게).
          setText((t) => (t === "" ? code : t));
          if (why === "BAD_BARCODE") {
            forget(code);
            return rejectBarcode(code, BAD_BARCODE);
          }
          selectCode(code);
          setMissed((list) => (list.includes(code) ? list : [...list, code]));
          setMessage(why && why !== "NETWORK" ? { tone: "error", text: (err as ApiError).message } : null);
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

  /** 초성으로 찾은 것 가운데 첫 줄을 골라 둔 때. 이어진 누르기가 보기도 전에 담지 않게. */
  const choseAt = useRef(-GUARD_MS);
  function pickFrom(list: readonly Product[], q: number, t: string) {
    const byInitials = chosungRegex(t) !== null;
    if (list.length === 1 && !byInitials) {
      add(list[0]!, q);
    } else if (list.length > 0) {
      setOpen(true);
      setActive(0);
      if (byInitials) choseAt.current = performance.now();
      setMessage({ tone: "info", text: `${list.length}개가 맞아요. ${isTouch() ? "목록에서 골라 주세요." : list.length === 1 ? "맞으면 Enter를 한 번 더 눌러 주세요." : "↑↓로 고르고 Enter를 눌러 주세요."}` });
    } else {
      setMessage({ tone: "info", text: `‘${t}’ 상품이 없어요.`, create: { name: byInitials ? "" : t, quantity: q } });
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
      setMessage(BAD_QTY);
      return;
    }
    if (isDigits) {
      if (term.length !== 13) return rejectBarcode(term, "바코드는 13자리예요. 숫자를 다시 확인해 주세요.");
      if (!isEan13(term)) return rejectBarcode(term, BAD_BARCODE);
      // 칸을 바로 비워서 다음 바코드를 이어 찍을 수 있게.
      setText("");
      setQty("1");
      setMessage(null);
      scan(term, q);
      return;
    }
    if (!term) return;
    const picked = showList && fresh && active >= 0 ? results[active] : undefined;
    if (picked) {
      if (performance.now() - choseAt.current >= GUARD_MS) add(picked, q);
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
      // 누르고 있어도 한 번만("3개가 맞아요"를 읽기 전에 첫 상품이 담기지 않게).
      if (!e.repeat) submit();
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

  const looking = pending.length > 0;
  const busy: EntryBusy = creating ? (saving ? "save" : creating.barcode ? "create" : "named") : looking ? "scan" : waiting !== null ? "search" : null;
  const onBusyRef = useRef(onBusyChange);
  onBusyRef.current = onBusyChange;
  useEffect(() => onBusyRef.current?.(busy), [busy]);

  function pickByMouse(p: Product) {
    const q = readQty(qty);
    if (q === null) setMessage(BAD_QTY);
    else add(p, q);
  }

  return (
    <div className="flex shrink-0 flex-col">
      <div className="relative">
        <div className="flex items-end gap-3">
          <div className="relative min-w-0 flex-1">
            <label htmlFor={`${listId}-input`} className="sr-only">
              바코드 또는 상품 이름
            </label>
            <Icon name="scan" size={24} className="pointer-events-none absolute top-1/2 left-[18px] -translate-y-1/2 text-forest" />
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
              placeholder="상품 검색하기"
              className={inputClass((message?.tone === "error" && !message.qty) || missed.includes(term), "h-16 scroll-mt-4 rounded-ctl-lg pr-12 pl-14 text-[22px] placeholder:text-[19px] placeholder:font-medium")}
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
            {(looking || searching) && <Spinner className="absolute top-1/2 right-[18px] -translate-y-1/2 text-mut" />}
          </div>
          <div className="flex w-24 shrink-0 flex-col gap-1.5">
            <label htmlFor={`${listId}-qty`} className="text-[13.5px] font-bold">
              수량
            </label>
            <div className="relative">
              <input
                id={`${listId}-qty`}
                name="product-quantity"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="off"
                aria-invalid={message?.qty || undefined}
                aria-describedby={message?.qty ? msgId : undefined}
                className={inputClass(!!message?.qty, "num h-16 rounded-ctl-lg pr-9 text-[22px]")}
                value={qty}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, "");
                  qtyBurst.track(qty, v);
                  // 수량 칸에 바코드가 찍히면 몰아 들어온 숫자만 바코드 칸으로 넘기고, 사람이 친 수량은 둔다.
                  const { base, burst } = qtyBurst.split(v);
                  if (burst.length >= SCAN_BURST) {
                    qtyBurst.reset();
                    setQty(base || "1");
                    setText(burst);
                    setMessage(null);
                    inputRef.current?.focus();
                    return;
                  }
                  setQty(v);
                  // 손으로 친 네 자리(1000)는 바로 알리고, 고치면 그 글을 지운다. 상품 칸에 적은 것은 건드리지 않는다.
                  if (v.length > 3) setMessage(BAD_QTY);
                  else setMessage((m) => (m?.qty ? null : m));
                }}
                onFocus={(e) => e.target.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (!e.repeat) submit();
                  }
                }}
              />
              <span aria-hidden className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[15px] text-mut">
                개
              </span>
            </div>
          </div>
        </div>
        <div hidden={!showList} className={cn("absolute right-[108px] left-0 z-20 rounded-ctl-lg bg-surface p-1.5 shadow-float", listBelowMessage ? "top-[calc(100%+34px)]" : "top-[calc(100%+8px)]")}>
          <ul
            id={listId}
            role="listbox"
            aria-label="찾은 상품"
            aria-busy={!fresh || undefined}
            className={cn("max-h-80 touch:max-h-[min(320px,calc(var(--room,100dvh)-150px))] overflow-y-auto overscroll-contain", !fresh && "opacity-60")}
          >
            {shown.map((p, i) => {
              const on = fresh && i === active;
              return (
                <li
                  key={p.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={on}
                  aria-disabled={!fresh || undefined}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (fresh) pickByMouse(p);
                  }}
                  onMouseMove={() => fresh && setActive(i)}
                  className={cn("flex min-h-[43px] touch:min-h-12 items-center justify-between gap-3 rounded-[10px] px-3 py-2", fresh && "cursor-pointer", on && "bg-mint")}
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="min-w-0">
                      <Mark text={p.name} q={term} />
                    </span>
                    <CategoryTag name={p.category} />
                  </span>
                  <span className="num flex shrink-0 items-center gap-2">
                    <b>{formatPoints(p.price)}점</b>
                    {on && <Kbd keys={["Enter"]} />}
                  </span>
                </li>
              );
            })}
          </ul>
          <div aria-hidden className="mt-1 flex touch:hidden flex-wrap items-center gap-x-[18px] gap-y-1 border-t border-line2 px-3 pt-2 pb-1 text-[12px] text-mut">
            <KeyHint keys={["↑", "↓"]}>옮기기</KeyHint>
            <KeyHint keys={["Enter"]}>담기</KeyHint>
            <KeyHint keys={["Esc"]}>닫기</KeyHint>
          </div>
        </div>
      </div>
      {/* 찍을 때마다 아래 표가 오르내리지 않게 한 줄 자리를 늘 비워 둔다. */}
      <div className="mt-1.5 flex min-h-[21px] items-start justify-between gap-4 text-[14px]">
        <div id={msgId} aria-live="polite" className="min-w-0">
          {missed.length > 0 && !looking && (
            <p className="num font-semibold break-words text-red">
              {missedText(missed, term)}
              <span aria-hidden> · </span>
              <button
                type="button"
                aria-label="못 찾은 상품 글 닫기"
                className="rounded-key touch:py-3 font-bold underline underline-offset-2"
                onClick={() => {
                  setMissed([]);
                  inputRef.current?.focus();
                }}
              >
                닫기
              </button>
            </p>
          )}
          {looking ? (
            <p className="num text-mut">바코드를 찾는 중이에요… {pending.join(", ")}</p>
          ) : waiting ? (
            <p className="text-mut">찾는 중이에요. 결과가 오면 이어서 담을게요…</p>
          ) : failed && !message?.qty ? (
            // 수량 칸이 빨간 동안에는 그 까닭이 먼저다. 찾기가 늦게 실패해도 덮지 않는다.
            <p className="font-semibold text-red">{NOT_FOUND_NOW}</p>
          ) : !message && creating && queued.length > 0 ? (
            <p className="keep-lines num text-ink2">
              {`처음 보는 바코드가 ${queued.length === 1 ? "하나" : `${queued.length}개`} 더 있어요(${queued.join(", ")}).\n지금 칸을 등록하거나 닫으면 이어서 열려요.`}
            </p>
          ) : (
            message && (
              <p
                className={cn(
                  "keep-lines num",
                  message.tone === "error" ? "font-semibold text-red" : message.tone === "done" ? "font-semibold text-pine" : "text-ink2",
                )}
              >
                {message.text}
                {message.create && (
                  <>
                    <span aria-hidden> · </span>
                    <button
                      type="button"
                      className="rounded-key touch:py-3 font-bold text-pine underline underline-offset-2 hover:text-forest"
                      onClick={() => {
                        setMessage(null);
                        openCreate(message.create!);
                      }}
                    >
                      새 상품으로 등록
                    </button>
                  </>
                )}
              </p>
            )
          )}
        </div>
        {aside}
      </div>
      {creating && (
        <NewProductPanel
          key={creating.barcode ?? "by-name"}
          name={creating.name}
          barcode={creating.barcode}
          customerName={customerName}
          onScan={(code) => scan(code)}
          onCreated={(p) => closeCreate(p)}
          onClose={() => closeCreate()}
          onPendingChange={setSaving}
        />
      )}
    </div>
  );
});
