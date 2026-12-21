import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useRef, useState } from "react";
import { approveRequest, isDuplicate, REJECT_NOTE_MAX, refreshAdmin, rejectRequest, useApprovals, type Approval, type ApprovalStatus } from "../../api/admin";
import { refreshAfterProvisionChange } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { Tag } from "../../components/Tag";
import { toastSuccess } from "../../components/toast";
import { formatCount, formatDateTime } from "../../lib/format";
import { inputClass, selectClass } from "../../components/Field";
import { APPROVAL_STATUS_LABEL, approvalChanges, approvalResultPerson, approvalSummary, approvalTarget, approvalTone, approvalTypeLabel } from "./labels";
import { LoadError, runEach, type Ask } from "./ui";

const requester = (a: Approval) => a.requestedByName ?? a.requestedBy;
/** 승인 확인 창 글. 고객 고치기는 바뀌는 칸을, 고객 추가는 적은 칸을, 엑셀 올리기는 상태 처리 방식과 중단될 고객을 모두 보인다. */
function ApproveDescription({ a }: { a: Approval }) {
  const changes = approvalChanges(a);
  return (
    <>
      {label(a)} 요청을 승인할까요? 바로 반영돼요.
      {changes.length > 0 && (
        <span className="mt-2 block max-h-48 overflow-y-auto rounded-ctl bg-chip/60 px-3 py-2 text-sm" tabIndex={0} aria-label="바뀌는 내용">
          {changes.map((c) => (
            <span key={c} className="block break-words">
              {c}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

/** 일괄 승인 창에서 고객 수정·엑셀 올리기 요청마다 바뀌는 것을 모두 보인다(목록에서 잘린 것까지). 새 고객은 바뀌는 것이 아니라 뺀다. */
function BulkChanges({ targets }: { targets: readonly Approval[] }) {
  const withChanges = targets.filter((a) => a.type !== "customer_add").map((a) => ({ a, changes: approvalChanges(a) })).filter((x) => x.changes.length > 0);
  if (withChanges.length === 0) return null;
  return (
    <span className="mt-2 block max-h-64 overflow-y-auto rounded-ctl bg-chip/60 px-3 py-2 text-sm" tabIndex={0} aria-label="바뀌는 내용">
      {withChanges.map(({ a, changes }) => (
        <span key={a.id} className="mb-2 block last:mb-0">
          <span className="block font-semibold">{label(a)}</span>
          {changes.map((c) => (
            <span key={c} className="block break-words">
              {c}
            </span>
          ))}
        </span>
      ))}
    </span>
  );
}

/** 거부 확인 창의 사유 칸. 적지 않아도 거부할 수 있다. */
function RejectNote({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <>
      <label htmlFor="reject-note" className="block text-sm font-semibold">
        거부 사유 <span className="font-normal text-mut">(적지 않아도 돼요)</span>
      </label>
      <textarea
        id="reject-note"
        name="rejectNote"
        rows={2}
        maxLength={REJECT_NOTE_MAX}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby="reject-note-hint"
        className={inputClass(false, "mt-1.5 h-auto min-h-16 w-full py-2")}
      />
      <p id="reject-note-hint" className="mt-1 text-sm text-mut">
        요청한 사람이 내 정보 화면에서 봐요. <span className="num">{value.length}</span>/{REJECT_NOTE_MAX}자
      </p>
    </>
  );
}

const label = (a: Approval) => `${approvalTypeLabel(a.type)}(${approvalTarget(a)})`;

function Truncated({ text, title }: { text: string; title?: string }) {
  return (
    <span className="block max-w-64 truncate" title={title ?? text}>
      {text}
    </span>
  );
}

/**
 * 담당자가 보낸 승인 요청(예전 앱의 승인 요청 탭). 승인하면 바로 반영된다.
 * 거부할 때 사유를 적을 수 있고(고르지 않아도 됨), 요청한 사람이 내 정보에서 본다.
 * 처리한 요청도 지우지 않고 남겨 두어 상태를 바꿔 볼 수 있다.
 */
export function ApprovalsTab() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<ApprovalStatus>("pending");
  const list = useApprovals(status);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  /** 진행 중인 일. "3:approve"처럼 요청과 종류를, 한꺼번에 하는 일은 "bulk:approve"처럼. */
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  /** 거부 사유. 확인 창의 실행 함수가 누를 때의 값을 읽도록 ref에도 둔다. */
  const [note, setNote] = useState("");
  const noteRef = useRef("");
  const changeNote = (v: string) => {
    noteRef.current = v;
    setNote(v);
  };
  /** 같은 고객이 있어 다시 물을 요청. 첫 확인 창이 닫힌 뒤 따로 묻는다. */
  const duplicateOf = useRef<Approval | null>(null);
  const [dup, setDup] = useState<Approval | null>(null);
  const [dupOpen, setDupOpen] = useState(false);

  const pending = status === "pending";
  const rows = list.data ?? [];
  const picked = pending ? rows.filter((a) => selected.has(a.id)) : [];
  const allPicked = pending && rows.length > 0 && rows.every((a) => selected.has(a.id));

  const refresh = () => Promise.all([refreshAdmin(qc), refreshAfterProvisionChange(qc)]);
  const confirm = (a: Ask) => {
    changeNote("");
    setAsk(a);
    setAskOpen(true);
  };
  const focusStatus = () => document.getElementById("approval-status")?.focus();
  const unpick = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      n.delete(id);
      return n;
    });

  /** 일을 하고, 목록을 다시 받은 뒤에 버튼을 푼다. 실패하면 확인 창 안에 이유가 뜬다. */
  async function act(key: string, fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  function approve(a: Approval) {
    confirm({
      title: "승인 확인",
      description: <ApproveDescription a={a} />,
      confirmLabel: "승인",
      restoreFocus: focusStatus,
      run: () =>
        act(`${a.id}:approve`, async () => {
          try {
            await approveRequest(a.id);
          } catch (err) {
            if (!isDuplicate(err)) throw err;
            // 같은 고객이 있으면 이 창을 닫고 따로 묻는다.
            duplicateOf.current = a;
            return;
          }
          unpick(a.id);
          toastSuccess("승인했어요.");
        }),
    });
  }

  function reject(a: Approval) {
    confirm({
      title: "거부 확인",
      description: `${label(a)} 요청을 거부할까요? 거부한 요청은 반영되지 않아요.`,
      confirmLabel: "거부",
      destructive: true,
      fields: true,
      restoreFocus: focusStatus,
      run: () =>
        act(`${a.id}:reject`, async () => {
          await rejectRequest(a.id, noteRef.current.trim());
          unpick(a.id);
          toastSuccess("거부했어요.");
        }),
    });
  }

  function bulk(kind: "approve" | "reject") {
    const targets = picked;
    // 같은 창에서 다시 누르면 처리한 요청은 건너뛰고 이어 한다.
    const done = new Set<Approval>();
    const verb = kind === "approve" ? "승인" : "거부";
    confirm({
      title: `일괄 ${verb}`,
      description: (
        <>
          고른 {formatCount(targets.length)}건을 하나씩 {verb}해요. 처리하지 못한 요청이 나오면 거기서 멈춰요.
          {kind === "approve" && " 같은 고객이 있는 요청은 하나씩 승인하세요."}
          {kind === "approve" && <BulkChanges targets={targets} />}
        </>
      ),
      confirmLabel: `${formatCount(targets.length)}건 ${verb}`,
      destructive: kind === "reject",
      fields: kind === "reject",
      restoreFocus: focusStatus,
      run: () =>
        act(`bulk:${kind}`, async () => {
          // 일괄 거부는 고른 요청 모두에 같은 사유를 남긴다.
          const why = noteRef.current.trim();
          const n = await runEach(targets, (a) => (kind === "approve" ? approveRequest(a.id) : rejectRequest(a.id, why)), label, "건", done);
          toastSuccess(`${formatCount(n)}건을 ${verb}했어요.`);
          setSelected(new Set());
        }),
    });
  }

  const toggle = (id: number, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  const columns: ColumnDef<Approval>[] = [
    ...(pending
      ? [
          {
            id: "pick",
            enableSorting: false,
            meta: { className: "w-10" },
            header: () => (
              <input
                type="checkbox"
                aria-label="요청 모두 고르기"
                className="size-4 accent-pine"
                checked={allPicked}
                disabled={rows.length === 0}
                onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((a) => a.id)) : new Set())}
              />
            ),
            cell: ({ row }) => (
              <input
                type="checkbox"
                aria-label={`${label(row.original)} 고르기`}
                className="size-4 accent-pine"
                checked={selected.has(row.original.id)}
                onChange={(e) => toggle(row.original.id, e.target.checked)}
              />
            ),
          } satisfies ColumnDef<Approval>,
        ]
      : []),
    {
      id: "at",
      header: "요청 시각",
      accessorFn: (a) => a.requestedAt,
      cell: ({ row }) => <span className="num whitespace-nowrap">{formatDateTime(row.original.requestedAt)}</span>,
    },
    { id: "by", header: "요청자", accessorFn: requester, cell: ({ row }) => <Truncated text={requester(row.original)} /> },
    {
      id: "type",
      header: "유형",
      accessorFn: (a) => approvalTypeLabel(a.type),
      cell: ({ row }) => <Tag tone={approvalTone(row.original.type)}>{approvalTypeLabel(row.original.type)}</Tag>,
    },
    { id: "target", header: "대상", enableSorting: false, cell: ({ row }) => <Truncated text={approvalTarget(row.original)} /> },
    {
      id: "summary",
      header: "내용",
      enableSorting: false,
      cell: ({ row }) => <Truncated text={approvalSummary(row.original)} title={approvalChanges(row.original).join("\n") || undefined} />,
    },
    pending
      ? {
          id: "actions",
          enableSorting: false,
          header: () => <span className="sr-only">승인·거부</span>,
          meta: { align: "right" },
          cell: ({ row }) => {
            const a = row.original;
            return (
              <div className="flex justify-end gap-1">
                <Button
                  size="sm"
                  variant="primary"
                  pending={busy === `${a.id}:approve`}
                  disabled={busy !== null && busy !== `${a.id}:approve`}
                  onClick={() => approve(a)}
                  aria-label={`${label(a)} 승인`}
                >
                  승인
                </Button>
                <Button
                  size="sm"
                  pending={busy === `${a.id}:reject`}
                  disabled={busy !== null && busy !== `${a.id}:reject`}
                  onClick={() => reject(a)}
                  aria-label={`${label(a)} 거부`}
                >
                  거부
                </Button>
              </div>
            );
          },
        }
      : {
          id: "decided",
          header: "처리",
          accessorFn: (a) => a.decidedAt ?? "",
          cell: ({ row }) => {
            const a = row.original;
            return (
              <div className="flex items-center gap-2 whitespace-nowrap">
                <Tag tone={a.status === "approved" ? "green" : a.status === "rejected" ? "red" : "neutral"}>{APPROVAL_STATUS_LABEL[a.status]}</Tag>
                <span className="num text-sm text-mut">
                  {a.decidedByName ?? a.decidedBy ?? "-"} · {formatDateTime(a.decidedAt)}
                </span>
                {a.note && <Truncated text={`사유: ${a.note}`} />}
              </div>
            );
          },
        },
  ];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <label htmlFor="approval-status" className="text-sm font-semibold">
          상태
        </label>
        <select
          id="approval-status"
          className={selectClass()}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as ApprovalStatus);
            setSelected(new Set());
          }}
        >
          {(Object.keys(APPROVAL_STATUS_LABEL) as ApprovalStatus[]).map((s) => (
            <option key={s} value={s}>
              {APPROVAL_STATUS_LABEL[s]}
            </option>
          ))}
        </select>
        <Button size="sm" variant="quiet" pending={list.isFetching && !list.isPending} onClick={() => void list.refetch()}>
          새로 고침
        </Button>
        {picked.length > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <span className="font-semibold">
              <span className="num">{formatCount(picked.length)}</span>건 고름
            </span>
            <Button size="sm" variant="primary" pending={busy === "bulk:approve"} disabled={busy !== null && busy !== "bulk:approve"} onClick={() => bulk("approve")}>
              고른 요청 승인
            </Button>
            <Button size="sm" pending={busy === "bulk:reject"} disabled={busy !== null && busy !== "bulk:reject"} onClick={() => bulk("reject")}>
              고른 요청 거부
            </Button>
          </div>
        )}
      </div>
      {list.isError && !list.data ? (
        <LoadError what="승인 요청" onRetry={() => void list.refetch()} retrying={list.isFetching} />
      ) : (
      <DataTable
        label="승인 요청"
        columns={columns}
        data={rows}
        getRowId={(a) => String(a.id)}
        loading={list.isPending}
        refreshing={list.isFetching}
        pageResetKey={status}
        empty={pending ? "기다리는 승인 요청이 없어요." : `${APPROVAL_STATUS_LABEL[status]}된 요청이 없어요.`}
      />
      )}
      {!pending && <p className="mt-2 text-sm text-mut">최근 200건까지 보여요.</p>}
      {ask && (
        <ConfirmDialog
          open={askOpen}
          onOpenChange={(o) => {
            setAskOpen(o);
            const d = duplicateOf.current;
            if (!o && d) {
              duplicateOf.current = null;
              setTimeout(() => {
                setDup(d);
                setDupOpen(true);
              }, 0);
            }
          }}
          title={ask.title}
          description={ask.description}
          confirmLabel={ask.confirmLabel}
          destructive={ask.destructive}
          onConfirm={ask.run}
          restoreFocus={ask.restoreFocus}
        >
          {ask.fields && <RejectNote value={note} onChange={changeNote} />}
        </ConfirmDialog>
      )}
      {dup && (
        <ConfirmDialog
          open={dupOpen}
          onOpenChange={setDupOpen}
          title="같은 고객이 이미 있어요"
          description={`${label(dup)} 요청: 승인하면 ${approvalResultPerson(dup)} 고객이 되는데, 이름과 생년월일이 같은 고객이 이미 있어요. 다른 사람이 맞으면 그래도 승인하세요.`}
          confirmLabel="그래도 승인"
          restoreFocus={focusStatus}
          onConfirm={() =>
            act(`${dup.id}:approve`, async () => {
              await approveRequest(dup.id, true);
              unpick(dup.id);
              toastSuccess("승인했어요.");
            })
          }
        />
      )}
    </>
  );
}
