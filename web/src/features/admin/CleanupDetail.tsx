import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useCleanupRows, useUsers, type CleanupKind, type CleanupRowOf, type OldData } from "../../api/admin";
import { Button } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { Modal } from "../../components/Modal";
import { Segmented } from "../../components/Segmented";
import { Tag } from "../../components/Tag";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { formatPoints } from "../../lib/points";
import { countOf, useClampPage } from "../stats/ListControls";
import { requester } from "./ApprovalPanel";
import { AUDIT_TABLE, auditColumns } from "./AuditTab";
import { APPROVAL_STATUS_LABEL, approvalTone, approvalTypeLabel, approvalWho, itemsBrief, notificationLabel, notificationText, RECORD_LABEL, shortWhen, sumCounts } from "./labels";
import { Hint } from "./ui";

const KINDS: { kind: CleanupKind; label: string }[] = [
  { kind: "customers", label: "지울 고객" },
  ...(["provisions", "visits", "approvals", "auditLogs", "loginEvents", "notifications"] as const).map((kind) => ({ kind, label: RECORD_LABEL[kind] })),
];

type Columns = { [K in CleanupKind]: ColumnDef<CleanupRowOf[K]>[] };

const col = <T,>(id: string, header: string, cell: (row: T) => ReactNode, className?: string): ColumnDef<T> => ({
  id,
  header,
  enableSorting: false,
  meta: { className },
  cell: ({ row }) => cell(row.original),
});
const num = (v: ReactNode) => <span className="num whitespace-nowrap">{v}</span>;
/** 한 줄로 두고, 아주 길면(예전 앱에서 옮겨 온 이름·이메일) 줄여 옆 칸을 밀지 않게 한다. */
const line = (v: string) => (
  <span className="block max-w-40 truncate" title={v}>
    {v}
  </span>
);
/** 남는 너비를 모두 쓰는 칸(FILL)의 글. 넘치면 줄인다. */
const clip = (v: string) => (
  <span className="num block truncate" title={v}>
    {v}
  </span>
);
const FILL = "w-full max-w-0";

const columnsWith = (userName: (id: number) => string | null): Columns => ({
  customers: [
    col("name", "이름", (c) => <b>{line(c.name)}</b>),
    col("birth", "생년월일", (c) => num(formatDay(c.birth))),
    col("status", "상태", (c) => line(c.status)),
    col("region", "행정구역", (c) => line(c.region1 || "-")),
    col("last", "마지막 방문 · 제공", (c) => num(c.lastVisit ? formatDay(c.lastVisit) : `등록 ${formatDay(todayKst(new Date(c.createdAt)))}`)),
  ],
  provisions: [
    col("at", "제공일시", (p) => num(shortWhen(p.providedAt))),
    col("name", "고객", (p) => <b>{line(p.customerName)}</b>),
    col("items", "받은 것", (p) => clip(itemsBrief(p.items)), FILL),
    col("total", "합계", (p) => num(`${formatPoints(p.total)}점`)),
    col("by", "처리자", (p) => line(p.handledBy ?? "-")),
  ],
  visits: [
    col("day", "방문일", (v) => num(formatDay(v.day))),
    col("name", "이름", (v) => <b>{line(v.name ?? "-")}</b>),
    col("birth", "생년월일", (v) => num(formatDay(v.birth))),
    col("ref", "고객 번호", (v) => num(v.customerRef ?? "-")),
  ],
  approvals: [
    col("at", "요청 시각", (a) => num(shortWhen(a.requestedAt))),
    // 좁은 창에서는 덜 중요한 칸부터 감춘다.
    col("by", "요청자", (a) => line(requester(a)), "max-[1099px]:hidden"),
    col("type", "유형", (a) => <Tag tone={approvalTone(a.type)}>{approvalTypeLabel(a.type)}</Tag>),
    col(
      "target",
      "대상",
      (a) => {
        const w = approvalWho(a);
        return clip([w.name, w.meta].filter(Boolean).join(" "));
      },
      FILL,
    ),
    col("decided", "처리", (a) => num(`${APPROVAL_STATUS_LABEL[a.status]} · ${a.decidedByName ?? a.decidedBy ?? requester(a)} · ${shortWhen(a.decidedAt)}`)),
  ],
  auditLogs: auditColumns,
  loginEvents: [
    col("at", "시각", (e) => num(shortWhen(e.at))),
    col("name", "이름", (e) => line(e.name ?? "-")),
    col("how", "로그인 방법", (e) => clip(e.providers?.join(", ") || "-"), FILL),
  ],
  notifications: [
    col("at", "시각", (n) => num(shortWhen(n.createdAt))),
    col("kind", "종류", (n) => <span className="whitespace-nowrap">{notificationLabel(n.kind)}</span>),
    col("text", "내용", (n) => <span className="break-words">{notificationText(n, userName).text || "-"}</span>, "w-full"),
  ],
});

