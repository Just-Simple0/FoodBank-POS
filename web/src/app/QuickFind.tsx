import { useQuery } from "@tanstack/react-query";
import { Dialog } from "radix-ui";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { api } from "../api/client";
import type { CustomerPage, CustomerView } from "../api/customers";
import type { Product } from "../api/products";
import { Button, Spinner } from "../components/Button";
import { Icon, type IconName } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import { CustomerEditor, type EditorTarget } from "../features/customers/CustomerEditor";
import { StatusTag } from "../features/customers/StatusTag";
import { ProductPanel, type ProductTarget } from "../features/products/ProductPanel";
import { cn } from "../lib/cn";
import { formatDay, formatPhone } from "../lib/format";
import { josa } from "../lib/josa";
import { formatPoints, isEan13 } from "../lib/points";
import { rem } from "../lib/textSize";
import type { FindState } from "../lib/useFind";
import { canSee, hiddenScreen, matchScreens, matchTabFinds, mixedScreen, squash, tabName, type Screen, type TabFind } from "./screens";
import { useChangeEffect } from "../lib/useChangeEffect";
import { usePortalHost, usePutAway } from "../components/PortalHost";

/** 묶음마다 보여 줄 수. 더 있으면 '더 보기'로 그 탭의 검색으로 넘긴다. */
const PER_GROUP = 5;
/** 옆 줄 너비. AppShell이 정한다. */
const RAIL = `var(--rail-w, ${rem(84)})`;
/** 치는 동안 서버에 묻지 않고 잠깐 멈췄을 때 묻는다. */
const DEBOUNCE_MS = 150;
const NONE_C: CustomerView[] = [];
const NONE_P: Product[] = [];

type Item =
  | { kind: "customer"; key: string; customer: CustomerView }
  | { kind: "product"; key: string; product: Product }
  | { kind: "screen"; key: string; screen: Screen }
  | ({ kind: "find"; key: string } & TabFind)
  | { kind: "more"; key: string; what: "customers" | "products"; label: string };

/** 고객 추가 판을 연다. 찾던 이름을 이름 칸에 옮겨 적는다. */
type NewCustomer = { kind: "new-customer"; name: string };

const ENTER_LABEL: Record<Item["kind"], string> = {
  customer: "고객 정보 열기",
  product: "상품 고치기",
  screen: "그 화면으로 가기",
  find: "그 탭에서 찾기",
  more: "그 탭에서 더 보기",
};

