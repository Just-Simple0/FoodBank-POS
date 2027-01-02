import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AUDIT_GROUPS, useAuditLogs, type AuditGroup, type AuditLog, type AuditQuery, type AuditWho } from "../../api/admin";
import { Button, IconButton } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { inputClass, selectClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { Tag } from "../../components/Tag";
import { searchDelay } from "../../lib/chosung";
import { useFindText } from "../../lib/useFind";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { StateCard } from "../products/StateCard";
import { countOf, useClampPage } from "../stats/ListControls";
import { AUDIT_GROUP_LABEL, auditContent, auditGroupLabel, auditTarget, shortWhen } from "./labels";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 열 폭을 정해 둔다. 글 길이로 나누면 찾을 때마다 열이 옆으로 움직이고, 글자를 크게 하면 옆으로 넘친다. */
export const AUDIT_TABLE = "table-fixed";
/** 직원마다 붙는, 안에서만 쓰는 이름은 보이지 않는다. */
const isInner = (login: string | null) => !!login?.startsWith("main-pc:");

/** 감사 기록 표의 칸. 지울 기록 자세히 보기도 같은 칸을 쓴다. */
export const auditColumns: ColumnDef<AuditLog>[] = [
  { id: "at", header: "시각", enableSorting: false, meta: { className: "w-[172px]" }, cell: ({ row }) => <span className="num whitespace-nowrap">{shortWhen(row.original.at)}</span> },
  {
    id: "actor",
    header: "행위자",
    enableSorting: false,
    meta: { className: "w-[176px] max-[1199px]:w-[128px]" },
    cell: ({ row: { original: l } }) => {
      const name = l.actorName ?? l.actor;
      return name ? (
        <span className="block truncate" title={(isInner(l.actor) ? name : l.actor) ?? undefined} translate={l.actorName ? undefined : "no"}>
          {name}
        </span>
      ) : (
        // PIN을 틀린 것은 누가 넣었는지 모른다. 그 밖에 행위자가 없는 것은 메인 PC의 관리자 명령이 한 일이다.
        <span className="whitespace-nowrap text-mut">{l.type === "pin_failed" || l.type === "pin_locked" ? "모름" : "메인 PC"}</span>
      );
    },
  },
  // 아주 좁으면(반 화면에서 글자 크게) 내용에 자리를 내준다.
  { id: "group", header: "종류", enableSorting: false, meta: { className: "w-[124px] max-[899px]:hidden" }, cell: ({ row }) => <Tag>{auditGroupLabel(row.original.group)}</Tag> },
  {
    id: "target",
    header: "대상",
    enableSorting: false,
    meta: { className: "w-[272px] max-[1199px]:w-[172px]" },
    cell: ({ row }) => {
      const t = auditTarget(row.original);
      return t ? (
        <span className="block truncate" title={t}>
          {t}
        </span>
      ) : (
        <span className="text-mut">-</span>
      );
    },
  },
  {
    id: "content",
    header: "내용",
    enableSorting: false,
    // 폭을 적지 않아 남는 자리를 모두 갖고, 길면 다음 줄로 넘긴다(펼칠 판이 없다).
    cell: ({ row }) => <span className="num line-clamp-3 break-words">{auditContent(row.original)}</span>,
  },
];

const EMPTY: AuditQuery = { group: "all", who: "all", q: "" };
const WHO: { value: AuditWho; label: string }[] = [
  { value: "all", label: "행위자 · 대상 모두" },
  { value: "actor", label: "행위자" },
  { value: "target", label: "대상" },
];

/** 감사 기록(AD-17): 누가 언제 무엇을 했는지. 적는 대로 찾고 20개씩 넘긴다. */
export function AuditTab() {
  // 전체 찾기에서 왔으면 그 말로 찾은 채 연다(#103).
  const [draft, setDraft] = useState(useFindText());
  const [query, setQuery] = useState<AuditQuery>({ ...EMPTY, q: draft });
  const [page, setPage] = useState(1);
  const logs = useAuditLogs(query, page);
  useClampPage(logs.isPlaceholderData ? undefined : logs.data, page, setPage);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusRows = useRef<((id?: string) => boolean | void) | null>(null);
  useSlashFocus(inputRef);
  // 들어오면 커서는 찾기 칸에(↓로 표의 첫 줄). 기록 탭과 같다.
  useChangeEffect(() => inputRef.current?.focus({ preventScroll: true }), []);

  const change = (patch: Partial<AuditQuery>) => {
    setQuery((q) => ({ ...q, ...patch }));
    setPage(1);
  };
  // 글자는 잠깐 멈췄을 때 찾는다.
  useEffect(() => {
    const q = draft.trim();
    if (q === query.q) return;
    const t = setTimeout(() => change({ q }), searchDelay(q));
    return () => clearTimeout(t);
  }, [draft, query.q]);

  const data = logs.data;
  const filtered = query.q !== "" || query.group !== "all";
  return (
    <>
      <Note className="shrink-0">누가 언제 무엇을 했는지 남겨 둔 기록이에요. 3년이 지나면 데이터 관리에서 정리할 수 있어요.</Note>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
        <div role="search" className="relative min-w-[200px] flex-1 basis-[240px]">
          <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
          <input
            ref={inputRef}
            type="text"
            role="searchbox"
            aria-label="감사 기록 검색하기"
            aria-keyshortcuts="/"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            placeholder="감사 기록 검색하기"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e: KeyboardEvent) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") change({ q: draft.trim() });
              else if (e.key === "ArrowDown") focusRows.current?.();
              else return;
              e.preventDefault();
            }}
            className={inputClass(false, "pr-11 pl-[42px]")}
          />
          {draft !== "" && (
            <IconButton
              icon="x"
              size="sm"
              label="검색어 지우기"
              className="absolute top-1/2 right-2.5 -translate-y-1/2"
              onClick={() => {
                setDraft("");
                inputRef.current?.focus();
              }}
            />
          )}
        </div>
        <select aria-label="종류" className={selectClass("w-[140px]")} value={query.group} onChange={(e) => change({ group: e.target.value as AuditGroup })}>
          {AUDIT_GROUPS.map((g) => (
            <option key={g} value={g}>
              {g === "all" ? "모든 종류" : AUDIT_GROUP_LABEL[g]}
            </option>
          ))}
        </select>
        <select aria-label="검색 대상" className={selectClass("w-[190px]")} value={query.who} onChange={(e) => change({ who: e.target.value as AuditWho })}>
          {WHO.map((w) => (
            <option key={w.value} value={w.value}>
              {w.label}
            </option>
          ))}
        </select>
      </div>
      {logs.isError && !data ? (
        <StateCard>
          <ErrorBox title="감사 기록을 불러오지 못했어요" onRetry={() => void logs.refetch()} retrying={logs.isFetching} />
        </StateCard>
      ) : data && data.total === 0 ? (
        <StateCard>
          {filtered ? (
            <EmptyState
              title="조건에 맞는 기록이 없어요"
              action={
                <Button
                  onClick={() => {
                    setDraft("");
                    setQuery(EMPTY);
                    setPage(1);
                    inputRef.current?.focus();
                  }}
                >
                  필터 해제
                </Button>
              }
            >
              {"찾는 말을 줄이거나 \n종류를 ‘모든 종류’로 바꿔 보세요."}
            </EmptyState>
          ) : (
            <EmptyState title="아직 감사 기록이 없어요" />
          )}
        </StateCard>
      ) : (
        <DataTable
          fill
          rowNav
          label="감사 기록"
          tableClass={AUDIT_TABLE}
          columns={auditColumns}
          data={data?.logs}
          getRowId={(l) => String(l.id)}
          loading={logs.isPending}
          refreshing={logs.isFetching && !logs.isPending}
          pageSize={data?.pageSize ?? 20}
          server={{ total: data?.total ?? 0, pageIndex: page - 1, onPageChange: (i) => setPage(i + 1), sorting: [], onSortingChange: () => {} }}
          focusRowsRef={focusRows}
          countText={(r) => countOf(r, "건")}
          footHint={
            <span className="flex items-center gap-1">
              <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["/"]} /> 찾기
            </span>
          }
        />
      )}
    </>
  );
}
