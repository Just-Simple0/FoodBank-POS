import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Approval } from "../../api/admin";
import { ApiError } from "../../api/client";
import { markApprovalSeen, useCancelMyApproval, useMyApproval, useMyApprovals } from "../../api/me";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { SidePanel, SplitView } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { APPROVAL_STATUS_LABEL, approvalTypeLabel } from "../admin/labels";
import { usePanelList } from "../admin/usePanelList";
import { StateCard } from "../products/StateCard";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { withFallback } from "../stats/messages";
import { PanelSkeleton } from "../stats/ProvisionsTab";
import { RequestPanel, requestPanelStart, STATUS_TONE } from "./RequestPanel";
import { decidedText, HIDDEN_CUSTOMER, noteWasSaved, requestLabel, requestSummary, requestTarget, requestTone, shortWhen } from "./requestText";

/** 서버가 최근 100건까지만 준다. 쪽을 나누지 않고 한 번에 보인다. */
const MAX_REQUESTS = 100;

/**
 * 판이 열리고 닫혀도 줄 높이가 같게, 높은 줄(꼬리말·거부 사유가 있는 줄)은 양쪽에서 똑같이 한 줄씩 더 둔다. 달라지면 아래 줄이 모두 오르내려 글이 한 번 비었다 나온다.
 * 꼬리말은 넓을 때 '내용' 칸, 판이 열리면(내용 칸이 없다) '대상' 칸 아래에 있다. 내용 칸이 숨는 창에서는 둘 다 없다.
 */
const SUB = "num mt-[3px] truncate text-[12.5px] text-mut";

function TargetCell({ a, split }: { a: Approval; split: boolean }) {
  const t = requestTarget(a);
  const { sub } = requestSummary(a);
  return (
    <>
      {t.name === null ? (
        <span className="block truncate text-mut">{HIDDEN_CUSTOMER}</span>
      ) : (
        <span className="num flex items-baseline gap-1.5 overflow-hidden" title={[t.name, t.meta].filter(Boolean).join(" ")}>
          <b className="min-w-0 truncate font-bold">{t.name}</b>{" "}
          {t.meta && <span className="shrink-0 whitespace-nowrap text-mut">{t.meta}</span>}
        </span>
      )}
      {/* 넓을 때는 자리만 두어, 판을 열 때 이름이 위로 튀지 않게(내용 칸의 첫 줄과도 나란하다). */}
      {sub && (
        <span aria-hidden={!split || undefined} className={cn(SUB, "block max-[1439px]:hidden")} title={split ? sub : undefined}>
          {split ? sub : "\u00a0"}
        </span>
      )}
    </>
  );
}

function SummaryCell({ a }: { a: Approval }) {
  const { text, sub } = requestSummary(a);
  return (
    <span className="num block" title={text}>
      <span className="block truncate">{text}</span>
      {sub && <span className={cn(SUB, "block")}>{sub}</span>}
    </span>
  );
}

function ResultCell({ a, full }: { a: Approval; full: boolean }) {
  return (
    <>
      <span className="flex items-center gap-2 whitespace-nowrap">
        <Tag tone={STATUS_TONE[a.status]}>{APPROVAL_STATUS_LABEL[a.status]}</Tag>
        {full && a.status !== "pending" && <span className="num min-w-0 truncate text-[13.5px] text-mut">{decidedText(a)}</span>}
      </span>
      {a.status === "rejected" && (
        // 긴 사유는 줄이고, 다 적은 글은 판에서 본다.
        <span className="mt-1 block truncate text-[13.5px] leading-[1.45] text-red" title={a.note ?? undefined}>
          {a.note ? `사유: ${a.note}` : <span className="text-mut">사유를 적지 않았어요.</span>}
        </span>
      )}
    </>
  );
}

/** 칸. 폭을 적지 않은 칸(내용, 없으면 대상)이 남는 자리를 갖는다. 좁은 창에서는 덜 중요한 칸부터 감춘다(모두 오른쪽 판에서 볼 수 있다). */
function columnsOf(split: boolean): ColumnDef<Approval>[] {
  return [
    {
      id: "at",
      header: "요청 시각",
      accessorFn: (a) => a.requestedAt,
      meta: { className: cn("w-[132px] whitespace-nowrap", split && "max-[1339px]:hidden") },
      cell: ({ row }) => <span className="num">{shortWhen(row.original.requestedAt)}</span>,
    },
    {
      id: "type",
      header: "유형",
      accessorFn: (a) => approvalTypeLabel(a.type),
      meta: { className: cn("w-[160px]", split && "max-[1519px]:hidden") },
      cell: ({ row }) => <Tag tone={requestTone(row.original.type)}>{approvalTypeLabel(row.original.type)}</Tag>,
    },
    {
      id: "target",
      header: "대상",
      enableSorting: false,
      meta: { className: split ? undefined : "min-[1440px]:w-[340px]" },
      cell: ({ row }) => <TargetCell a={row.original} split={split} />,
    },
    ...(split
      ? []
      : [{ id: "summary", header: "내용", enableSorting: false, meta: { className: "max-[1439px]:hidden" }, cell: ({ row }) => <SummaryCell a={row.original} /> } satisfies ColumnDef<Approval>]),
    {
      id: "status",
      header: "결과",
      accessorFn: (a) => APPROVAL_STATUS_LABEL[a.status],
      meta: { className: split ? "w-[272px] max-[1519px]:w-[150px]" : "w-[452px] max-[1439px]:w-[340px] max-[1199px]:w-[290px]" },
      cell: ({ row }) => <ResultCell a={row.original} full={!split} />,
    },
  ];
}

