import type { QueryKey } from "@tanstack/react-query";
import type { SortingState } from "@tanstack/react-table";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from "react";
import { PAGE_SIZES, type SearchParams } from "../../api/stats";
import { Button, IconButton } from "../../components/Button";
import { Checkbox } from "../../components/Check";
import { inputClass, selectClass, smallSelectClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { searchDelay } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { useFindText } from "../../lib/useFind";
import { useSearchAgain } from "../../lib/useSearchAgain";

const EMPTY_SEARCH: SearchParams = { q: "", field: "", exact: false };

const both = (s: SearchParams) => ({ draft: s, search: s });

/**
 * 표 하나의 검색·정렬·쪽 상태. 검색어는 잠깐 멈췄을 때 반영한다.
 * 조건이 바뀌면 첫 쪽으로. 기간을 바꿀 때는 resetForPeriod로 검색도 비운다(예전 앱과 같음).
 * list는 그 표의 이름(queryKey). 같은 말로 다시 찾으면 새로 받는다. 전체 찾기에서 왔으면 그 말로 찾은 채 연다(#103).
 */
export function useListState<S extends string>(list: QueryKey, defaultSort: S, defaultDir: "asc" | "desc" = "asc") {
  const [find] = useState(useFindText());
  /** draft는 칸에 적힌 것, search는 지금 찾는 것. 한꺼번에 비울 때 둘이 어긋나지 않게 함께 둔다. */
  const [{ draft, search }, setTerms] = useState<{ draft: SearchParams; search: SearchParams }>(() => both({ ...EMPTY_SEARCH, q: find }));
  const setSearch = (next: SearchParams) => setTerms((t) => ({ ...t, search: next }));
  const [sort, setSort] = useState<{ id: S; dir: "asc" | "desc" }>({ id: defaultSort, dir: defaultDir });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);
  const fresh = useSearchAgain(list);

  useEffect(() => {
    const next = { ...draft, q: draft.q.trim() };
    if (next.q === search.q && next.field === search.field && next.exact === search.exact) return;
    // 칸·정확히 일치만 바꾼 것은 바로, 글자는 잠깐 멈췄을 때.
    const t = setTimeout(
      () => {
        fresh.forget(next.q);
        setTerms((t) => ({ ...t, search: next }));
        setPage(1);
      },
      next.q !== search.q ? searchDelay(next.q) : 0,
    );
    return () => clearTimeout(t);
  }, [draft, search, fresh]);

  /** 아직 반영 전인 검색어까지 반영한다. */
  const flush = () => {
    const next = { ...draft, q: draft.q.trim() };
    const changed = next.q !== search.q || next.field !== search.field || next.exact !== search.exact;
    if (changed) {
      fresh.forget(next.q);
      setSearch(next);
      setPage(1);
    }
    return { next, changed };
  };

  const sorting: SortingState = [{ id: sort.id, desc: sort.dir === "desc" }];
  return {
    draft,
    setDraft: (patch: Partial<SearchParams>) => setTerms((t) => ({ ...t, draft: { ...t.draft, ...patch } })),
    search,
    /** 내려받기 등에서 아직 반영 전인 검색어까지 쓰려고. */
    flush: () => flush().next,
    /** 찾기 칸의 Enter. 바로 찾고, 찾는 말이 그대로면 새로 받는다. */
    find: () => {
      if (!flush().changed) fresh.again();
    },
    resetSearch: () => {
      setTerms(both(EMPTY_SEARCH));
      setPage(1);
    },
    /** 기간을 바꿀 때. 전체 찾기에서 들고 온 말은 둔다: 처음 기간에 없으면 기간을 바꿔 그 말을 찾는 것이다. */
    resetForPeriod: () => {
      setTerms((t) => both(t.draft.q.trim() === find ? { ...EMPTY_SEARCH, q: find } : EMPTY_SEARCH));
      setPage(1);
    },
    sort,
    sorting,
    onSortingChange: (s: SortingState) => {
      const first = s[0];
      if (!first) return;
      setSort({ id: first.id as S, dir: first.desc ? "desc" : "asc" });
      setPage(1);
    },
    page,
    setPage,
    pageSize,
    setPageSize: (n: number) => {
      setPageSize(n);
      setPage(1);
    },
  };
}

type ListState = ReturnType<typeof useListState>;