function useDebounced(value: string, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** 찾은 글자를 굵게 칠한다(띄어쓰기·대소문자 무시는 하지 않고, 그대로 들어 있을 때만). */
function Mark({ text, q }: { text: string; q: string }) {
  const k = q.trim();
  const at = k ? text.toLowerCase().indexOf(k.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-extrabold text-pine">{text.slice(at, at + k.length)}</mark>
      {text.slice(at + k.length)}
    </>
  );
}

/**
 * 전체 찾기(C안의 Ctrl+K). 고객 · 상품 · 화면을 한 칸에서 찾아 바로 간다. 찾을 말에 탭 이름을 붙이면 그 탭에서 찾는다(#103).
 * 고객·상품을 고르면 지금 화면 위에 그 고치기 판을 열고, 닫으면 찾기를 열기 전 칸으로 초점이 돌아간다.
 */
export function QuickFind({
  open,
  onOpenChange,
  manager,
  returnTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  manager: boolean;
  /** 찾기를 열기 전 초점이 있던 칸. 닫으면 여기로 돌아간다. */
  returnTo: () => HTMLElement | null;
}) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [customerTarget, setCustomerTarget] = useState<EditorTarget | null>(null);
  const [productTarget, setProductTarget] = useState<ProductTarget | null>(null);
  /** 고른 뒤 창이 닫힐 때 원래 칸으로 돌아가지 않게(고치기 창이나 새 화면이 초점을 가져간다). */
  const chosen = useRef(false);
  const productDeleted = useRef(false);
  const host = usePortalHost();
  const putAway = usePutAway();

  const backToOrigin = () => {
    const el = returnTo();
    if (el?.isConnected) {
      el.focus();
      return;
    }
    // 연 칸이 사라졌으면(창 폭이 바뀌어 옆 줄이 바뀐 경우 등) 지금의 '찾기' 단추로, 없으면 본문으로.
    (document.querySelector<HTMLElement>("[data-find-button]") ?? document.getElementById("main"))?.focus();
  };

  const choose = (item: Item | NewCustomer) => {
    chosen.current = true;
    onOpenChange(false);
    switch (item.kind) {
      case "customer":
        setCustomerTarget({ kind: "edit", id: item.customer.id });
        break;
      case "new-customer":
        setCustomerTarget({ kind: "new", name: item.name });
        break;
      case "product":
        setProductTarget({ kind: "edit", id: item.product.id });
        break;
      case "screen":
        navigate(item.screen.to);
        break;
      case "find":
        // 그 탭의 거르기·정렬·쪽은 처음 상태로 연다.
        if (item.screen.find === "q") navigate(`${item.screen.to}?q=${encodeURIComponent(item.q)}`);
        // 이미 그 탭이면 방문 기록을 쌓지 않는다. 앞에 찾던 말은 기록에 남지 않아, 뒤로 가기를 한 번 헛되이 누르게 된다.
        else navigate(item.screen.to, { state: { find: item.q } satisfies FindState, replace: pathname === item.screen.to });
        break;
      case "more": {
        // 여기서는 초성으로 찾지 않는다(#104). 더 보기로 연 목록도 같게, 자음이 든 말이면 그렇게 적어 준다.
        const literal = /[ㄱ-ㅎ]/.test(item.label) ? "&literal=1" : "";
        // 책임자의 고객 탭은 평소 지원 고객만 보이니, 여기서 찾은 것과 같게 모든 상태로 연다.
        navigate(item.what === "customers" ? `/customers?q=${encodeURIComponent(item.label)}${literal}${manager ? "&status=all" : ""}` : `/products?q=${encodeURIComponent(item.label)}${literal}`);
        break;
      }
    }
  };

  return (
    <>
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Portal container={host}>
          {/* 하루에도 수십 번 여닫는 창이라 움직임 없이 바로 뜨고 닫힌다. */}
          <Dialog.Overlay className="fixed inset-0 z-40 bg-scrim" />
          <Dialog.Content
            aria-describedby={undefined}
            // 본문(옆 줄 오른쪽) 가운데에, 본문 폭 안에 들어가게. 좁은 창에서는 미리보기를 숨긴다.
            style={{
              left: `calc(${RAIL} + (100vw - ${RAIL}) / 2)`,
              width: `min(${rem(820)}, calc(100vw - ${RAIL} - ${rem(32)}))`,
            }}
            // 태블릿에서는 화면 키보드 위에 다 들게 높이와 자리를 줄인다(lib/touch.ts).
            className="finder fixed top-[92px] touch:top-[calc(min(92px,var(--room,100dvh)*0.12)+var(--pan,0px))] z-50 flex max-h-[min(640px,calc(100dvh-120px))] touch:max-h-[min(640px,calc(var(--room,100dvh)*0.88-28px))] flex-col rounded-dialog bg-surface p-2 shadow-dialog focus-visible:outline-none"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              if (putAway()) return;
              if (chosen.current) {
                chosen.current = false;
                // 고치기 창을 열었거나 새 화면이 이미 초점을 가져갔으면(찾기 칸, 고친 것을 버릴지 묻는 단추) 그대로 두고, 아니면 본문으로.
                const at = document.activeElement;
                const taken = at !== null && at !== document.body && at.isConnected;
                if (!taken && !document.querySelector('[role="dialog"]')) document.getElementById("main")?.focus();
                return;
              }
              backToOrigin();
            }}
          >
            <Dialog.Title className="sr-only">전체 찾기</Dialog.Title>
            {open && <Finder manager={manager} onChoose={choose} />}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {customerTarget && (
        <CustomerEditor
          floating
          target={customerTarget}
          manager={manager}
          onClose={() => setCustomerTarget(null)}
          onOpen={(id) => setCustomerTarget({ kind: "edit", id })}
          restoreFocus={backToOrigin}
        />
      )}
      {productTarget && (
        <ProductPanel
          floating
          target={productTarget}
          manager={manager}
          onClose={() => setProductTarget(null)}
          onOpen={(id) => setProductTarget({ kind: "edit", id })}
          onDeleted={() => {
            productDeleted.current = true;
            setProductTarget(null);
          }}
          restoreFocus={() => {
            // 지웠으면 찾기를 연 줄이 사라졌을 수 있으니, 상품 목록 위였다면 찾기 칸으로 간다.
            const q = productDeleted.current ? document.getElementById("product-q") : null;
            productDeleted.current = false;
            if (q) q.focus();
            else backToOrigin();
          }}
        />
      )}
    </>
  );
}

