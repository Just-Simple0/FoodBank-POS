import type { ColumnDef, SortingState } from "@tanstack/react-table";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { useApproval, useApprovals, useSummary, type Approval, type ApprovalStatus } from "../../api/admin";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Check";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { Segmented } from "../../components/Segmented";
import { SplitView } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { StateCard } from "../products/StateCard";
import { usePageKeys } from "../products/usePageKeys";
import { useApprovalDialogs } from "./ApprovalDialogs";
import { ApprovalPanel, panelStart, requester } from "./ApprovalPanel";
import { APPROVAL_STATUS_LABEL, approvalBrief, approvalName, approvalTone, approvalTypeLabel, approvalWho, closedByMove, shortWhen } from "./labels";
import { PickBar, RowActions } from "./ui";
import { usePanelList } from "./usePanelList";

const STATUSES = Object.keys(APPROVAL_STATUS_LABEL) as ApprovalStatus[];
const STATUS_TONE = { pending: "yellow", approved: "green", rejected: "red", cancelled: "neutral" } as const;

/**
 * 담당자가 보낸 승인 요청(AD-01~06). 승인하면 바로 반영된다. 처리한 요청도 지우지 않고 남겨 두어 상태를 바꿔 볼 수 있다.
 * 연 요청은 주소(/admin/requests/:id)에, 고른 상태는 ?status=에 남는다.
 */