/** 찾기 줄(4판). 넓으면 한 줄, 좁으면 다음 줄로 넘어간다. */
export function ToolRow({ children }: { children: ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">{children}</div>;
}

/** 찾기 줄 끝의 묶음(기간·분기 바로 고르기 + 엑셀 내려받기). 자리가 모자라면 함께 다음 줄로 가서, [엑셀 내려받기]만 혼자 떨어지지 않는다. 남는 폭은 찾기 칸이 거의 다 갖는다. */
export function ToolEnd({ children }: { children: ReactNode }) {
  return <div className="flex grow flex-wrap items-center gap-x-3 gap-y-2.5">{children}</div>;
}

/**
 * 찾기 칸. 좁은 창(FHD 반 화면)에서는 조금 줄여, 찾을 칸과 날짜 칸이 첫 줄에 함께 들게 한다.
 * ↓로 표의 첫 줄, Enter로 바로 찾기. 탭에 들어오면 커서가 여기 있다(판이 열린 채 들어온 때는 빼고).
 */
export function SearchField({
  state,
  inputRef,
  focusRowsRef,
  autoFocus,
}: {
  state: Pick<ListState, "draft" | "setDraft" | "find">;
  inputRef: RefObject<HTMLInputElement | null>;
  focusRowsRef: RefObject<((id?: string) => boolean | void) | null>;
  autoFocus: boolean;
}) {
  const first = useRef(autoFocus);
  useChangeEffect(() => {
    if (first.current) inputRef.current?.focus({ preventScroll: true });
  }, [inputRef]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) state.find();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      focusRowsRef.current?.();
    }
  };
  return (
    <div role="search" data-grow className="relative min-w-[180px] shrink grow-[999] basis-[240px] max-[1100px]:basis-[180px]">
      <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        aria-label="기록 검색하기"
        aria-keyshortcuts="/"
        autoComplete="off"
        spellCheck={false}
        maxLength={60}
        placeholder="기록 검색하기"
        value={state.draft.q}
        onChange={(e) => state.setDraft({ q: e.target.value })}
        onKeyDown={onKeyDown}
        className={inputClass(false, "pr-11 pl-[42px]")}
      />
      {state.draft.q !== "" && (
        <IconButton
          icon="x"
          size="sm"
          label="검색어 지우기"
          className="absolute top-1/2 right-2.5 -translate-y-1/2"
          onClick={() => {
            state.setDraft({ q: "" });
            inputRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** 찾을 칸 + 정확히 일치. '모든 칸'이면 어느 칸에서든, 칸을 고르면 그 칸에서만 찾는다. */
export function FieldSelect({ state, fields }: { state: Pick<ListState, "draft" | "setDraft">; fields: { id: string; label: string }[] }) {
  return (
    <>
      <select aria-label="찾을 칸" value={state.draft.field} onChange={(e) => state.setDraft({ field: e.target.value })} className={selectClass("w-[150px]")}>
        <option value="">모든 칸</option>
        {fields.map((f) => (
          <option key={f.id} value={f.id}>
            {f.label}
          </option>
        ))}
      </select>
      <Checkbox checked={state.draft.exact} onChange={(e) => state.setDraft({ exact: e.target.checked })} className="text-[14px] font-semibold whitespace-nowrap">
        정확히 일치
      </Checkbox>
    </>
  );
}

/** 판이 열려 고르는 칸이 숨어도 계속 걸려 있는 찾을 칸·정확히 일치. 까닭 모르게 0건이 되지 않게 켜져 있다고만 보인다. */
export function ActiveSearch({ state, fields }: { state: Pick<ListState, "draft">; fields: { id: string; label: string }[] }) {
  const { field, exact } = state.draft;
  const on = [fields.find((f) => f.id === field)?.label, exact && "정확히 일치"].filter(Boolean).join(" · ");
  if (!on) return null;
  return (
    <span className="shrink-0 rounded-ctl-sm bg-mint px-2.5 py-1.5 text-[13.5px] font-semibold whitespace-nowrap text-forest">
      <span className="sr-only">찾는 조건: </span>
      {on}
    </span>
  );
}

/** 엑셀 내려받기. 내려받을 것이 없으면 흐리게, 만드는 동안은 도는 표시. */
export function ExportButton({ pending, disabled, onClick }: { pending: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <Button icon="dl" pending={pending} disabled={disabled && !pending} onClick={onClick} className="ml-auto">
      엑셀 내려받기
    </Button>
  );
}

export function PageSizeSelect({ state }: { state: Pick<ListState, "pageSize" | "setPageSize"> }) {
  return (
    <select aria-label="한 쪽에 보일 줄 수" value={state.pageSize} onChange={(e) => state.setPageSize(Number(e.target.value))} className={cn(smallSelectClass, "w-[104px]")}>
      {PAGE_SIZES.map((n) => (
        <option key={n} value={n}>
          {n}개씩
        </option>
      ))}
    </select>
  );
}

/** 건수: 한 쪽에 다 보이면 "42건", 넘치면 "42건 중 1–20". */
export function countOf(r: { from: number; to: number; total: number }, unit: string): string {
  return `${formatCount(r.total)}${unit}${r.total > r.to - r.from + 1 ? ` 중 ${formatCount(r.from)}–${formatCount(r.to)}` : ""}`;
}

/** 비었거나 못 불러왔을 때 표 자리를 그대로 채우는 흰 판. busy는 새 조건으로 찾는 중(앞 결과의 글이 그대로 보인다). */
export function StateCard({ children, ref, busy }: { children: ReactNode; ref?: Ref<HTMLDivElement>; busy?: boolean }) {
  return (
    <div ref={ref} aria-busy={busy || undefined} className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto rounded-panel bg-surface p-4 shadow-card">
      {children}
    </div>
  );
}

/** 보던 쪽이 없어지면(지운 뒤 등) 마지막 쪽으로. */
export function useClampPage(data: { total: number; pageSize: number } | undefined, page: number, setPage: (n: number) => void) {
  useEffect(() => {
    if (!data) return;
    const last = Math.max(1, Math.ceil(data.total / data.pageSize));
    if (page > last) setPage(last);
  }, [data, page, setPage]);
}