function Finder({ manager, onChoose }: { manager: boolean; onChoose: (item: Item | NewCustomer) => void }) {
  const id = useId();
  const [q, setQ] = useState("");
  const typed = q.trim();
  const debounced = useDebounced(typed, DEBOUNCE_MS);
  const asked = debounced !== "" && debounced === typed;

  // 창을 닫으면 답을 버린다(gcTime 0). 그사이 고치거나 지운 것을 옛 답으로 잠깐 보이면, 그때 친 Enter가 없어진 것이나 엉뚱한 화면을 연다.
  const customers = useQuery({
    queryKey: ["quick-find", "customers", debounced],
    queryFn: () => api.get<CustomerPage>(`/api/customers?q=${encodeURIComponent(debounced)}`),
    enabled: debounced !== "",
    staleTime: 10_000,
    gcTime: 0,
  });
  const products = useQuery({
    queryKey: ["quick-find", "products", debounced],
    queryFn: () => api.get<{ products: Product[]; total: number }>(`/api/products/search?q=${encodeURIComponent(debounced.slice(0, 50))}`),
    enabled: debounced !== "",
    staleTime: 10_000,
    gcTime: 0,
  });

  const screens = useMemo(() => matchScreens(typed, manager), [typed, manager]);
  const finds = useMemo(() => matchTabFinds(typed, manager), [typed, manager]);
  const showData = typed !== "";
  // 지금 친 글자로 받은 답만 쓴다. 치는 중(디바운스)이거나 앞 글자의 답이면 고를 수 없게 비워 둔다(Enter로 앞 사람 창이 열리지 않게).
  const custData = asked && customers.isSuccess ? customers.data : undefined;
  const prodData = asked && products.isSuccess ? products.data : undefined;
  // 지금 글자로 물은 요청이 끝내 실패했는지(다시 시도까지 끝난 뒤).
  const custFailed = asked && customers.isError;
  const prodFailed = asked && products.isError;
  const custList = custData?.customers ?? NONE_C;
  const custTotal = custData?.total ?? 0;
  const prodList = prodData?.products ?? NONE_P;
  const prodTotal = Math.max(prodData?.total ?? 0, prodList.length);

  const groups = useMemo(() => {
    const out: { name: string; count: number | null; items: Item[]; empty?: string; loading?: boolean; failed?: boolean }[] = [];
    /** 적은 말이 통째로 든 이름. 탭에서 찾기와 겹칠 수 있는 말(‘상품권’ 등)이면 이런 결과가 늘 맨 앞이다. */
    const isNamed = (x: { name: string }) => squash(x.name).includes(squash(typed));
    const namedFirst = <T extends { name: string }>(xs: T[]) => (finds.length ? [...xs.filter(isNamed), ...xs.filter((x) => !isNamed(x))] : xs);
    if (showData) {
      const ci: Item[] = namedFirst(custList).slice(0, PER_GROUP).map((c) => ({ kind: "customer", key: `c${c.id}`, customer: c }));
      if (custTotal > PER_GROUP) ci.push({ kind: "more", key: "more-c", what: "customers", label: typed });
      out.push({
        name: "고객",
        count: custData ? custTotal : null,
        items: ci,
        // 담당자에게는 지원 중인 고객만 온다.
        empty: `${josa(`‘${typed}’`, "와/과")} 맞는 ${manager ? "" : "지원 "}고객이 없어요`,
        loading: !custData && !custFailed,
        failed: custFailed,
      });
      const pi: Item[] = namedFirst(prodList).slice(0, PER_GROUP).map((p) => ({ kind: "product", key: `p${p.id}`, product: p }));
      if (prodTotal > pi.length) pi.push({ kind: "more", key: "more-p", what: "products", label: typed });
      out.push({
        name: "상품",
        count: prodData ? prodTotal : null,
        items: pi,
        empty: "맞는 상품이 없어요",
        loading: !prodData && !prodFailed,
        failed: prodFailed,
      });
    }
    out.push({ name: "화면", count: showData ? screens.length : null, items: screens.map((s) => ({ kind: "screen", key: `s${s.to}`, screen: s })) });
    if (!showData) return out;
    // 결과가 있는 묶음을 먼저, 없는 묶음은 뒤로(순서는 고객 → 상품 → 화면).
    const found = out.filter((g) => g.items.length);
    const none = out.filter((g) => !g.items.length && g.name !== "화면");
    if (finds.length) {
      const g: (typeof out)[number] = { name: "탭에서 찾기", count: null, items: finds.map((f): Item => ({ kind: "find", key: `f${f.screen.to}`, ...f })) };
      const named = found.filter((f) => (f.name === "고객" && custList.some(isNamed)) || (f.name === "상품" && prodList.some(isNamed)));
      return named.length ? [...named, ...found.filter((f) => !named.includes(f)), g, ...none] : [g, ...found, ...none];
    }
    return [...found, ...none];
  }, [showData, custData, custList, custTotal, prodData, prodList, prodTotal, screens, finds, custFailed, prodFailed, typed, manager]);

  const items = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  /** 두 검색이 모두 잘 끝났다. */
  const settled = custData !== undefined && prodData !== undefined;
  /** 두 검색이 모두 끝났는데(성공이든 실패든) 하나라도 실패했다. */
  const failed = showData && (custData !== undefined || custFailed) && (prodData !== undefined || prodFailed) && (custFailed || prodFailed);
  const nothing = showData && settled && items.length === 0;
  /** 숫자만 쳤으면 새 고객 이름이 아니라 바코드(나 전화 끝자리)다. 스캐너가 뒤에 보내는 Enter로 고객 추가 판이 열리지 않게 등록을 권하지 않는다. */
  const digits = /^\d+$/.test(typed);
  /** 화면 이름을 쳤는데 이 사람에게는 없는 화면이면 고객으로 등록하라고 하지 않는다. */
  const hidden = nothing ? hiddenScreen(typed, manager) : undefined;
  /** ‘홍길동 창구’처럼 탭 이름이 섞인 말도 고객 이름이 아니다. */
  const mixed = nothing && !hidden ? mixedScreen(typed) : undefined;
  const canRegister = nothing && !digits && !hidden && !mixed;
  /**
   * Enter로 바로 등록하는 것은 책임자만. 담당자의 찾기에는 지원이 멈춘 고객이 나오지 않고, 있는지도 알려 주지 않는다(설계 3장).
   * 전에 오신 분을 무심코 새로 등록하지 않게, 담당자는 안내를 읽고 단추를 직접 누른다.
   */
  const registerOnEnter = canRegister && manager;
  const registerNew = () => onChoose({ kind: "new-customer", name: typed });

  /** 아직 답을 기다리는 검색이 있다(한쪽이 먼저 실패해도 다른 쪽을 기다린다). */
  const pending = showData && !settled && !failed;
  /** 찾는 중에 Enter를 누른 검색어. 답이 오면 그 검색어가 아직 칸에 있을 때만 맨 위 줄을 고른다. */
  const [enterWaiting, setEnterWaiting] = useState<string | null>(null);

  const [active, setActive] = useState(0);
  // 결과가 바뀌면 맨 위로.
  useChangeEffect(() => setActive(0), [items.length, typed]);
  const activeIndex = items.length ? Math.min(active, items.length - 1) : -1;
  const current: Item | undefined = items[activeIndex];
  const optionId = (i: number) => `${id}-o${i}`;
  // 키로 옮긴 줄이 늘 보이게.
  useEffect(() => {
    if (activeIndex >= 0) document.getElementById(`${id}-o${activeIndex}`)?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, id]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!items.length) return;
      const d = e.key === "ArrowDown" ? 1 : -1;
      setActive((activeIndex + d + items.length) % items.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // 찾는 중이면 답이 온 뒤 맨 위 줄을 고른다(앞 검색어의 결과나, 먼저 나온 화면 이름을 고르지 않게).
      if (pending) {
        setEnterWaiting(typed);
        return;
      }
      if (current) onChoose(current);
      else if (registerOnEnter) registerNew();
    }
  };

  useEffect(() => {
    if (enterWaiting === null) return;
    // 글자를 바꾸거나 지웠으면 기다리던 Enter는 버린다(지운 뒤 빈 칸의 첫 줄 '오늘'로 가지 않게).
    if (enterWaiting !== typed) {
      setEnterWaiting(null);
      return;
    }
    if (pending) return;
    setEnterWaiting(null);
    // 한쪽이라도 실패했으면 무엇이 맨 위였을지 알 수 없으니 저절로 고르지 않는다. 보이는 목록에서 다시 고르면 된다.
    if (failed) return;
    if (items[0]) onChoose(items[0]);
    else if (registerOnEnter) registerNew();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enterWaiting, pending, typed]);

  const preview = current?.kind === "customer" ? current.customer : null;
  const enterLabel = current ? ENTER_LABEL[current.kind] : registerOnEnter ? "고객 등록하기" : null;

  return (
    <>
      <div className="flex h-[60px] shrink-0 items-center gap-3 border-b border-line pr-3.5 pl-4">
        <Icon name="search" size={22} className="text-forest" />
        <label htmlFor={`${id}-q`} className="sr-only">
          고객 · 상품 · 화면 찾기
        </label>
        <input
          id={`${id}-q`}
          role="combobox"
          aria-expanded
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={50}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="고객 이름이나 전화 끝 4자리, 상품 이름·바코드, 화면 이름…"
          className="min-w-0 flex-1 bg-transparent text-[19px] text-ink outline-none placeholder:text-[16px] placeholder:text-ph"
        />
        {pending && <Spinner className="text-mut" />}
        <Kbd keys={["Esc"]} />
      </div>
      <div className="flex min-h-0 flex-1 gap-2 pt-1.5">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {nothing && (
            <div role="status" className="flex flex-col items-center gap-1.5 px-3 pt-7 pb-6 text-center">
              <b className="num text-[16px] text-forest">{isEan13(typed) ? `없는 바코드예요(${typed})` : `${josa(`‘${typed}’`, "와/과")} 맞는 것이 없어요`}</b>
              {canRegister ? (
                <>
                  <p className="keep-lines mb-2 text-[14px] text-mut">
                    {manager
                      ? "새로 오신 분이면 지금 고객으로 등록할 수 있어요."
                      : "여기에는 지원 중인 고객만 나와요.\n전에 오셨던 분이면 등록하지 말고 책임자에게 먼저 물어보세요."}
                  </p>
                  <Button variant="secondary" size="sm" icon="plus" onClick={registerNew}>
                    고객 등록하기
                  </Button>
                </>
              ) : hidden ? (
                <p className="keep-lines text-[14px] text-mut">
                  {`그 이름의 화면은 ${hidden.managerOnly ? "책임자" : "담당자"}만 볼 수 있어요.\n고객이나 상품을 찾는 중이면 이름을 더 적어 주세요.`}
                </p>
              ) : mixed ? (
                <p className="keep-lines text-[14px] text-mut">
                  {`${canSee(mixed, manager) ? "탭 이름이 섞여 있어요." : `그 탭은 ${mixed.managerOnly ? "책임자" : "담당자"}만 볼 수 있어요.`}\n이름만 적어 다시 찾아 주세요.`}
                </p>
              ) : (
                <p className="keep-lines text-[14px] text-mut">
                  {isEan13(typed)
                    ? "이 바코드로 등록한 상품이 아직 없어요.\n다시 찍거나 상품 이름으로 찾아 주세요."
                    : typed.length === 13
                      ? "바코드 숫자가 맞지 않아요.\n다시 찍거나 상품 이름으로 찾아 주세요."
                      : "바코드 숫자나 전화 끝 4자리를 다시 확인해 주세요."}
                </p>
              )}
            </div>
          )}
          <div id={`${id}-list`} role="listbox" aria-label="찾은 것" className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain", nothing && "hidden")}>
            {!nothing &&
              groups.map((g, n) => (
                <div key={g.name} role="group" aria-labelledby={`${id}-g${n}`}>
                  <p id={`${id}-g${n}`} className="px-3 pt-2.5 pb-1 text-[12.5px] font-bold text-mut">
                    {g.name}
                    {g.count !== null && <span className="num"> {g.count > 99 ? "99+" : g.count}</span>}
                  </p>
                  {g.items.map((it) => {
                    const i = items.indexOf(it);
                    return (
                      <Option key={it.key} id={optionId(i)} on={current === it} onHover={() => setActive(i)} onPick={() => onChoose(it)} icon={iconOf(it)}>
                        <ItemBody item={it} q={typed} manager={manager} />
                      </Option>
                    );
                  })}
                  {!g.items.length && (
                    <p className="px-3 pt-0.5 pb-2 text-[13.5px] text-mut">
                      {g.failed ? "찾지 못했어요. 연결을 확인해 주세요." : g.loading ? "찾는 중…" : g.empty}
                    </p>
                  )}
                </div>
              ))}
          </div>
          <div aria-hidden className="mt-1 flex touch:hidden shrink-0 gap-4 border-t border-line2 px-3 pt-2 pb-1 text-[12.5px] text-mut">
            {items.length > 1 && (
              <span>
                <Kbd keys={["↑", "↓"]} /> 옮기기
              </span>
            )}
            {enterLabel && (
              <span>
                <Kbd keys={["Enter"]} /> {enterLabel}
              </span>
            )}
            <span>
              <Kbd keys={["Esc"]} /> 닫기
            </span>
          </div>
        </div>
        {/* 찾은 고객이 있으면 상품이나 '더 보기'로 옮겨도 미리보기 자리를 남겨 둔다. 목록 폭이 바뀌면 줄 끝의 꼬리표가 튄다. */}
        {!preview && custList.length > 0 && <div aria-hidden className="hidden w-[240px] shrink-0 min-[1000px]:block" />}
        {preview && (
          <aside aria-label="고른 고객" className="hidden w-[240px] shrink-0 flex-col gap-1.5 self-start min-[1000px]:flex rounded-[12px] bg-surface2 px-4 py-3.5 text-[14px] text-ink2">
            <b className="text-[16px] text-forest">{preview.name}</b>
            <span>{[preview.gender, preview.region1, preview.address].filter(Boolean).join(" · ") || "주소 없음"}</span>
            <span className="text-mut">최근 방문 {preview.lastVisit ? formatDay(preview.lastVisit) : "기록 없음"}</span>
            {preview.note && <span className="break-words">비고: {preview.note}</span>}
          </aside>
        )}
      </div>
    </>
  );
}

