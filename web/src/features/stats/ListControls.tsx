import type { SortingState } from "@tanstack/react-table";
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { PAGE_SIZES, type SearchParams } from "../../api/stats";
import { cn } from "../../lib/cn";
import { inputClass } from "../provision/Field";

export const EMPTY_SEARCH: SearchParams = { q: "", field: "", fq: "", exact: false };

/**
 * 표 하나의 검색·정렬·쪽 상태. 검색어는 잠깐 멈췄을 때 반영한다.
 * 조건이 바뀌면 첫 쪽으로. 기간을 바꿀 때는 resetSearch로 검색도 비운다(예전 앱과 같음).
 */
export function useListState<S extends string>(defaultSort: S, defaultDir: "asc" | "desc" = "asc") {
  const [draft, setDraft] = useState<SearchParams>(EMPTY_SEARCH);
  const [search, setSearch] = useState<SearchParams>(EMPTY_SEARCH);
  const [sort, setSort] = useState<{ id: S; dir: "asc" | "desc" }>({ id: defaultSort, dir: defaultDir });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(20);

  useEffect(() => {
    const next = { ...draft, q: draft.q.trim(), fq: draft.fq.trim() };
    if (next.q === search.q && next.fq === search.fq && next.field === search.field && next.exact === search.exact) return;
    // 칸·정확히 일치만 바꾼 것은 바로, 글자는 잠깐 멈췄을 때.
    const typing = next.q !== search.q || next.fq !== search.fq;
    const t = setTimeout(
      () => {
        setSearch(next);
        setPage(1);
      },
      typing ? 250 : 0,
    );
    return () => clearTimeout(t);
  }, [draft, search]);

  const sorting: SortingState = [{ id: sort.id, desc: sort.dir === "desc" }];
  return {
    draft,
    setDraft: (patch: Partial<SearchParams>) => setDraft((d) => ({ ...d, ...patch })),
    search,
    /** 내려받기 등에서 아직 반영 전인 검색어까지 쓰려고. */
    flush: () => {
      const next = { ...draft, q: draft.q.trim(), fq: draft.fq.trim() };
      if (next.q !== search.q || next.fq !== search.fq || next.field !== search.field || next.exact !== search.exact) {
        setSearch(next);
        setPage(1);
      }
      return next;
    },
    resetSearch: () => {
      setDraft(EMPTY_SEARCH);
      setSearch(EMPTY_SEARCH);
      setPage(1);
    },
    sort,
    sorting,
    onSortingChange: (s: SortingState) => {
      const first = s[0];
      // 세 번째 누르면 정렬이 풀리는데, 서버 목록은 늘 정렬돼 있으니 기본으로.
      setSort(first ? { id: first.id as S, dir: first.desc ? "desc" : "asc" } : { id: defaultSort, dir: defaultDir });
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

export type ListState = ReturnType<typeof useListState>;

/** 통합 검색 + 상세 검색(칸 고르기, 정확히 일치). 칸 목록은 예전 앱의 '목록 선택'과 같다. */
export function SearchBar({
  state,
  fields,
  placeholder,
  trailing,
  inputRef,
}: {
  state: Pick<ListState, "draft" | "setDraft" | "pageSize" | "setPageSize">;
  fields: { id: string; label: string }[];
  placeholder: string;
  trailing?: ReactNode;
  /** 줄을 지운 뒤 초점을 돌려줄 곳으로 쓴다. */
  inputRef?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  const [detail, setDetail] = useState(state.draft.field !== "");
  const fieldRef = useRef<HTMLSelectElement>(null);
  const { draft, setDraft } = state;
  return (
    <div className="mb-4 space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <label htmlFor={`${id}-q`} className="sr-only">
            통합 검색
          </label>
          <input
            ref={inputRef}
            id={`${id}-q`}
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            value={draft.q}
            onChange={(e) => setDraft({ q: e.target.value })}
            className={inputClass(false)}
          />
        </div>
        <button
          type="button"
          aria-expanded={detail}
          aria-controls={`${id}-detail`}
          onClick={() => {
            const open = !detail;
            setDetail(open);
            if (open) requestAnimationFrame(() => fieldRef.current?.focus());
            else setDraft({ field: "", fq: "", exact: false });
          }}
          className={cn(
            "h-10 rounded-ctl border px-3 text-[15px] font-semibold transition-[background-color,color,border-color] duration-150 ease-out",
            detail ? "border-leaf bg-leaf-soft text-leaf-strong" : "border-line bg-paper text-ink-soft hover:bg-husk hover:text-ink",
          )}
        >
          상세 검색
        </button>
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          <span className="sr-only">한 쪽에 보일 줄 수</span>
          <select
            value={state.pageSize}
            onChange={(e) => state.setPageSize(Number(e.target.value))}
            className="h-10 rounded-ctl border border-line bg-paper px-2 text-[15px] text-ink hover:border-ink-faint"
          >
            {PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}개씩
              </option>
            ))}
          </select>
        </label>
        {trailing}
      </div>
      {detail && (
        <div id={`${id}-detail`} className="flex flex-wrap items-center gap-3 rounded-panel border border-line bg-paper p-3">
          <label htmlFor={`${id}-field`} className="text-sm font-semibold">
            찾을 칸
          </label>
          <select
            ref={fieldRef}
            id={`${id}-field`}
            value={draft.field}
            onChange={(e) => setDraft({ field: e.target.value })}
            className="h-10 rounded-ctl border border-line bg-paper px-2 text-[15px] text-ink hover:border-ink-faint"
          >
            <option value="">목록 선택</option>
            {fields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
          <div className="min-w-0 flex-1 basis-48">
            <label htmlFor={`${id}-fq`} className="sr-only">
              찾을 말
            </label>
            <input
              id={`${id}-fq`}
              type="search"
              autoComplete="off"
              spellCheck={false}
              disabled={!draft.field}
              placeholder={draft.field ? "찾을 말…" : "먼저 칸을 고르세요"}
              value={draft.fq}
              onChange={(e) => setDraft({ fq: e.target.value })}
              className={inputClass(false, "disabled:bg-husk disabled:text-ink-faint")}
            />
          </div>
          <label className="flex min-h-10 cursor-pointer items-center gap-2 text-[15px]">
            <input type="checkbox" checked={draft.exact} onChange={(e) => setDraft({ exact: e.target.checked })} className="size-4 accent-leaf" />
            정확히 일치
          </label>
        </div>
      )}
    </div>
  );
}

/** 표 위의 거르기 줄(기간·연도 등)과 오른쪽 버튼. */
export function FilterRow({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-wrap items-end gap-3">{children}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export const selectClass = "h-10 rounded-ctl border border-line bg-paper px-2 text-[15px] text-ink hover:border-ink-faint";

/** 보던 쪽이 없어지면(지운 뒤 등) 마지막 쪽으로. */
export function useClampPage(data: { total: number; pageSize: number } | undefined, page: number, setPage: (n: number) => void) {
  useEffect(() => {
    if (!data) return;
    const last = Math.max(1, Math.ceil(data.total / data.pageSize));
    if (page > last) setPage(last);
  }, [data, page, setPage]);
}