export function ApprovalsTab({ openId }: { openId: number | null }) {
  const [params, setParams] = useSearchParams();
  const raw = params.get("status") as ApprovalStatus | null;
  const status: ApprovalStatus = raw && STATUSES.includes(raw) ? raw : "pending";
  const pending = status === "pending";
  const list = useApprovals(status);
  const summary = useSummary();
  const rows = list.data;
  // 대기 수는 배지와 같은 값. 아직 못 받았으면 목록의 수.
  const waiting = summary.data?.pendingApprovals ?? (pending ? rows?.length : undefined) ?? 0;

  const seed = rows?.find((a) => a.id === openId);
  const one = useApproval(openId, seed);
  // 새로 받지 못해도(연결이 잠깐 끊김 등) 목록에 있는 줄이면 그 내용으로 보인다. 처리할 때 서버가 다시 본다.
  const opened = one.data?.approval ?? seed;

  const focusTop = () => (document.querySelector<HTMLElement>("#approval-status input:checked") ?? document.getElementById("main"))?.focus();
  const { open: openRequest, close, leave, follow, neighbor, focusRow, focusRowsRef, takeFocus, onPanelKey } = usePanelList({
    base: "/admin",
    pathOf: (id) => `/admin/requests/${id}`,
    openId,
    panelFocus: panelStart,
    focusTop,
  });

  // 들어오면(다른 칸에 초점이 없으면) 첫 줄부터: 옆 줄 메뉴, 관리의 탭, 알림의 ‘승인 요청으로’.
  const arrived = useRef(openId !== null);
  useEffect(() => {
    if (arrived.current || !rows) return;
    arrived.current = true;
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("#side-nav, [role=tab][aria-selected=true]")) focusRowsRef.current?.();
  }, [rows, focusRowsRef]);

  /** 표를 정렬한 열. 처음에는 서버가 준 순서(최근 요청부터). */
  const [sorted, setSorted] = useState<SortingState>([]);
  const oldest = (rows?.length ?? 0) < 2 ? null : !sorted[0] ? "아래" : sorted[0].id !== "at" ? null : sorted[0].desc ? "아래" : "위";

  // ── 고르기 ──
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [stopped, setStopped] = useState<string | null>(null);
  const picked = pending ? (rows ?? []).filter((a) => selected.has(a.id)) : [];
  const allPicked = !!rows?.length && picked.length === rows.length;
  const pick = (id: number, on: boolean) => {
    setStopped(null);
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  };
  const clearPicks = () => {
    setSelected(new Set());
    setStopped(null);
  };

  /** 처리하고 나면 볼 줄: 아래 줄, 없으면 위 줄. */
  const after = useRef<number | undefined>(undefined);
  /** 마지막으로 다룬 줄(창을 취소하면 돌아갈 곳). */
  const lastRow = useRef<number | null>(null);

  const { busy, dialog, askApprove, askReject, askBulk } = useApprovalDialogs({
    onDecided: (a) => {
      pick(a.id, false);
      after.current = neighbor(a.id);
      if (openId === null) return;
      if (after.current !== undefined) openRequest(after.current);
      else close();
    },
    onBulk: (done, why) => {
      setStopped(why);
      setSelected((s) => {
        const n = new Set(s);
        for (const a of done) n.delete(a.id);
        return n;
      });
      after.current = undefined;
    },
    focusBack: (from) => {
      // 그만뒀으면 누른 단추로. 처리하고 다음 요청으로 넘어갔으면 새 판의 처음 자리로.
      if (document.querySelector("aside.side-panel")) (after.current === undefined && from?.isConnected && from.closest("aside") ? from : panelStart())?.focus();
      else focusRow(after.current ?? lastRow.current);
      after.current = undefined;
    },
  });
  usePageKeys({ onEscape: picked.length > 0 && openId === null && !busy ? () => (clearPicks(), focusRow(lastRow.current)) : undefined });

  const split = openId !== null;
  const base: ColumnDef<Approval>[] = [
    {
      id: "at",
      header: "요청 시각",
      accessorFn: (a) => a.requestedAt,
      meta: { className: split ? "max-[1439px]:hidden" : undefined },
      cell: ({ row }) => <span className="num whitespace-nowrap">{shortWhen(row.original.requestedAt)}</span>,
    },
    {
      id: "by",
      header: "요청자",
      accessorFn: requester,
      meta: { className: split ? "max-[1599px]:hidden" : pending ? "max-[1099px]:hidden" : "max-[1439px]:hidden" },
      // 이름을 적지 않은 사람은 이메일이라 길다. 넓은 창에서는 다 보이게.
      cell: ({ row }) => (
        <span className="block max-w-60 truncate max-[1759px]:max-w-32" title={requester(row.original)}>
          {requester(row.original)}
        </span>
      ),
    },
    {
      id: "type",
      header: "유형",
      accessorFn: (a) => approvalTypeLabel(a.type),
      meta: { className: split ? "max-[1279px]:hidden" : undefined },
      cell: ({ row }) => <Tag tone={approvalTone(row.original.type)}>{approvalTypeLabel(row.original.type)}</Tag>,
    },
    {
      id: "target",
      header: "대상",
      enableSorting: false,
      // 판이 열려 있으면 남는 너비를 이 칸이 쓴다. 넘치면 이름부터 줄이고 생년월일은 다 보인다.
      meta: { className: split ? "w-full max-w-0" : undefined },
      cell: ({ row }) => {
        const who = approvalWho(row.original);
        return (
          <span className={cn("flex items-baseline gap-1.5", !split && "max-w-72 max-[1439px]:max-w-52")} title={[who.name, who.meta].filter(Boolean).join(" ")}>
            <b className="min-w-0 truncate font-bold">{who.name}</b>{" "}
            {who.meta && <span className="num shrink-0 whitespace-nowrap text-mut">{who.meta}</span>}
          </span>
        );
      },
    },
  ];
  const summaryColumn: ColumnDef<Approval> = {
    id: "summary",
    header: "내용",
    enableSorting: false,
    // 남는 너비를 모두 쓰고, 넘치면 줄인다(전체는 판에서).
    meta: { className: cn("w-full max-w-0", !pending && "max-[1199px]:hidden") },
    cell: ({ row }) => {
      const { text, sub } = approvalBrief(row.original);
      return (
        <span className="num block py-1" title={text}>
          <span className="block truncate">{text}</span>
          {sub && <span className="block truncate text-[12.5px] text-mut">{sub}</span>}
        </span>
      );
    },
  };
  const columns: ColumnDef<Approval>[] = split
    ? base
    : pending
      ? [
          {
            id: "pick",
            enableSorting: false,
            meta: { className: "w-[54px] pr-0" },
            header: () => (
              <Checkbox
                aria-label="보이는 요청 모두 고르기"
                checked={allPicked}
                some={picked.length > 0 && !allPicked}
                disabled={!rows?.length || busy}
                onChange={(e) => {
                  setStopped(null);
                  setSelected(e.target.checked ? new Set(rows!.map((a) => a.id)) : new Set());
                }}
              />
            ),
            cell: ({ row }) => (
              <Checkbox
                tabIndex={-1}
                aria-label={`${approvalName(row.original)} 고르기`}
                checked={selected.has(row.original.id)}
                disabled={busy}
                onChange={(e) => {
                  pick(row.original.id, e.target.checked);
                  // 누른 뒤에도 ↑↓·Space·Enter를 이어 쓰게 초점은 줄에.
                  lastRow.current = row.original.id;
                  focusRow(row.original.id);
                }}
              />
            ),
          },
          ...base,
          summaryColumn,
          {
            id: "actions",
            enableSorting: false,
            header: () => <span className="sr-only">승인·거부</span>,
            // 좁은 창에서는 줄 끝 단추 대신 판에서 처리한다.
            meta: { align: "right", className: "w-[150px] max-[1279px]:hidden" },
            cell: ({ row }) =>
              picked.length === 0 && (
                <RowActions>
                  <Button size="sm" variant="danger-soft" tabIndex={-1} disabled={busy} onClick={() => ((lastRow.current = row.original.id), askReject(row.original))} aria-label={`${approvalName(row.original)} 거부`}>
                    거부
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    tabIndex={-1}
                    disabled={busy || row.original.targetGone}
                    onClick={() => ((lastRow.current = row.original.id), askApprove(row.original))}
                    aria-label={`${approvalName(row.original)} 승인`}
                  >
                    승인
                  </Button>
                </RowActions>
              ),
          },
        ]
      : [
          ...base,
          summaryColumn,
          {
            id: "decided",
            header: "처리",
            accessorFn: (a) => a.decidedAt ?? "",
            cell: ({ row: { original: a } }) => (
              <span className="block py-1.5">
                <span className="inline-flex items-center gap-2 whitespace-nowrap">
                  <Tag tone={STATUS_TONE[a.status]}>{APPROVAL_STATUS_LABEL[a.status]}</Tag>
                  <span className="num text-[13.5px] text-mut">
                    {closedByMove(a) ? "옮기면서 닫음" : a.status === "cancelled" ? requester(a) : (a.decidedByName ?? a.decidedBy ?? "-")} · {shortWhen(a.decidedAt)}
                  </span>
                </span>
                {a.status === "rejected" && (
                  // w-max: 옆의 ‘내용’ 칸이 남는 너비를 다 가져가 좁게 접히지 않게, 사유 길이만큼(한도까지) 자리를 잡는다. 다 못 보인 글은 판에서.
                  <span
                    title={a.note ?? undefined}
                    className={cn(
                      "mt-1 line-clamp-2 w-max max-w-[420px] text-[13.5px] leading-[1.45] break-words max-[1599px]:max-w-[320px] max-[1279px]:max-w-[250px]",
                      a.note ? "text-red" : "text-mut",
                    )}
                  >
                    {a.note ? `사유: ${a.note}` : "사유를 적지 않았어요."}
                  </span>
                )}
              </span>
            ),
          },
        ];

  let body: ReactNode;
  if (list.isError && !rows)
    body = (
      <StateCard>
        <ErrorBox title="승인 요청을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      </StateCard>
    );
  else if (rows?.length === 0)
    body = (
      <StateCard>
        {pending ? (
          <EmptyState title="기다리는 승인 요청이 없어요">{"담당자가 승인을 요청하면 여기에 쌓이고, \n‘관리’에 숫자가 붙어요."}</EmptyState>
        ) : (
          <EmptyState title={`${status === "approved" ? "승인한" : status === "rejected" ? "거부한" : "취소된"} 요청이 없어요`} />
        )}
      </StateCard>
    );
  else
    body = (
      <DataTable
        fill
        label="승인 요청"
        closeGaps
        columns={columns}
        data={rows}
        getRowId={(a) => String(a.id)}
        loading={list.isPending}
        refreshing={list.isFetching && !list.isPending}
        pageResetKey={status}
        onSorted={setSorted}
        onOpenRow={(a) => openRequest(a.id)}
        onMoveRow={split ? (a) => follow(a.id) : undefined}
        onRowKey={(e, a) => {
          lastRow.current = a.id;
          if (e.key !== " " || split || !pending) return;
          e.preventDefault();
          if (!e.repeat && !busy) pick(a.id, !selected.has(a.id));
        }}
        isSelected={split ? (a) => a.id === openId : undefined}
        rowClass={(a) => (!split && selected.has(a.id) ? "bg-mint2!" : undefined)}
        focusRowsRef={focusRowsRef}
        compactPager={split}
        footHint={
          <span className="flex items-center gap-1">
            <Kbd keys={["↑", "↓"]} /> 옮기기 ·{" "}
            {pending && (
              <>
                <Kbd keys={["Space"]} /> 고르기 ·{" "}
              </>
            )}
            <Kbd keys={["Enter"]} /> 자세히 보기
          </span>
        }
        countText={
          (rows?.length ?? 0) > 50
            ? undefined
            : `${APPROVAL_STATUS_LABEL[status]} ${formatCount(rows?.length ?? 0)}건${pending ? (picked.length ? ` · ${formatCount(picked.length)}건 고름` : "") : ""}`
        }
      />
    );

  return (
    <>
      <SplitView
        panel={
          split && (
            <div className="contents" onKeyDown={onPanelKey}>
              <ApprovalPanel
                key={openId}
                approval={opened}
                preview={one.data?.preview}
                loaded={!one.isPlaceholderData && !one.isPending}
                error={one.error}
                retrying={one.isFetching}
                onRetry={() => void one.refetch()}
                onClose={close}
                onApprove={(a) => askApprove(a, one.data?.preview)}
                onReject={askReject}
                busy={busy}
                takeFocus={takeFocus}
              />
            </div>
          )
        }
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
          <div id="approval-status">
            <Segmented
              label="상태 고르기"
              hideLabel
              value={status}
              options={STATUSES.map((s) => ({ value: s, label: s === "pending" && waiting > 0 ? `대기 ${formatCount(waiting)}` : APPROVAL_STATUS_LABEL[s] }))}
              onChange={(s) => {
                clearPicks();
                // 연 요청은 바꾼 목록에 없으니 판을 닫는다. 거부 사유는 창에서만 적으므로 여기서 버릴 글은 없다.
                if (split) leave(s === "pending" ? "" : `?status=${s}`);
                else setParams(s === "pending" ? {} : { status: s }, { replace: true });
              }}
              disabled={busy}
            />
          </div>
          {!split && (!pending || oldest) && <span className="text-[14px] text-mut">{pending ? `오래 기다린 요청이 ${oldest}에 있어요.` : "최근 200건까지 보여요."}</span>}
          <Button icon="refresh" className="ml-auto" pending={list.isFetching && !list.isPending} onClick={() => void Promise.all([list.refetch(), summary.refetch()])}>
            새로 고침
          </Button>
        </div>
        {body}
        {/* 표 아래에 둔다. 위에 끼우면 줄이 한꺼번에 내려가, 이어서 누른 자리에 다른 줄이 온다. */}
        {picked.length > 0 && !split && (
          <PickBar
            label="고른 요청 한꺼번에 처리"
            count={picked.length}
            unit="건"
            message={stopped}
            hint="같은 고객이 든 요청은 하나씩 승인하세요."
            disabled={busy}
            onClear={() => {
              clearPicks();
              focusRow(lastRow.current);
            }}
          >
            <Button size="sm" variant="danger-soft" disabled={busy} onClick={() => askBulk("bulk-reject", picked)}>
              고른 {formatCount(picked.length)}건 거부
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => askBulk("bulk-approve", picked)}>
              고른 {formatCount(picked.length)}건 승인
            </Button>
          </PickBar>
        )}
      </SplitView>
      {dialog}
    </>
  );
}
