import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate } from "react-router";
import { CUSTOMER_SEARCH_MAX, useCustomerSearch, useProvisionStatus, type CustomerHit } from "../../api/provision";
import { useActiveMe } from "../../app/Gate";
import { Button, Spinner } from "../../components/Button";
import { inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { Mark } from "../../components/Mark";
import { Note } from "../../components/Note";
import { chosungRegex, plainName } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { formatDay, formatPhone } from "../../lib/format";
import { josa } from "../../lib/josa";
import { GUARD_MS } from "../../lib/pressGuard";
import { useChangeEffect } from "../../lib/useChangeEffect";

export interface CustomerSearchHandle {
  focus: () => void;
  /** 칸 아래에 적어 둔 안내를 지운다(대기 고객을 골라 할 일이 끝났을 때). recorded면 기록이 끝난 것이라 afterRecord 안내는 남긴다. */
  clearNote: (recorded?: boolean) => void;
}

/** 고른 고객을 받지 못한 까닭. note: 규칙이라 못 넣음(노란 안내), error: 지금은 할 수 없음(칸 아래 빨간 글). */
export interface Refusal {
  kind: "note" | "error";
  text: string;
  /** 대기 고객을 보라는 안내. 적은 이름은 지우고, 대기 고객을 가리지 않게 칸 아래에 적는다. 아니면 이름을 골라 둔 채 칸 위에 띄운다. */
  clear?: boolean;
  /** 기록이 끝난 뒤에 할 일을 적은 안내. 기록이 끝나는 순간 지워지면 읽지 못한다. */
  afterRecord?: boolean;
}

const DEBOUNCE_MS = 150;
/** 두 글자부터는 홀로 쓴 자음을 초성으로 찾는다('박ㄱ', 'ㅂㄱㄹ', #104). 한글을 조합하는 중에 홀로 남은 그 밖의 자음·모음('ㅂ')은 빼고 찾는다. 치는 동안 '없어요'가 깜빡이지 않게. */
function searchTerm(q: string) {
  const t = q.trim().replace(/[ㅏ-ㅣ]+$/, "").trim();
  return chosungRegex(t) ? t : t.replace(/[ㄱ-ㅎㅏ-ㅣ]+$/, "").trim();
}
const startsWith = (name: string, term: string) => plainName(name).startsWith(plainName(term)) || !!chosungRegex(term, "^")?.test(plainName(name));

/**
 * 여기서는 지원 중인 고객만 찾는다. 전에 오셨다가 지원이 멈춘 분을 새로 등록하지 않게 알린다.
 * 담당자에게는 그런 고객이 있는지 서버도 알려 주지 않으니(설계 3장) 있다고도 없다고도 하지 않는다.
 */
const NOT_ACTIVE = {
  staff: "전에 오셨던 분이면 새로 추가하지 말고 책임자에게 먼저 물어보세요.",
  manager: "전에 오셨던 분이면 고객 탭에서 ‘전체’로 먼저 찾아보세요.",
} as const;

/**
 * 고객 찾기 칸(PRV-02): 이름 앞부분을 치면 칸 바로 아래에 목록이 펼쳐진다. 지원 중인 고객만 나온다.
 * ↑↓로 고르고 Enter로 넣는다. 이름이 같은 분을 잘못 넣지 않게, 한 명이어도 목록에서 한 번 확인한다.
 * 초성으로 찾아 여러 명이면 이름이 다른 분이 섞여 있으니 미리 골라 두지 않는다. Enter는 첫 줄을 고르기만 하고, 한 번 더 눌러야 넣는다.
 */
export const CustomerSearch = forwardRef<
  CustomerSearchHandle,
  {
    /**
     * 고른 고객을 받는다. 받을 수 없으면 까닭을 돌려준다.
     * 기다리는 동안 찾기 칸이 바뀌었는지 isCurrent()로 확인하고, 바뀌었으면 아무것도 하지 않는다.
     */
    onPick: (c: CustomerHit, isCurrent: () => boolean) => void | Refusal | Promise<void | Refusal>;
    /** 이 칸에 찍힌 바코드를 받는다(창구). 받으면 칸을 비우고, 받을 수 없으면 까닭을 돌려준다. 없으면 숫자도 이름으로 본다. */
    onScan?: (code: string) => void | Refusal;
    /** 빈 칸에서 ↓를 눌렀을 때(창구: 대기 고객으로 간다). */
    onDown?: () => void;
    label: string;
    /** 이름표를 칸 위에 보일지. 아니면 화면 읽기 프로그램에만. */
    showLabel?: boolean;
    /** 고르면 하는 일(목록 아래 Enter 안내). */
    buttonLabel: string;
    /** 목록을 칸보다 넓게 펼치고 고른 분의 주소·최근 방문·비고를 함께 보인다(창구). 아니면 칸 너비에 맞춘다. */
    wide?: boolean;
    /** 고른 뒤에도 칸에 이름을 남긴다(교환). 처음 값이기도 하다. */
    keepName?: string;
    autoFocus?: boolean;
    className?: string;
  }
>(function CustomerSearch({ onPick, onScan, onDown, label, showLabel = false, buttonLabel, wide = false, keepName, autoFocus = false, className }, ref) {
  const id = useId();
  const navigate = useNavigate();
  const { role } = useActiveMe().user;
  const inputRef = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus(), clearNote: (recorded) => setRefusal((r) => (recorded && r?.afterRecord ? r : null)) }), []);
  const [q, setQ] = useState(keepName ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<(Refusal & { floating: boolean }) | null>(null);
  // 고르기 요청 번호. 찾기 칸을 고치거나 Esc를 누르면 올려서, 늦게 온 옛 답이 고객을 넣지 못하게 한다.
  const pickSeq = useRef(0);

  useChangeEffect(() => {
    if (autoFocus) inputRef.current?.focus();
    // 화면을 처음 열 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** 이름을 적다 만 뒤에 찍혔을 수도 있으니 끝의 13자리를 본다. 숫자뿐이면 이름이 아니라 잘못 읽힌 바코드다. 맞는 바코드인지는 받는 쪽이 본다. */
  const barcode = onScan ? /\d{13}$|^\d{8,}$/.exec(q.trim())?.[0] : undefined;
  const term = open && !barcode ? searchTerm(q) : "";
  const [asked, setAsked] = useState("");
  useEffect(() => {
    if (!term) {
      setAsked("");
      return;
    }
    const t = setTimeout(() => setAsked(term), DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [term]);
  const search = useCustomerSearch(asked);
  // 지금 친 이름의 결과인지. 아니면 앞 결과에서 아직 맞는 분만 흐리게 보이고 고를 수 없다.
  const fresh = term !== "" && asked === term && search.isSuccess && !search.isPlaceholderData;
  const failed = term !== "" && asked === term && search.isError && !search.isFetching;
  const shown = fresh ? search.data : term && !failed ? (search.data ?? []).filter((c) => startsWith(c.name, term)) : [];
  const none = fresh && shown.length === 0;
  const showList = !refusal && (shown.length > 0 || none);
  const byInitials = chosungRegex(asked) !== null;
  useChangeEffect(() => setActive(byInitials ? -1 : 0), [asked]);
  const at = Math.min(shown.length > 1 ? active : Math.max(active, 0), shown.length - 1);
  const current = fresh ? shown[at] : undefined;
  /** Enter로 첫 줄을 고른 때. 이어진 누르기가 보기도 전에 넣지 않게. */
  const choseAt = useRef(-GUARD_MS);

  useChangeEffect(() => {
    if (current) document.getElementById(`${id}-o${current.id}`)?.scrollIntoView?.({ block: "nearest" });
  }, [current, id]);

  const close = () => {
    pickSeq.current++;
    setOpen(false);
    setRefusal(null);
  };

  async function pick(c: CustomerHit) {
    if (busy) return;
    const seq = ++pickSeq.current;
    const isCurrent = () => seq === pickSeq.current;
    setBusy(true);
    let refused: void | Refusal;
    try {
      refused = await onPick(c, isCurrent);
    } finally {
      setBusy(false);
    }
    if (!isCurrent()) return;
    if (refused) {
      // 기다리는 사이 다른 칸으로 옮겨 갔으면 그 위를 덮지 않고 칸 아래에 적는다.
      setRefusal({ ...refused, floating: !refused.clear && document.activeElement === inputRef.current });
      if (refused.clear) setQ("");
      else inputRef.current?.select();
      return;
    }
    setQ(keepName === undefined ? "" : c.name);
    setOpen(false);
  }

  function takeScan(code: string) {
    pickSeq.current++;
    const refused = onScan?.(code);
    // 받지 못했어도 비운다. 찍힌 숫자는 이름이 아니고, 비어 있어야 ↓로 대기 고객에 갈 수 있다.
    setQ("");
    setOpen(false);
    if (refused) setRefusal({ ...refused, floating: false });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // 한글을 조합하는 중의 Enter·화살표는 글자를 끝내는 것뿐이다.
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      // 누르고 있어도 한 번만(안내를 읽기 전에 넘어가지 않게).
      if (e.repeat) return;
      if (refusal) {
        // 안내를 읽었으면 다시 목록으로.
        setRefusal(null);
        setOpen(true);
      } else if (barcode) takeScan(barcode);
      else if (current) {
        if (performance.now() - choseAt.current >= GUARD_MS) void pick(current);
      } else if (fresh && shown.length > 0) {
        setOpen(true);
        setActive(0);
        choseAt.current = performance.now();
      }
      else if (failed) void search.refetch();
      else {
        // 잠깐 멈추기를 기다리지 않고 바로 찾는다. 결과가 오면 보고 한 번 더 눌러 넣는다.
        setOpen(true);
        if (term) setAsked(term);
      }
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (e.key === "ArrowDown" && onDown && !q.trim()) {
        e.preventDefault();
        onDown();
        return;
      }
      if (!open) setOpen(true);
      if (!shown.length) return;
      e.preventDefault();
      const d = e.key === "ArrowDown" ? 1 : -1;
      if (fresh) setActive(at < 0 && d < 0 ? shown.length - 1 : (at + d + shown.length) % shown.length);
    } else if (e.key === "Escape" && (showList || refusal || busy)) {
      e.preventDefault();
      close();
    }
  }

  const searching = term !== "" && !fresh && !failed;
  const inline = refusal && !(refusal.kind === "note" && refusal.floating) ? refusal : null;
  const floating = "absolute top-[calc(100%+8px)] left-0 z-30 rounded-ctl-lg bg-surface shadow-float";
  return (
    <div className={className}>
      <label htmlFor={id} className={showLabel ? "mb-1.5 block text-[13.5px] font-bold" : "sr-only"}>
        {label}
      </label>
      <div
        className="relative"
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget)) return;
          setOpen(false);
          setRefusal((r) => (r?.floating && r.kind === "note" ? null : r));
        }}
      >
        <Icon name="search" className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
        <input
          ref={inputRef}
          id={id}
          name="customer-name"
          role="combobox"
          aria-expanded={showList}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={showList && current ? `${id}-o${current.id}` : undefined}
          aria-describedby={`${id}-msg`}
          aria-busy={busy || undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={30}
          placeholder="고객 검색하기"
          className={inputClass(false, "pr-10 pl-[41px]")}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
            setRefusal(null);
            pickSeq.current++;
          }}
          onFocus={(e) => {
            // 남아 있던 이름은 다시 치면 바로 바뀌게.
            if (keepName !== undefined) e.target.select();
          }}
          // 화면 키보드를 내리면 초점이 빠져 목록이 닫힌다. 칸을 다시 누르면 치던 이름으로 다시 찾는다.
          onClick={() => {
            if (q !== "" && q !== keepName && !refusal) setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
        {(busy || searching) && <Spinner className="absolute top-1/2 right-3.5 -translate-y-1/2 text-mut" />}

        <div hidden={!showList} className={cn(floating, "p-1.5", wide ? "w-[min(740px,100cqw)]" : "w-full", showList && "flex")}>
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="keep-lines px-3 pt-2 pb-1.5 text-[12.5px] text-mut">
              {none
                ? `${josa(`‘${term}’`, "(으)로")} 시작하는 지원 고객이 없어요. 이름을 다시 확인해 주세요.`
                : shown.length >= CUSTOMER_SEARCH_MAX
                  ? // 딱 이만큼인지 더 있는지는 알 수 없다.
                    `${josa(`‘${term}’`, "(으)로")} 시작하는 지원 고객을 ${CUSTOMER_SEARCH_MAX}명까지 보여요 · 생년월일과 전화로 맞는 분을 고르세요`
                  : `${josa(`‘${term}’`, "(으)로")} 시작하는 지원 고객 ${shown.length}명 · 생년월일과 전화로 맞는 분을 고르세요`}
            </p>
            {none && <p className="px-3 pb-1.5 text-[12.5px] text-mut">{NOT_ACTIVE[role]}</p>}
            <ul
              id={`${id}-list`}
              role="listbox"
              aria-label="찾은 고객"
              aria-busy={!fresh || undefined}
              className={cn("max-h-[400px] touch:max-h-[min(400px,calc(var(--room,100dvh)-170px))] overflow-y-auto overscroll-contain", !fresh && "opacity-60")}
            >
              {shown.map((c, i) => {
                const on = c === current;
                return (
                  <li
                    key={c.id}
                    id={`${id}-o${c.id}`}
                    role="option"
                    aria-selected={on}
                    aria-disabled={!fresh || undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => fresh && setActive(i)}
                    onClick={() => fresh && void pick(c)}
                    className={cn("flex min-h-[43px] touch:min-h-12 items-center justify-between gap-3 rounded-[10px] px-3 py-2", fresh && "cursor-pointer", on && "bg-mint")}
                  >
                    <span className="min-w-0">
                      <span className="mr-2">
                        <Mark text={c.name} q={term} />
                      </span>
                      <small className="num text-[13px] text-mut">
                        {[c.gender, c.birth ? formatDay(c.birth) : "생년월일 없음", c.phone ? formatPhone(c.phone) : "전화번호 없음"].filter(Boolean).join(" · ")}
                      </small>
                    </span>
                    {on && <Kbd keys={["Enter"]} className="shrink-0" />}
                  </li>
                );
              })}
            </ul>
            {fresh && shown.length >= CUSTOMER_SEARCH_MAX && <p className="px-3 pt-1.5 text-[13px] text-mut">찾는 분이 없으면 이름을 더 적어 좁혀 주세요.</p>}
            <div className={cn("mt-1 flex flex-wrap items-center gap-x-[18px] gap-y-1 border-t border-line2 px-3 pt-2 pb-1 text-[12px] text-mut", !none && "touch:hidden")}>
              {none ? (
                <>
                  <KeyHint keys={["Esc"]}>닫기</KeyHint>
                  <Button size="sm" icon="plus" className="ml-auto" onClick={() => void navigate("/customers/new", { state: { name: byInitials ? "" : term } })}>
                    새 고객 추가
                  </Button>
                </>
              ) : (
                <>
                  <KeyHint keys={["↑", "↓"]}>옮기기</KeyHint>
                  <KeyHint keys={["Enter"]}>{buttonLabel}</KeyHint>
                  <KeyHint keys={["Esc"]}>닫기</KeyHint>
                </>
              )}
            </div>
          </div>
          {wide && showList && current && <Preview customer={current} />}
        </div>
        {refusal && !inline && (
          <div className={cn(floating, "p-2.5", wide ? "w-[min(520px,100cqw)]" : "w-full")}>
            <Note tone="yellow" role="alert">
              {refusal.text}
            </Note>
          </div>
        )}
      </div>
      <div id={`${id}-msg`} aria-live="polite" className="[&>*]:mt-1.5">
        {inline?.kind === "note" ? (
          <Note tone="yellow">{inline.text}</Note>
        ) : inline || failed ? (
          <p className="keep-lines text-[13px] font-semibold text-red">{inline?.text ?? "고객을 찾지 못했어요. 잠시 뒤 다시 찾아 주세요."}</p>
        ) : null}
      </div>
    </div>
  );
});

