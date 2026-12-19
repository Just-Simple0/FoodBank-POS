import { useState, type FormEvent } from "react";
import { AUDIT_GROUPS, useAuditLogs, type AuditGroup, type AuditLog, type AuditQuery, type AuditWho } from "../../api/admin";
import { Button } from "../../components/Button";
import { formatDateTime } from "../../lib/format";
import { inputClass } from "../provision/Field";
import { AUDIT_GROUP_LABEL, auditDetail, auditTypeLabel } from "./labels";
import { selectClass } from "./ui";

const person = (login: string | null, name: string | null) => (name ?? login ?? "메인 PC");
/** 풍선 도움말에 보일 로그인. 메인 PC 전용 직원의 안쪽 이름(main-pc:번호)은 보이지 않는다. */
const loginTitle = (login: string | null | undefined) => (!login ? undefined : login.startsWith("main-pc:") ? "메인 PC 전용 직원" : login);

function Row({ l }: { l: AuditLog }) {
  // 메인 PC(공용 계정의 기기)에서 고른 직원으로 한 일이면 그렇다고 덧붙인다.
  const detail = [auditDetail(l), l.data?.shared_device_id !== undefined && l.type !== "pin_login" ? "메인 PC에서" : ""].filter(Boolean).join(" · ");
  return (
    <tr className="border-b border-line last:border-0 hover:bg-rice">
      <td className="num h-11 px-4 py-1.5 whitespace-nowrap">{formatDateTime(l.at)}</td>
      <td className="px-4 py-1.5">
        <span className="block max-w-48 truncate" title={loginTitle(l.actor)}>
          {person(l.actor, l.actorName)}
        </span>
      </td>
      <td className="px-4 py-1.5 whitespace-nowrap">{auditTypeLabel(l.type)}</td>
      <td className="px-4 py-1.5">
        <span className="block max-w-48 truncate" title={loginTitle(l.target?.login)}>
          {l.target ? person(l.target.login, l.target.name) : "-"}
        </span>
      </td>
      <td className="px-4 py-1.5 text-ink-soft">
        <span className="line-clamp-2 break-words">{detail || "-"}</span>
      </td>
    </tr>
  );
}

/** 감사 로그(예전 앱의 사용자 관리 탭 아래). 최근 것부터 50개씩 더 본다. */
export function AuditLogSection() {
  const [draft, setDraft] = useState<AuditQuery>({ group: "all", who: "all", q: "" });
  const [query, setQuery] = useState<AuditQuery>(draft);
  const logs = useAuditLogs(query);
  const rows = logs.data?.pages.flatMap((p) => p.logs) ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQuery({ ...draft, q: draft.q.trim() });
  };

  return (
    <section className="mt-10">
      <h2 className="text-[17px] font-bold">감사 로그</h2>
      <p className="mt-1 text-sm text-ink-soft">누가 언제 무엇을 했는지 남겨 둔 기록이에요. 3년이 지나면 데이터 관리에서 정리할 수 있어요.</p>
      <form onSubmit={submit} className="mt-3 mb-3 flex flex-wrap items-center gap-3" role="search" aria-label="감사 로그 찾기">
        <label htmlFor="audit-group" className="sr-only">
          종류
        </label>
        <select id="audit-group" className={selectClass()} value={draft.group} onChange={(e) => setDraft((d) => ({ ...d, group: e.target.value as AuditGroup }))}>
          {AUDIT_GROUPS.map((g) => (
            <option key={g} value={g}>
              {g === "all" ? "모든 종류" : AUDIT_GROUP_LABEL[g]}
            </option>
          ))}
        </select>
        <label htmlFor="audit-who" className="sr-only">
          검색 대상
        </label>
        <select id="audit-who" className={selectClass()} value={draft.who} onChange={(e) => setDraft((d) => ({ ...d, who: e.target.value as AuditWho }))}>
          <option value="all">행위자·대상 모두</option>
          <option value="actor">행위자</option>
          <option value="target">대상</option>
        </select>
        <div className="min-w-0 flex-1 basis-56">
          <label htmlFor="audit-q" className="sr-only">
            이름이나 로그인
          </label>
          <input
            id="audit-q"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="이름이나 로그인…"
            value={draft.q}
            onChange={(e) => setDraft((d) => ({ ...d, q: e.target.value }))}
            className={inputClass(false)}
          />
        </div>
        <Button type="submit">조회</Button>
      </form>

      <div className="overflow-hidden rounded-panel border border-line bg-paper">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[15px]" aria-label="감사 로그" aria-busy={logs.isFetching || undefined}>
            <thead>
              <tr className="border-b border-line bg-husk/60 text-left text-ink-soft">
                {["시각", "행위자", "종류", "대상", "내용"].map((h) => (
                  <th key={h} scope="col" className="h-11 px-4 font-semibold whitespace-nowrap">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {logs.isPending ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-ink-soft">
                    불러오는 중…
                  </td>
                </tr>
              ) : logs.isError && rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-danger">
                    감사 로그를 불러오지 못했어요. 잠시 뒤 다시 조회하세요.
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-12 text-center text-ink-soft">
                    조건에 맞는 기록이 없어요.
                  </td>
                </tr>
              ) : (
                rows.map((l) => <Row key={l.id} l={l} />)
              )}
            </tbody>
          </table>
        </div>
        {logs.isFetchNextPageError && (
          <p role="alert" className="border-t border-line px-4 py-2.5 text-center text-sm font-medium text-danger">
            더 불러오지 못했어요. 잠시 뒤 다시 눌러 보세요.
          </p>
        )}
        {logs.hasNextPage && (
          <div className="border-t border-line px-4 py-2.5 text-center">
            {/* 조건을 바꿔 새 목록을 받는 동안에는 예전 목록 뒤를 이어 받지 않는다. */}
            <Button
              size="sm"
              variant="ghost"
              pending={logs.isFetchingNextPage}
              disabled={logs.isPlaceholderData}
              onClick={() => void logs.fetchNextPage()}
            >
              50개 더 보기
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