const anyDialogOpen = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

/**
 * 내 요청(ME-01~03): 담당자가 보낸 승인 요청과 결과. 줄을 열면 오른쪽 판에 자세히, 대기 중이면 취소할 수 있다.
 * 열린 요청은 주소(/me/requests/:id)에 남는다.
 */
export function RequestsTab({ openId }: { openId: number | null }) {
  const qc = useQueryClient();
  const list = useMyApprovals();
  const cancel = useCancelMyApproval();
  const rows = list.data;
  const listed = openId === null ? undefined : rows?.find((a) => a.id === openId);
  // 오래된 요청은 알림에서 열어 확인하고 나면 목록에서 빠진다. 열어 둔 동안에도 볼 수 있게 따로 읽는다.
  const one = useMyApproval(openId !== null && rows !== undefined && !listed ? openId : null);
  // 다시 읽는 사이 판이 깜빡이지 않게, 목록에 있던 때의 것을 이어 보인다.
  const seen = useRef<Approval | undefined>(undefined);
  useEffect(() => {
    if (listed) seen.current = listed;
    // 닫으면 잊는다. 나중에 목록에서 빠진 것을 다시 열었는데 못 읽으면, 예전 내용 대신 다시 부르게.
    else if (openId === null) seen.current = undefined;
  }, [listed, openId]);
  // 없다고 확인된 것(null)만 지운다. 잠깐 못 읽은 것이면 보던 것을 두고, 처음 여는 것이면 다시 부르게 한다.
  // 한 번 없다고 확인되면 목록에 갔다 다시 열어도, 잠깐 못 읽어도 예전 내용을 되살리지 않는다(다시 읽혔을 때만 푼다).
  const gone = !listed && one.data === null;
  useEffect(() => {
    if (gone && seen.current?.id === openId) seen.current = undefined;
  }, [gone, openId]);
  const opened = listed ?? (gone ? undefined : (one.data ?? (seen.current?.id === openId ? seen.current : undefined)));
  const split = openId !== null;

  // 판을 닫으면 초점은 그 줄로 돌아간다.
  const { open, close, follow, focusRowsRef, takeFocus, onPanelKey } = usePanelList({
    base: "/me/requests",
    pathOf: (id) => `/me/requests/${id}`,
    openId,
    panelFocus: requestPanelStart,
    focusTop: () => document.getElementById("main")?.focus(),
  });

  // 메뉴에서 들어왔으면(다른 칸에 초점이 없으면) 첫 줄부터.
  const arrived = useRef(openId !== null);
  useEffect(() => {
    if (arrived.current || !rows) return;
    arrived.current = true;
    const at = document.activeElement;
    if (!at || at === document.body || at.closest("#side-nav")) focusRowsRef.current?.();
  }, [rows, focusRowsRef]);

  // 처리된 요청을 열어 보면 그 알림을 확인한 것으로 한다. 판이 열린 채 처리돼도 마찬가지.
  const decidedId = opened && (opened.status === "approved" || opened.status === "rejected") ? opened.id : null;
  useChangeEffect(() => {
    if (decidedId !== null) void markApprovalSeen(qc, decidedId);
  }, [decidedId, qc]);

  // ── 요청 취소 ──
  // 닫히는 동안에도 제목이 비지 않게, 고른 요청은 창이 닫혀도 그대로 둔다.
  const [target, setTarget] = useState<Approval | null>(null);
  const [asking, setAsking] = useState(false);
  const askedFrom = useRef<HTMLElement | null>(null);
  const ask = (a: Approval) => {
    if (a.status !== "pending") return;
    askedFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTarget(a);
    setAsking(true);
  };
  const latestAsk = useRef(() => {});
  useEffect(() => {
    latestAsk.current = () => opened && ask(opened);
  });
  // 판이 열려 있으면 초점이 표의 줄에 없어도 Delete를 듣는다(줄에 있으면 표가 먼저 그 줄로 받는다).
  useEffect(() => {
    if (!split) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Delete" || e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || anyDialogOpen()) return;
      latestAsk.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [split]);

  // 칸 정의는 모양이 바뀔 때만 새로 만든다(매번 새로 만들면 칸 내용이 다시 그려져 읽던 자리를 잃는다).
  const columns = useMemo(() => columnsOf(split), [split]);
  const waiting = rows?.filter((a) => a.status === "pending").length ?? 0;
  const count = `${formatCount(rows?.length ?? 0)}건 중 대기 ${formatCount(waiting)}건`;
  const failed = list.isError && !rows;
  const errorBox = <ErrorBox title="승인 요청을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />;

  return (
    <>
      <SplitView
        panel={
          split && (
            <div className="contents" onKeyDown={onPanelKey}>
              {opened ? (
                <RequestPanel key={opened.id} approval={opened} onClose={close} onCancel={() => ask(opened)} takeFocus={takeFocus} />
              ) : (
                <SidePanel key="none" title="승인 요청" onClose={close} initialFocus={() => (takeFocus.current ? null : (document.activeElement as HTMLElement | null))}>
                  {failed ? errorBox : one.isError && !gone ? (
                    <ErrorBox title="이 요청을 불러오지 못했어요" onRetry={() => void one.refetch()} retrying={one.isFetching} />
                  ) : gone ? <EmptyState title="이 요청을 찾지 못했어요">없는 요청이거나 내가 보낸 요청이 아니에요.</EmptyState> : <PanelSkeleton />}
                </SidePanel>
              )}
            </div>
          )
        }
      >
        <Note className="shrink-0">책임자가 승인하거나 거부하면 결과와 사유가 여기에 나와요. 대기 중인 요청은 취소할 수 있어요. 최근 100건까지 보여요.</Note>
        {failed ? (
          <StateCard>{errorBox}</StateCard>
        ) : rows?.length === 0 ? (
          <StateCard>
            <EmptyState title="보낸 승인 요청이 없어요">{"고객 추가 · 고치기, 제공 내역 고치기처럼\n승인이 필요한 일을 하면 여기에 쌓여요."}</EmptyState>
          </StateCard>
        ) : (
          <DataTable
            fill
            tableClass="table-fixed"
            label="내가 보낸 승인 요청"
            columns={columns}
            data={rows}
            getRowId={(a) => String(a.id)}
            loading={list.isPending}
            refreshing={list.isFetching}
            pageSize={MAX_REQUESTS}
            onOpenRow={(a) => open(a.id)}
            // 판이 열려 있으면 ↑↓로 옮긴 줄이 판에 이어진다. 그래야 Delete가 묻는 요청과 판의 요청이 같다.
            onMoveRow={split ? (a) => follow(a.id) : undefined}
            onRowKey={(e, a) => {
              if (e.key !== "Delete") return;
              e.preventDefault();
              if (!e.repeat) ask(a);
            }}
            isSelected={split ? (a) => a.id === openId : undefined}
            focusRowsRef={focusRowsRef}
            compactPager={split}
            footHint={
              <span className="flex items-center gap-1">
                <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Enter"]} /> 자세히 보기 · <Kbd keys={["Delete"]} /> 요청 취소(대기만)
              </span>
            }
            countText={split ? count : `최근 ${MAX_REQUESTS}건까지 · ${count}`}
          />
        )}
      </SplitView>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={target ? `${requestLabel(target)} 요청을 취소할까요?` : ""}
        description={
          <span className="keep-lines">
            {`취소한 요청은 책임자의 승인 대기 목록에서 빠지고 반영되지 않아요.${target && noteWasSaved(target) ? "\n같이 고친 비고는 이미 저장돼 있어서 그대로예요." : ""}`}
          </span>
        }
        confirmLabel="요청 취소"
        cancelLabel="닫기"
        destructive
        restoreFocus={() => {
          // 물었던 단추나 줄로. 판이 닫혀 사라졌으면 그 요청의 줄로.
          if (askedFrom.current?.isConnected) askedFrom.current.focus();
          else focusRowsRef.current?.(String(target?.id));
        }}
        onConfirm={async () => {
          if (!target) return;
          try {
            await cancel.mutateAsync(target.id);
            toastSuccess("요청을 취소했어요.");
          } catch (err) {
            // 그사이 책임자가 처리했으면 목록이 새로 바뀌니 창을 닫고 알려 준다.
            if (!(err instanceof ApiError && err.code === "APPROVAL_DECIDED")) throw withFallback(err, "요청을 취소하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
            toastError(null, "책임자가 이미 처리한 요청이에요. 목록에서 결과를 확인하세요.");
          }
          if (openId === target.id) close();
        }}
      />
    </>
  );
}
