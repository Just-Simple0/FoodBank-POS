import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { approveRequest, isDuplicate, refreshAfterApproval, REJECT_NOTE_MAX, rejectRequest, type Approval, type BulkPreview } from "../../api/admin";
import { ApiError } from "../../api/client";
import { useCustomer, type ImportSummary } from "../../api/customers";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { inputClass } from "../../components/Field";
import { Note } from "../../components/Note";
import { Tag } from "../../components/Tag";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, formatPhone } from "../../lib/format";
import { usePressGuard } from "../../lib/pressGuard";
import { ApprovalTable, requester } from "./ApprovalPanel";
import { approvalChanges, approvalDiff, approvalEffect, approvalName, approvalResultPerson, approvalTone, approvalTypeLabel, approvalWho, bulkOf, isBulk } from "./labels";
import { runEach, stoppedText, toastFailed, WarnBox, Who } from "./ui";

/** 서버 문구가 이미 '무엇이 왜 안 됐고 어떻게 하라'까지 말하는 까닭. 앞에 다른 말을 붙이지 않는다. */
const WHOLE = new Set(["APPROVAL_DECIDED", "TARGET_GONE", "STALE", "MONTHLY_LIMIT", "LIFELOVE_REPEAT", "SWAP_CHANGED", "SWAP_NOT_POSSIBLE", "HANDLER_GONE"]);

type Ask =
  /** moved: 요청한 뒤 숫자가 달라져, 새 숫자로 다시 묻는다. */
  | { kind: "approve"; a: Approval; summary?: ImportSummary; /** 그 숫자의 중단될 고객. 숫자만 알면 없다. */ stop?: BulkPreview["stop"]; moved?: boolean }
  | { kind: "duplicate"; a: Approval; ids: number[]; summary?: ImportSummary }
  | { kind: "reject"; a: Approval }
  | { kind: "bulk-approve" | "bulk-reject"; list: Approval[] };

interface Options {
  /** 한 건이 처리됐을 때(목록을 새로 받기 전). 판을 다음 요청으로 옮기거나 닫는다. */
  onDecided: (a: Approval) => void;
  /** 여러 건을 하다 멈췄거나 끝났고 목록도 새로 받았을 때(창이 닫히기 바로 앞): 처리한 것과, 멈췄으면 고른 띠에 보일 까닭. */
  onBulk: (done: Approval[], stopped: string | null) => void;
  /** 창이 닫힌 뒤 초점을 둘 곳. from은 창을 열 때 초점이 있던 것. */
  focusBack: (from: HTMLElement | null) => void;
}

