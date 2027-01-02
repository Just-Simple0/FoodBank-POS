import { useRef, type ReactNode, type RefObject } from "react";
import type { Approval } from "../../api/admin";
import { useCustomer } from "../../api/customers";
import { Button } from "../../components/Button";
import { SidePanel } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDay, formatPhone } from "../../lib/format";
import { APPROVAL_STATUS_LABEL, approvalTypeLabel, closedByMove, itemsBrief, swapOf } from "../admin/labels";
import {
  addedRows,
  askedText,
  changeRows,
  decidedText,
  HIDDEN_CUSTOMER,
  noteWasSaved,
  otherLines,
  requestTarget,
  shortWhen,
  uploadRows,
} from "./requestText";
import { useChangeEffect } from "../../lib/useChangeEffect";

export const STATUS_TONE = { pending: "yellow", approved: "green", rejected: "red", cancelled: "neutral" } as const;

function Block({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[13px] font-bold text-mut">{label}</h3>
      {children}
    </section>
  );
}
const Hint = ({ children }: { children: ReactNode }) => <p className="keep-lines text-[12.5px] leading-normal text-mut">{children}</p>;
const None = () => <span className="text-mut">없음</span>;

/** 칸마다 한 줄(칸 · 요청할 때 값 · 요청한 값, 또는 칸 · 요청한 값). */
function Rows({ heads, rows }: { heads: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    <div className="overflow-hidden rounded-note ring-1 ring-line">
      <table className="w-full text-[14.5px]">
        <thead>
          <tr className="text-left text-[13px] text-mut [&>th]:h-[34px] [&>th]:bg-surface2 [&>th]:px-4 [&>th]:font-bold">
            {heads.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, ...values]) => (
            <tr key={label}>
              <th scope="row" className="border-t border-line2 px-4 py-[9px] text-left align-top text-[13.5px] font-normal whitespace-nowrap text-mut">
                {label}
              </th>
              {values.map((v, i) => (
                <td key={i} className={cn("num border-t border-line2 px-4 py-[9px] align-top break-words whitespace-pre-line", values.length > 1 && i === values.length - 1 && "font-bold")}>
                  {v || <None />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Result({ a }: { a: Approval }) {
  const when = decidedText(a, shortWhen);
  // 꼬리표보다 한 단계 옅은 바탕(같은 색이면 꼬리표가 묻힌다).
  const box = { approved: "bg-mint2", rejected: "bg-redbg2", cancelled: "bg-surface2" };
  const text = {
    // 꼬리표가 곧 할 말이라 글과 바탕을 두지 않는다.
    pending: null,
    approved: `${when}에 승인해서 반영됐어요.`,
    rejected: `${when}에 거부했어요.`,
    cancelled: closedByMove(a) ? a.note : when,
  }[a.status];
  return (
    // 판을 연 채로 책임자가 처리하면 바뀐 결과를 읽어 준다.
    <div role="status" className="flex flex-col gap-2">
      <div className={cn("flex items-center gap-2.5 text-[14.5px]", a.status !== "pending" && `rounded-ctl px-3.5 py-[11px] ${box[a.status]}`)}>
        <Tag tone={STATUS_TONE[a.status]}>{APPROVAL_STATUS_LABEL[a.status]}</Tag>
        {text && <span className="num min-w-0">{text}</span>}
      </div>
      {a.status === "rejected" && (
        <div className="flex flex-col gap-1 rounded-ctl px-3.5 py-3 text-[15px] leading-normal text-ink2 shadow-[inset_0_0_0_1.5px_var(--redline)]">
          <b className="text-[12.5px] text-red">거부 사유</b>
          {a.note ? <span className="break-words whitespace-pre-line">{a.note}</span> : <span className="text-mut">사유를 적지 않았어요.</span>}
        </div>
      )}
    </div>
  );
}

function Target({ a }: { a: Approval }) {
  const isCustomer = a.type === "customer_update" || a.type === "customer_delete";
  // 성별·전화번호는 요청에 없어 지금 고객 정보에서 읽는다. 볼 수 없는 고객이면 서버가 이름(target)부터 주지 않으니 묻지 않는다.
  const customer = useCustomer(isCustomer && a.target ? a.targetId : null).data;
  const t = requestTarget(a);
  let meta: string = t.meta;
  if (isCustomer && a.target) {
    if (customer) meta = [customer.gender, customer.birth && formatDay(customer.birth), customer.phonePrimary && formatPhone(customer.phonePrimary)].filter(Boolean).join(" · ");
  } else if (isCustomer) {
    // 지우기 요청이면 요청할 때의 이름은 남아 있다.
    meta = a.targetHidden ? `${HIDDEN_CUSTOMER}이에요` : "지금은 없는 고객이에요";
  } else if (a.type === "customer_add") meta = "새 고객";
  else if (a.type === "customer_bulk_upload") meta = `올린 줄 ${t.meta}`;
  return (
    <div className="num flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14.5px]">
      {t.name !== null && <b className="text-[16px] text-forest">{t.name}</b>}
      <span className="text-mut">{meta}</span>
    </div>
  );
}

function Asked({ a }: { a: Approval }) {
  const asked = askedText(a);
  if (asked) return <p className="num rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14.5px] text-ink2">{asked}</p>;
  const changes = changeRows(a);
  const swap = swapOf(a);
  if (changes.length)
    return (
      <>
        {/* 요청에 적어 둔 값이라, 그사이 고객이 고쳐졌으면 지금 값과 다를 수 있다. */}
        <Rows heads={["칸", "요청할 때 값", "요청한 값"]} rows={changes} />
        {swap && (
          <Hint>{`맞바꿀 제공은 ${shortWhen(swap.providedAt)} 제공(${itemsBrief(swap.items)})이에요. \n제공일시와 받은 것은 두 제공 모두 그대로예요.`}</Hint>
        )}
        {noteWasSaved(a) && (
          <>
            <p className="num flex items-baseline gap-2.5 rounded-ctl bg-surface2 px-3.5 py-[9px] text-[14px] text-ink2">
              <span className="shrink-0 text-[12.5px] font-bold text-mut">비고</span>
              승인 없이 바로 저장했어요 · {shortWhen(a.requestedAt)}
            </p>
            <Hint>같이 고친 비고는 요청에 들어가지 않아요. 이 요청을 취소해도 비고는 그대로예요.</Hint>
          </>
        )}
      </>
    );
  if (a.type === "customer_add") return <Rows heads={["칸", "요청한 값"]} rows={addedRows(a)} />;
  if (a.type === "customer_bulk_upload")
    return (
      <>
        <Rows heads={["항목", "요청한 값"]} rows={uploadRows(a)} />
        {(a.status === "rejected" || a.status === "cancelled") && <Hint>다시 올리려면 고객 탭의 ‘엑셀 올리기’를 써요.</Hint>}
      </>
    );
  return (
    <ul className="num flex flex-col gap-1 rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14.5px] text-ink2">
      {otherLines(a).map((l, i) => (
        <li key={i}>{l}</li>
      ))}
    </ul>
  );
}

const CLOSE_ID = "request-panel-close";
/** 판에서 처음 초점을 둘 곳. */
export const requestPanelStart = () => document.getElementById(CLOSE_ID);

/** 요청 자세히 보기(ME-02): 결과 → 대상 → 요청한 것. 판에서는 아무것도 고치지 않고, 대기 중이면 취소만 할 수 있다. */
export function RequestPanel({ approval: a, onClose, onCancel, takeFocus }: { approval: Approval; onClose: () => void; onCancel: () => void; takeFocus: RefObject<boolean> }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const pending = a.status === "pending";
  // 책임자가 처리해 '요청 취소'가 사라지면, 거기 있던 초점을 닫기로 옮긴다.
  useChangeEffect(() => {
    if (!pending && document.activeElement === document.body) closeRef.current?.focus();
  }, [pending]);
  return (
    <SidePanel
      title={`${approvalTypeLabel(a.type)} 요청`}
      description={<span className="num">보낸 때 {formatDateTime(a.requestedAt)}</span>}
      onClose={onClose}
      initialFocus={() => (takeFocus.current ? closeRef.current : (document.activeElement as HTMLElement | null))}
      footer={
        <>
          {pending ? (
            <Button size="sm" variant="danger-soft" keys={["Delete"]} onClick={onCancel}>
              요청 취소
            </Button>
          ) : (
            <span />
          )}
          <Button ref={closeRef} id={CLOSE_ID} keys={["Esc"]} onClick={onClose}>
            닫기
          </Button>
        </>
      }
    >
      <Block label="결과">
        <Result a={a} />
      </Block>
      <Block label="대상">
        <Target a={a} />
      </Block>
      <Block label="요청한 것">
        <Asked a={a} />
      </Block>
    </SidePanel>
  );
}