function iconOf(it: Item): IconName {
  if (it.kind === "customer") return "user";
  if (it.kind === "product") return "box";
  if (it.kind === "screen") return it.screen.icon;
  if (it.kind === "find") return "search";
  return "right";
}

function Option({ id, on, onHover, onPick, icon, children }: { id: string; on: boolean; onHover: () => void; onPick: () => void; icon: IconName; children: ReactNode }) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={on}
      tabIndex={-1}
      onMouseMove={onHover}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
      className={cn("flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[10px] px-3 py-1.5", on && "bg-mint")}
    >
      <Icon name={icon} size={18} className={on ? "text-forest" : "text-mut"} />
      {children}
    </div>
  );
}

function ItemBody({ item, q, manager }: { item: Item; q: string; manager: boolean }) {
  switch (item.kind) {
    case "customer": {
      const c = item.customer;
      const sub = [c.birth ? formatDay(c.birth) : "생년월일 없음", c.phonePrimary ? formatPhone(c.phonePrimary) : "전화번호 없음"].join(" · ");
      return (
        <>
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold">
              <Mark text={c.name} q={q} />
            </span>
            <small className="num ml-2 text-[13px] text-mut">{sub}</small>
          </span>
          {manager && c.status && <StatusTag status={c.status} />}
        </>
      );
    }
    case "product": {
      const p = item.product;
      const sub = [p.barcode, p.category, `${formatPoints(p.price)}점`].filter(Boolean).join(" · ");
      return (
        <span className="min-w-0 flex-1 truncate">
          <span className="font-semibold">
            <Mark text={p.name} q={q} />
          </span>
          <small className="num ml-2 text-[13px] text-mut">
            <Mark text={sub} q={/^\d+$/.test(q) ? q : ""} />
          </small>
        </span>
      );
    }
    case "screen":
      return (
        <span className="min-w-0 flex-1 truncate font-semibold">
          <Mark text={item.screen.label} q={q} />
        </span>
      );
    case "find":
      return (
        <span className="min-w-0 flex-1 truncate">
          <span className="font-semibold">{tabName(item.screen)}</span>에서 ‘{item.q}’ 찾기
        </span>
      );
    case "more":
      return <span className="min-w-0 flex-1 truncate text-pine">{item.what === "customers" ? "고객" : "상품"} 탭에서 더 보기</span>;
  }
}