/** 승인·거부를 묻고 처리한다(AD-04~06). 결과는 위쪽 알림으로, 다시 물을 것(같은 고객, 달라진 숫자)은 창이 닫힌 뒤 이어서 묻는다. */
export function useApprovalDialogs({ onDecided, onBulk, focusBack }: Options) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  /** 거부 사유. 실행 함수가 누를 때의 값을 읽도록 ref에도 둔다. */
  const [note, setNote] = useState("");
  const noteRef = useRef("");
  const next = useRef<Ask | null>(null);
  const from = useRef<HTMLElement | null>(null);

  const changeNote = (v: string) => {
    noteRef.current = v;
    setNote(v);
  };
  const show = (a: Ask) => {
    changeNote("");
    setAsk(a);
    setOpen(true);
  };
  const start = (a: Ask) => {
    from.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    show(a);
  };

  const guarded = open && ask !== null && ask.kind !== "reject" && ask.kind !== "bulk-reject";
  usePressGuard(guarded, ask);

  /** fn이 돌려준 함수는 목록을 새로 받은 뒤에 부른다. 고른 표시와 띠가 창 뒤에서 먼저 풀려 버리지 않게. */
  async function act(fn: () => Promise<void | (() => void)>) {
    setBusy(true);
    let after: void | (() => void) = undefined;
    try {
      after = await fn();
    } finally {
      await refreshAfterApproval(qc);
      after?.();
      setBusy(false);
    }
  }

  const approve = (a: Approval, allowDuplicate: boolean, summary?: ImportSummary) =>
    act(async () => {
      try {
        await approveRequest(a.id, allowDuplicate, summary);
      } catch (err) {
        const details = err instanceof ApiError ? err.details : undefined;
        if (isDuplicate(err)) next.current = { kind: "duplicate", a, ids: Array.isArray(details?.customerIds) ? (details.customerIds as number[]) : [], summary };
        else if (err instanceof ApiError && err.code === "PREVIEW_STALE" && details?.summary)
          next.current = { kind: "approve", a, summary: details.summary as ImportSummary, stop: Array.isArray(details.stop) ? (details.stop as BulkPreview["stop"]) : undefined, moved: true };
        else toastFailed(err, "승인하지 못했어요.", err instanceof ApiError && WHOLE.has(err.code));
        return;
      }
      toastSuccess("승인했어요.");
      onDecided(a);
    });

  const reject = (a: Approval) =>
    act(async () => {
      try {
        await rejectRequest(a.id, noteRef.current.trim());
      } catch (err) {
        toastFailed(err, "거부하지 못했어요.", err instanceof ApiError && WHOLE.has(err.code));
        return;
      }
      toastSuccess("거부했어요.");
      onDecided(a);
    });

  const bulk = (kind: "bulk-approve" | "bulk-reject", list: Approval[]) =>
    act(async () => {
      const verb = kind === "bulk-approve" ? "승인" : "거부";
      const why = noteRef.current.trim();
      const { done, stopped } = await runEach(list, (a) => (kind === "bulk-approve" ? approveRequest(a.id) : rejectRequest(a.id, why)));
      if (stopped) toastError(null, done.length ? `${formatCount(done.length)}건 ${verb}하고 멈췄어요.` : `${verb}하지 못하고 멈췄어요.`);
      else toastSuccess(`${formatCount(done.length)}건 ${verb}했어요.`);
      return () => onBulk(done, stopped && stoppedText(done.length, "건", approvalWho(stopped.item).name, stopped.why));
    });

  const common = {
    open,
    onOpenChange: setOpen,
    restoreFocus: () => {
      const n = next.current;
      next.current = null;
      if (n) show(n);
      else focusBack(from.current);
    },
  };

  let dialog: ReactNode = null;
  if (ask?.kind === "approve") {
    const { a, moved } = ask;
    const b = isBulk(a) ? bulkOf(a) : null;
    const s = ask.summary ?? b?.summary;
    const stop = Number(s?.stop) || 0;
    dialog = (
      <ConfirmDialog
        {...common}
        wide
        // 숫자가 달라져 다시 묻는 창은 읽고 누르게 취소부터.
        initialFocus={moved ? "cancel" : "confirm"}
        title={`${b ? "고객 엑셀 올리기" : approvalName(a)} 요청을 승인할까요?`}
        description={
          <span className="keep-lines">
            {moved && "요청한 뒤 고객 정보가 바뀌어 숫자가 달라졌어요. 새 숫자로 다시 확인해 주세요.\n"}
            {b ? `승인하면 새 고객 ${formatCount(Number(s?.new) || 0)}명을 더하고 ${formatCount(Number(s?.update) || 0)}명을 고쳐요.` : approvalEffect(a)}
          </span>
        }
        confirmLabel={stop > 0 ? `승인하고 ${formatCount(stop)}명 중단` : "승인"}
        onConfirm={() => approve(a, false, ask.summary)}
      >
        {b ? (
          <div className="flex flex-col gap-2.5">
            <BulkFile a={a} />
            {stop > 0 && <StopWarning n={stop} names={ask.summary ? (ask.stop ?? []) : (b.stop ?? [])} />}
          </div>
        ) : (
          <ApprovalTable a={a} />
        )}
      </ConfirmDialog>
    );
  } else if (ask?.kind === "duplicate") {
    const { a, ids, summary } = ask;
    dialog = (
      <ConfirmDialog
        {...common}
        wide
        title="같은 고객이 이미 있어요"
        description={
          <span className="keep-lines">
            {`${approvalName(a)} 요청과 이름 · 생년월일이 같은 고객이 이미 있어요. 승인하면 ${approvalResultPerson(a)} 고객이 하나 더 생겨요.\n다른 사람이 맞으면 그래도 승인하세요.`}
          </span>
        }
        confirmLabel="그래도 승인"
        onConfirm={() => approve(a, true, summary)}
      >
        {ids.length > 0 && (
          <div className="flex flex-col gap-2">
            {ids.map((id) => (
              <SameCustomer key={id} id={id} />
            ))}
          </div>
        )}
      </ConfirmDialog>
    );
  } else if (ask?.kind === "reject") {
    const { a } = ask;
    dialog = (
      <ConfirmDialog
        {...common}
        wide
        destructive
        submitKey
        initialFocus="content"
        title={`${isBulk(a) ? "고객 엑셀 올리기" : approvalName(a)} 요청을 거부할까요?`}
        description={`거부한 요청은 반영되지 않아요.${a.savedNote !== undefined ? " 같이 고친 비고는 이미 저장돼 있어서 그대로예요." : ""}`}
        confirmLabel="거부"
        onConfirm={() => reject(a)}
      >
        <div className="flex flex-col gap-3.5">
          {isBulk(a) && <BulkFile a={a} />}
          <RejectNote value={note} onChange={changeNote} />
        </div>
      </ConfirmDialog>
    );
  } else if (ask) {
    const { kind, list } = ask;
    const n = formatCount(list.length);
    const approving = kind === "bulk-approve";
    dialog = (
      <ConfirmDialog
        {...common}
        wide
        destructive={!approving}
        submitKey={!approving}
        initialFocus={approving ? "confirm" : "content"}
        title={`고른 ${n}건을 ${approving ? "승인" : "거부"}할까요?`}
        description={
          <span className="keep-lines">
            {approving
              ? "하나씩 승인해요. 처리하지 못한 요청이 나오면 거기서 멈춰요. \n같은 고객이 든 요청은 하나씩 승인하세요."
              : `거부한 요청은 반영되지 않아요. 적은 사유는 ${n}건 모두에 남아요.`}
          </span>
        }
        confirmLabel={`${n}건 ${approving ? "승인" : "거부"}`}
        onConfirm={() => bulk(kind, list)}
      >
        {approving ? (
          <div className="flex flex-col gap-3">
            <BulkList list={list} />
            {list.some(isDelete) && <Note tone="red">지우는 요청이 {formatCount(list.filter(isDelete).length)}건 들어 있어요. 지운 것은 되돌릴 수 없어요.</Note>}
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            <BulkList list={list} brief />
            <RejectNote value={note} onChange={changeNote} />
          </div>
        )}
      </ConfirmDialog>
    );
  }

  return {
    busy,
    dialog,
    /** seen: 판에 이미 보인 엑셀 미리 보기. 그 숫자와 이름으로 묻고 그대로 승인한다. */
    askApprove: (a: Approval, seen?: BulkPreview) => start({ kind: "approve", a, summary: seen?.summary, stop: seen?.stop }),
    askReject: (a: Approval) => start({ kind: "reject", a }),
    askBulk: (kind: "bulk-approve" | "bulk-reject", list: Approval[]) => start({ kind, list }),
  };
}