export function KeyHint({ keys, children }: { keys: readonly string[]; children: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap touch:hidden">
      <Kbd keys={keys} className="-ml-[3px]" />
      {children}
    </span>
  );
}

/** 고른 줄의 주소·최근 방문·고객 비고. 이름이 같은 분을 잘못 넣지 않게. */
function Preview({ customer }: { customer: CustomerHit }) {
  const { data } = useProvisionStatus(customer.id);
  const address = data?.customer.address ?? "";
  // 주소에 행정구역까지 적어 둔 고객도 있다.
  const place = address.includes(customer.region1) ? address : [customer.region1, address].filter(Boolean).join(" ");
  return (
    <div className="ml-1.5 flex w-[250px] shrink-0 flex-col gap-1.5 border-l border-line px-3.5 py-2.5 text-[13.5px] @max-[640px]:hidden">
      <b className="text-[16px] text-forest">{customer.name}</b>
      <span>{[customer.gender, place].filter(Boolean).join(" · ") || "주소 없음"}</span>
      {data && <span className="num text-mut">{data.lastVisit ? `최근 방문 ${formatDay(data.lastVisit)}` : "방문한 적 없음"}</span>}
      {data?.customer.note && <span className="line-clamp-4 whitespace-pre-line">비고: {data.customer.note}</span>}
    </div>
  );
}