/** 지울 기록과 고객을 종류마다 실제 줄로 보는 넓은 창(AD-16). 보기만 한다. */
export function CleanupDetail({ open, onOpenChange, data }: { open: boolean; onOpenChange: (o: boolean) => void; data: OldData }) {
  const records = sumCounts(data.counts);
  const customers = data.customers.total;
  const box = useRef<HTMLDivElement>(null);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      closeButton
      className="w-[min(94vw,1180px)]!"
      title={`${formatDay(data.cutoff)} 이전 기록 ${formatCount(records)}건 · 고객 ${formatCount(customers)}명`}
      description="‘기록 정리’를 누르면 아래 기록과 고객이 함께 지워져요. 여기서는 보기만 해요."
      // 줄을 아직 못 받았으면 종류 고르기에 두었다가, 받으면 첫 줄로 옮긴다(Rows).
      initialFocus={() => box.current?.querySelector<HTMLElement>("tr[data-row]") ?? box.current?.querySelector<HTMLElement>("input:checked") ?? null}
      footer={
        <Button keys={["Esc"]} onClick={() => onOpenChange(false)}>
          닫기
        </Button>
      }
    >
      <Detail data={data} box={box} />
    </Modal>
  );
}

function Detail({ data, box }: { data: OldData; box: RefObject<HTMLDivElement | null> }) {
  const countOfKind = (k: CleanupKind) => (k === "customers" ? data.customers.total : data.counts[k]);
  // 처음에는 지울 것이 있는 첫 종류.
  const [kind, setKind] = useState<CleanupKind>(() => KINDS.find((k) => countOfKind(k.kind) > 0)?.kind ?? "customers");
  const requests = data.counts.deletedRequests;
  /** 줄을 받으면 첫 줄로 초점을 옮길지: 창을 열 때와 줄에서 ←→로 종류를 옮길 때. 종류를 눌러 골랐을 때는 거기에 둔다. */
  const enterRows = useRef(true);
  // 아래 안내대로 ↓는 종류 고르기에서도 줄로 간다(고르기 칸은 원래 ↑↓로도 옆 칸을 고른다). 줄을 아직 못 받았으면 받는 대로.
  const onKindKey = (e: KeyboardEvent) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    if (e.key === "ArrowUp") return;
    const row = box.current?.querySelector<HTMLElement>("tr[data-row]");
    if (row) row.focus();
    else if (box.current?.querySelector("table[aria-busy]")) enterRows.current = true;
  };
  return (
    <div ref={box} className="flex flex-col gap-3.5">
      <div className="-m-1 overflow-x-auto p-1" onKeyDown={onKindKey}>
        <Segmented
          label="종류 고르기"
          hideLabel
          value={kind}
          options={KINDS.map((k) => {
            const n = countOfKind(k.kind);
            return {
              value: k.kind,
              label: (
                <span className={cn(n === 0 && "opacity-60")}>
                  {k.label} <span className="num">{formatCount(n)}</span>
                </span>
              ),
            };
          })}
          onChange={setKind}
        />
      </div>
      <Rows
        key={kind}
        kind={kind}
        label={KINDS.find((k) => k.kind === kind)!.label}
        enterRows={enterRows}
        onMove={(step) => {
          const to = KINDS[KINDS.findIndex((k) => k.kind === kind) + step];
          if (!to) return;
          enterRows.current = true;
          setKind(to.kind);
          // 새 줄을 받는 동안(또는 줄이 없으면) 초점은 종류 고르기에. 이미 첫 줄로 갔으면 그대로 둔다.
          requestAnimationFrame(() => {
            if (!document.activeElement?.closest("tr[data-row]")) box.current?.querySelector<HTMLElement>("input:checked")?.focus();
          });
        }}
      />
      {requests > 0 && <Hint>{`이 밖에 삭제 요청 기록 ${formatCount(requests)}건(번호와 시각만 있음)도 함께 지워져요.`}</Hint>}
    </div>
  );
}