/** 엑셀 올리기: 누가 올린 어느 파일인지. */
function BulkFile({ a }: { a: Approval }) {
  const who = approvalWho(a);
  return <Who name={who.name} translate={!bulkOf(a).fileName} meta={[who.meta, `${requester(a)} 요청`].filter(Boolean).join(" · ")} />;
}

function StopWarning({ n, names }: { n: number; names: readonly { name: string }[] }) {
  return (
    <div className="flex flex-col gap-2.5">
      <WarnBox>
        명단에 없는 지원 고객 <b>{formatCount(n)}명</b>이 중단으로 바뀌어요.{" \n"}중단된 고객은 담당자 화면과 창구 찾기에서 빠져요.
      </WarnBox>
      {names.length > 0 && (
        <p tabIndex={0} aria-label="중단될 고객" className="max-h-24 overflow-y-auto text-[13.5px] text-mut">
          {names.map((x) => x.name).join(", ")}
        </p>
      )}
    </div>
  );
}

/** 이름·생년월일이 같은, 이미 있는 고객. */
function SameCustomer({ id }: { id: number }) {
  const navigate = useNavigate();
  const { data: c } = useCustomer(id);
  return (
    <div className="flex items-center justify-between gap-3 rounded-ctl bg-surface2 px-3.5 py-2.5">
      <div className="flex min-w-0 flex-col gap-0.5">
        <b className="text-[16px] text-forest">{c?.name ?? "불러오는 중…"}</b>
        {c && (
          <span className="num text-[14px] text-mut">
            {[c.gender, c.birth && formatDay(c.birth), c.status].filter(Boolean).join(" · ")}
            <br />
            {[c.region1, c.phonePrimary && formatPhone(c.phonePrimary)].filter(Boolean).join(" · ")}
          </span>
        )}
      </div>
      <Button size="sm" onClick={() => void navigate(`/customers/${id}`)}>
        있는 고객 열기
      </Button>
    </div>
  );
}

