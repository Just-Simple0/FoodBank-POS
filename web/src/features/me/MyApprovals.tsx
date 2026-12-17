import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import type { Approval } from "../../api/admin";
import { ApiError } from "../../api/client";
import { useCancelMyApproval, useMyApprovals } from "../../api/me";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { Tag } from "../../components/Tag";
import { toastSuccess } from "../../components/toast";
import { formatDateTime } from "../../lib/format";
import { APPROVAL_STATUS_LABEL, approvalSummary, approvalTarget, approvalTone, approvalTypeLabel } from "../admin/labels";
import { LoadError } from "../admin/ui";

const label = (a: Approval) => `${approvalTypeLabel(a.type)}(${approvalTarget(a)})`;
const STATUS_TONE = {
  pending: "grain",
  approved: "leaf",
  rejected: "danger",
  cancelled: "neutral",
} as const;

function Clip({ text }: { text: string }) {
  return (
    <span className="block max-w-64 truncate" title={text}>
      {text}
    </span>
  );
}

/**
 * 내 정보 화면의 '내가 보낸 승인 요청'. 결과(대기·승인·거부·취소), 처리한 사람과 시각, 거부 사유를 보고,
 * 아직 처리되지 않은 요청은 취소할 수 있다.
 */
export function MyApprovals() {
  const list = useMyApprovals();
  const cancel = useCancelMyApproval();
  // 닫히는 동안에도 제목이 비지 않게, 고른 요청은 창이 닫혀도 그대로 둔다.
  const [target, setTarget] = useState<Approval | null>(null);
  const [open, setOpen] = useState(false);

  // 칸 정의는 한 번만 만든다(매번 새로 만들면 칸 내용이 다시 그려져 읽던 자리를 잃는다).
  const columns = useMemo<ColumnDef<Approval>[]>(
    () => [
      {
        id: "at",
        header: "요청 시각",
        accessorFn: (a) => a.requestedAt,
        cell: ({ row }) => <span className="num whitespace-nowrap">{formatDateTime(row.original.requestedAt)}</span>,
      },
      {
        id: "type",
        header: "유형",
        accessorFn: (a) => approvalTypeLabel(a.type),
        cell: ({ row }) => <Tag tone={approvalTone(row.original.type)}>{approvalTypeLabel(row.original.type)}</Tag>,
      },
      {
        id: "target",
        header: "대상",
        enableSorting: false,
        cell: ({ row }) => <Clip text={approvalTarget(row.original)} />,
      },
      {
        id: "summary",
        header: "내용",
        enableSorting: false,
        cell: ({ row }) => <Clip text={approvalSummary(row.original)} />,
      },
      {
        id: "status",
        header: "결과",
        accessorFn: (a) => APPROVAL_STATUS_LABEL[a.status],
        cell: ({ row }) => {
          const a = row.original;
          return (
            <div className="flex flex-col gap-1">
              <span className="flex items-center gap-2 whitespace-nowrap">
                <Tag tone={STATUS_TONE[a.status]}>{APPROVAL_STATUS_LABEL[a.status]}</Tag>
                {a.status !== "pending" && (
                  <span className="num text-sm text-ink-soft">
                    {a.status === "cancelled" ? "내가 취소" : (a.decidedByName ?? a.decidedBy ?? "-")} · {formatDateTime(a.decidedAt)}
                  </span>
                )}
              </span>
              {a.status === "rejected" && <Clip text={a.note ? `사유: ${a.note}` : "사유를 적지 않았어요."} />}
            </div>
          );
        },
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => <span className="sr-only">요청 취소</span>,
        meta: { align: "right" },
        cell: ({ row }) => {
          const a = row.original;
          if (a.status !== "pending") return null;
          return (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setTarget(a);
                setOpen(true);
              }}
              aria-label={`${label(a)} 요청 취소`}
            >
              취소
            </Button>
          );
        },
      },
    ],
    [],
  );

  return (
    <>
      {list.isError && !list.data ? (
        <LoadError what="승인 요청" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      ) : (
        <DataTable
          label="내가 보낸 승인 요청"
          columns={columns}
          data={list.data}
          getRowId={(a) => String(a.id)}
          loading={list.isPending}
          refreshing={list.isFetching}
          empty="보낸 승인 요청이 없어요."
        />
      )}
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={target ? `${label(target)} 요청을 취소할까요?` : ""}
        description="취소한 요청은 관리직의 승인 대기 목록에서 빠지고 반영되지 않아요."
        confirmLabel="요청 취소"
        cancelLabel="닫기"
        destructive
        onConfirm={async () => {
          if (!target) return;
          try {
            await cancel.mutateAsync(target.id);
            toastSuccess("요청을 취소했어요.");
          } catch (err) {
            // 그사이 관리직이 처리했으면 목록이 새로 바뀌니 창을 닫고 알려 준다.
            if (err instanceof ApiError && err.code === "APPROVAL_DECIDED") {
              toastSuccess("관리직이 이미 처리한 요청이에요. 목록에서 결과를 확인하세요.");
              return;
            }
            throw err;
          }
        }}
      />
    </>
  );
}