/** 표 자리의 높이. 종류마다 줄 수가 달라도 창 높이가 흔들리지 않게 못 박고, 표는 그 안에서 넘긴다. */
const ROWS_HEIGHT = "h-[clamp(280px,calc(85vh-300px),620px)]";

function Rows<K extends CleanupKind>({
  kind,
  label,
  enterRows,
  onMove,
}: {
  kind: K;
  label: string;
  enterRows: RefObject<boolean>;
  onMove: (step: 1 | -1) => void;
}) {
  const [page, setPage] = useState(1);
  const q = useCleanupRows(kind, page);
  const users = useUsers().data;
  const columns = useMemo(
    () =>
      columnsWith((id) => {
        const u = users?.find((x) => x.id === id);
        return u ? u.displayName?.trim() || u.login : null;
      })[kind],
    [users, kind],
  );
  useClampPage(q.isPlaceholderData ? undefined : q.data, page, setPage);
  // 종류를 옮긴 직후 앞 종류의 줄(칸이 다르다)을 보여 주지 않는다.
  const data = q.isPlaceholderData && page === 1 ? undefined : q.data;
  const focusRows = useRef<((id?: string) => boolean | void) | null>(null);
  useEffect(() => {
    if (!enterRows.current || !data) return;
    enterRows.current = false;
    // 기다리는 사이 닫기 단추 등으로 옮겨 갔으면 빼앗지 않는다.
    const at = document.activeElement;
    if (!at || at === document.body || at.matches("[role=dialog]") || at.closest("[role=radiogroup]")) focusRows.current?.();
  }, [data, enterRows]);
  if (q.isError && !data)
    return (
      <div className={cn("flex items-center justify-center rounded-note ring-1 ring-line ring-inset", ROWS_HEIGHT)}>
        <ErrorBox title="지울 기록을 불러오지 못했어요" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      </div>
    );
  return (
    <div className={cn("flex flex-col [&>div]:shadow-none [&>div]:ring-1 [&>div]:ring-line", ROWS_HEIGHT)}>
      <DataTable
        fill
        focusRowsRef={focusRows}
        rowNav
        // 감사 기록의 칸은 폭을 정해 두었다(AuditTab).
        tableClass={kind === "auditLogs" ? AUDIT_TABLE : undefined}
        label={label}
        columns={columns}
        data={data?.rows}
        getRowId={(r) => String(r.id)}
        loading={!data}
        refreshing={q.isFetching && !!data}
        empty="이 종류는 지울 것이 없어요."
        pageSize={data?.pageSize ?? 20}
        server={{ total: data?.total ?? 0, pageIndex: page - 1, onPageChange: (i) => setPage(i + 1), sorting: [], onSortingChange: () => {} }}
        countText={(r) => countOf(r, kind === "customers" ? "명" : "건")}
        onRowKey={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          onMove(e.key === "ArrowRight" ? 1 : -1);
        }}
        footHint={
          <span className="flex items-center gap-1">
            <Kbd keys={["←", "→"]} /> 종류 옮기기 · <Kbd keys={["↑", "↓"]} /> 줄 옮기기
          </span>
        }
      />
    </div>
  );
}