/** 지우는 요청(승인하면 되돌릴 수 없다). 생명사랑 표시를 떼는 것은 다시 붙일 수 있어 세지 않는다. */
const isDelete = (a: Approval) => ["customer_delete", "product_delete", "provision_delete"].includes(a.type);

/** 고른 요청 나열. 고객 수정·엑셀 올리기는 바뀌는 것까지(표에서 잘린 것도 보고 승인하게). brief면 유형과 이름만(거부). */
function BulkList({ list, brief = false }: { list: readonly Approval[]; brief?: boolean }) {
  return (
    <ul tabIndex={0} aria-label="고른 요청" className={cn("flex flex-col gap-2 overflow-y-auto", brief ? "max-h-40" : "max-h-72")}>
      {list.map((a) => {
        const lines = brief ? [] : isBulk(a) || a.type === "customer_add" ? approvalChanges(a) : approvalDiff(a).map((d) => `${d.label}: ${d.from} → ${d.to}`);
        return (
          <li key={a.id}>
            <span className="flex items-center gap-2">
              <Tag tone={approvalTone(a.type)}>{approvalTypeLabel(a.type)}</Tag>
              <span className="min-w-0 truncate">{approvalWho(a).name}</span>
              <span className="shrink-0 text-[13px] text-mut">{requester(a)} 요청</span>
            </span>
            {lines.map((l) => (
              <span key={l} className="block pl-1 text-[13.5px] break-words text-mut">
                {l}
              </span>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** 거부 창의 사유 칸. 적지 않아도 거부할 수 있다. */
function RejectNote({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="reject-note" className="text-[13.5px] font-bold text-ink">
        거부 사유 <span className="text-[12.5px] font-medium text-mut">비워도 돼요</span>
      </label>
      <textarea
        id="reject-note"
        name="rejectNote"
        rows={3}
        maxLength={REJECT_NOTE_MAX}
        autoComplete="off"
        placeholder="왜 거부하는지 적으면 요청한 사람이 내 정보에서 봐요…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby="reject-note-hint"
        className={inputClass(false, "h-auto min-h-20 resize-y py-2.5")}
      />
      <p id="reject-note-hint" className="text-[12.5px] text-mut">
        요청한 사람이 내 정보의 ‘내 요청’에서 봐요.{" "}
        <span className={cn("num", value.length >= REJECT_NOTE_MAX && "font-bold text-red")}>
          {formatCount(value.length)}/{REJECT_NOTE_MAX}자
        </span>
      </p>
    </div>
  );
}
