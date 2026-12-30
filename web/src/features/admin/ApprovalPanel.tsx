import { useState, type ReactNode, type RefObject } from "react";
import { useNavigate } from "react-router";
import type { Approval, BulkPreview } from "../../api/admin";
import { ApiError } from "../../api/client";
import { IMPORT_MODE_TITLE, useCustomer } from "../../api/customers";
import { handlerOf } from "../../api/stats";
import { Button } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { ErrorBox } from "../../components/ErrorBox";
import { Note } from "../../components/Note";
import { Segmented } from "../../components/Segmented";
import { SidePanel } from "../../components/SidePanel";
import { RollingNumber } from "../../components/RollingNumber";
import { cn } from "../../lib/cn";
import { formatCount, formatDateTime, formatDay } from "../../lib/format";
import { josa } from "../../lib/josa";
import { formatPoints } from "../../lib/points";
import {
  addedQuarter,
  approvalChanges,
  approvalDiff,
  approvalTarget,
  approvalTypeLabel,
  approvalWho,
  bulkOf,
  closedByMove,
  customerAddRows,
  fieldLabel,
  itemsBrief,
  swapOf,
  shortWhen,
} from "./labels";
import { Block, Hint, Memo, Skeleton, SmallTable, Who } from "./ui";

export const requester = (a: Approval) => a.requestedByName ?? a.requestedBy;

interface Props {
  /** 받는 중이면 undefined(목록에도 없던 요청). */
  approval: Approval | undefined;
  preview: BulkPreview | undefined;
  /** 줄 미리 보기까지 새로 받았는지. */
  loaded: boolean;
  error: unknown;
  retrying: boolean;
  onRetry: () => void;
  onClose: () => void;
  onApprove: (a: Approval) => void;
  onReject: (a: Approval) => void;
  /** 처리하는 중(단추를 막는다). */
  busy: boolean;
  /** false면 열 때 초점을 가져오지 않는다(↑↓로 목록을 넘겨 보는 중). */
  takeFocus: RefObject<boolean>;
}

/** 요청 자세히 보기(AD-02·AD-03): 대상 → 바뀌는 것 → 같이 저장된 것 순서. 그사이 처리됐으면 위에 알리고 단추를 뺀다. */
export function ApprovalPanel({ approval: a, preview, loaded, error, retrying, onRetry, onClose, onApprove, onReject, busy, takeFocus }: Props) {
  const initialFocus = () => (takeFocus.current ? panelStart() : (document.activeElement as HTMLElement | null));
  if (!a)
    return (
      <SidePanel key="loading" title="승인 요청" onClose={onClose} initialFocus={() => (takeFocus.current ? null : (document.activeElement as HTMLElement | null))}>
        {error ? (
          <ErrorBox title="요청을 불러오지 못했어요" onRetry={onRetry} retrying={retrying}>
            {error instanceof ApiError && error.status >= 400 && error.status < 500 ? error.message : undefined}
          </ErrorBox>
        ) : (
          <Skeleton rows={5} />
        )}
      </SidePanel>
    );

  const pending = a.status === "pending";
  const blocked = a.targetGone === true;
  return (
    <SidePanel
      key="ready"
      title={`${approvalTypeLabel(a.type)} 요청`}
      description={
        <span className="num">
          {requester(a)} · {formatDateTime(a.requestedAt)}
          {a.fromDevice && ` · ${a.fromDevice}에서`}
        </span>
      }
      onClose={onClose}
      onSubmit={pending && !blocked ? () => !busy && onApprove(a) : undefined}
      initialFocus={initialFocus}
      top={!pending && <Decided a={a} />}
      footer={
        <>
          <Button id={CLOSE_ID} keys={["Esc"]} onClick={onClose}>
            닫기
          </Button>
          {pending && (
            <span className="flex items-center gap-2.5">
              <Button variant="danger-soft" disabled={busy} onClick={() => onReject(a)}>
                거부
              </Button>
              <Button id={PRIMARY_ID} type="submit" variant="primary" keys={["Ctrl", "Enter"]} disabled={busy || blocked}>
                승인
              </Button>
            </span>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-7">
        <Body a={a} preview={preview} loaded={loaded} error={error} onRetry={onRetry} retrying={retrying} />
      </div>
    </SidePanel>
  );
}

const PRIMARY_ID = "approval-panel-approve";
const CLOSE_ID = "approval-panel-close";
/**
 * 판에서 처음 초점을 둘 곳. 승인할 수 있는 요청이면 단추가 아니라 판 자체다: 「승인」에 두면 줄에서 이어 누른 Enter가 창을 열고
 * 승인까지 한다. 승인은 Ctrl+Enter나 단추로만. 처리된 요청이면 닫기.
 */
export function panelStart(): HTMLElement | null {
  return document.getElementById(PRIMARY_ID) ? document.querySelector<HTMLElement>("aside.side-panel") : document.getElementById(CLOSE_ID);
}

/** 처리된 요청: 누가 언제 어떻게 했는지. 거부면 사유까지. */
function Decided({ a }: { a: Approval }) {
  const when = shortWhen(a.decidedAt);
  const by = a.decidedByName ?? a.decidedBy ?? "책임자";
  if (closedByMove(a)) return <Note role="status">{a.note}</Note>;
  if (a.status === "cancelled") return <Note role="status">{`${josa(requester(a), "이/가")} ${a.decidedAt ? `${when}에 ` : ""}요청을 취소했어요.`}</Note>;
  return (
    <Note role="status">
      {`${josa(by, "이/가")} ${when}에 ${a.status === "approved" ? "승인했어요." : "거부했어요."}`}
      {a.status === "rejected" && (a.note ? ` \n사유: ${a.note}` : " \n사유를 적지 않았어요.")}
    </Note>
  );
}

function Body({ a, preview, loaded, error, onRetry, retrying }: Pick<Props, "preview" | "loaded" | "error" | "onRetry" | "retrying"> & { a: Approval }) {
  const pending = a.status === "pending";
  const p = (a.payload ?? {}) as Record<string, unknown>;
  const goneNote = a.targetGone && pending && <Hint>대상이 없어 승인할 수 없어요. 거부해 주세요.</Hint>;
  switch (a.type) {
    case "customer_add":
      return (
        <>
          <Block label="대상">
            <Who name={approvalWho(a).name} meta="새 고객" />
            {a.batch && (
              <>
                <div className="flex flex-wrap items-center gap-2 text-[14px]">
                  <span className="text-mut">함께 보낸 {formatCount(a.batch.length)}명</span>
                  {a.batch.map((b) => (
                    <span
                      key={b.id}
                      aria-current={b.id === a.id ? "true" : undefined}
                      className={cn("rounded-ctl-sm px-2.5 py-1", b.id === a.id ? "bg-mint font-bold text-forest" : "bg-surface2", b.status !== "pending" && b.id !== a.id && "text-mut")}
                    >
                      {b.name ?? "이름 없음"}
                      {b.status !== "pending" && b.id !== a.id && " · 처리됨"}
                    </span>
                  ))}
                </div>
                {pending && <Hint>한 명씩 승인하거나 거부해요. 이 사람을 처리해도 나머지는 그대로 남아요.</Hint>}
              </>
            )}
          </Block>
          <Block label="적은 칸">
            <ApprovalTable a={a} />
          </Block>
        </>
      );
    case "customer_update":
      return (
        <>
          <Block label="대상">
            <CustomerTarget a={a} />
            {goneNote}
          </Block>
          <Block label="바뀌는 것">
            <ApprovalTable a={a} />
            {pending && <Hint>승인하면 이 칸만 바뀌어요.</Hint>}
            {pending && stopsCustomer(a) && <Hint>{`상태를 ${josa(stopsCustomer(a)!, "(으)로")} 바꾸면 담당자 화면과 창구 찾기에서 이 고객이 빠져요.`}</Hint>}
          </Block>
          {a.savedNote !== undefined && (
            <Block label="같이 고친 비고">
              <Memo label="이미 저장">{a.savedNote || "비고를 비웠어요."}</Memo>
              <Hint>{`담당자가 고친 비고는 승인 없이 바로 저장돼요(${shortWhen(a.requestedAt)} ${requester(a)}). \n거부해도 비고는 그대로예요. 다시 고치려면 고객 탭에서 고쳐요.`}</Hint>
            </Block>
          )}
          {pending && ["status", "userType", "category"].some((k) => k in (a.changes ?? {})) && (
            <Note>{`요청한 ${josa(requester(a), "은/는")} 상태 · 이용자구분 · 이용자분류도 적어서 보낼 수 있어요. \n승인하면 적은 그대로 반영돼요.`}</Note>
          )}
        </>
      );
    case "customer_delete":
      return (
        <>
          <Block label="대상">
            <CustomerTarget a={a} />
            {goneNote}
          </Block>
          <Block label="지우는 것">
            <Memo label="지우기">{"고객 정보가 사라져요. \n이 고객의 제공 내역은 이름 · 생년월일만 남은 채 그대로 있어요."}</Memo>
          </Block>
        </>
      );
    case "product_delete": {
      const who = approvalWho(a);
      return (
        <>
          <Block label="대상">
            <Who name={who.name} meta={[who.meta, p.barcode ? `바코드 ${String(p.barcode)}` : "바코드 없음"].filter(Boolean).join(" · ")} />
            {a.targetGone && pending && <Gone>지금은 없는 상품이에요</Gone>}
            {goneNote}
          </Block>
          <Block label="지우는 것">
            <Memo label="지우기">창구에서 더 찍을 수 없어요. 이미 제공한 기록에는 상품 이름이 그대로 남아요.</Memo>
            {pending && <Hint>요청한 뒤에 상품이 고쳐졌거나 이미 지워졌으면 승인할 때 막혀요.</Hint>}
          </Block>
        </>
      );
    }
    case "provision_update":
    case "provision_delete":
    case "lifelove_add":
    case "lifelove_delete": {
      const who = approvalWho(a);
      const pr = a.provision;
      const swap = swapOf(a);
      const repeatSeen = (p.confirm as { lifeloveRepeat?: boolean } | undefined)?.lifeloveRepeat === true;
      // 이 제공은 남아 있으면 없어진 것은 맞바꿀 상대 제공이다.
      const swapGone = swap !== null && a.targetGone === true && pending && !!pr;
      return (
        <>
          <Block label="대상">
            <Who
              name={who.name}
              meta={[who.meta, pr && `처리 ${handlerOf(pr) ?? "없음"}`, pr && itemsBrief(pr.items), pr && `${formatPoints(Number(pr.total))}점`].filter(Boolean).join(" · ")}
            />
            {a.targetGone && pending && !swapGone && <Gone>지금은 없는 제공 내역이에요</Gone>}
            {!swapGone && goneNote}
          </Block>
          {a.type === "provision_update" ? (
            <Block label="바뀌는 것">
              <ApprovalTable a={a} />
              {swap && (
                <Memo label="맞바꿀 제공">{`${shortWhen(swap.providedAt)} 제공 · ${itemsBrief(swap.items)} · ${formatPoints(swap.total)}점`}</Memo>
              )}
              {swapGone && (
                <>
                  <Gone>맞바꿀 제공이 지금은 없어요</Gone>
                  {goneNote}
                </>
              )}
              <Hint>{swap ? "같은 달 두 제공의 고객과 방문 기록만 서로 바꿔요. 제공일시와 받은 것은 그대로예요." : "제공 내역은 고객과 처리자만 고칠 수 있어요. 받은 것은 그대로예요."}</Hint>
              {repeatSeen && (
                <Note tone="yellow">{swap ? "두 고객 중 한 분이" : "새 고객이"} 이 제공의 분기에 이미 생명사랑을 받은 것을, 요청한 사람이 확인하고 보냈어요.</Note>
              )}
            </Block>
          ) : a.type === "lifelove_add" ? (
            <Block label="바뀌는 것">
              <Memo label="생명사랑">{`${addedQuarter(a)} 생명사랑으로 표시해요. \n제공일시와 받은 것은 그대로예요.`}</Memo>
              {repeatSeen && <Note tone="yellow">이 고객이 이 제공의 분기에 이미 생명사랑을 받은 것을, 요청한 사람이 확인하고 보냈어요.</Note>}
            </Block>
          ) : (
            <Block label="지우는 것">
              <Memo label="지우기">
                {a.type === "lifelove_delete"
                  ? "생명사랑 표시만 떼고 제공 내역은 그대로 남아요."
                  : "제공 내역이 사라져요. \n그날 이 고객의 다른 제공이 없으면 방문 기록도 함께 지워져요."}
              </Memo>
            </Block>
          )}
        </>
      );
    }
    case "customer_bulk_upload":
      return <BulkBody a={a} preview={preview} loaded={loaded} error={error} onRetry={onRetry} retrying={retrying} />;
    default:
      // 예전 앱에서 옮겨 온 요청: 그때 내용을 글자 그대로.
      return (
        <>
          <Block label="대상">
            <Who name={approvalTarget(a)} />
          </Block>
          {approvalChanges(a).length > 0 && (
            <Block label="바뀌는 것">
              <ApprovalTable a={a} />
            </Block>
          )}
        </>
      );
  }
}

const Gone = ({ children }: { children: string }) => <p className="text-[14px] font-semibold text-mut">{children}</p>;

/** 지원이던 고객의 상태를 다른 것으로 바꾸는 요청이면 그 상태. */
function stopsCustomer(a: Approval): string | null {
  const to = a.changes?.status?.to;
  return typeof to === "string" && to !== "지원" ? to : null;
}

/** 고객 요청의 대상: 지금 고객의 정보와 「고객 열기」. 이미 지워졌으면 회색 글. */
function CustomerTarget({ a }: { a: Approval }) {
  const navigate = useNavigate();
  const gone = a.targetGone === true || !a.target;
  const customer = useCustomer(gone ? null : a.targetId);
  const who = approvalWho(a);
  if (gone)
    return (
      <>
        <Who name={who.name} />
        <Gone>지금은 없는 고객이에요</Gone>
      </>
    );
  const c = customer.data;
  return (
    <Who
      name={who.name}
      meta={[c?.gender, who.meta, c?.status, c?.region1].filter(Boolean).join(" · ")}
      action={
        <Button size="sm" onClick={() => void navigate(`/customers/${a.targetId}`)}>
          고객 열기
        </Button>
      }
    />
  );
}

/** 요청의 내용을 표로: 고치기는 칸 · 지금 값 · 요청한 값, 등록은 적은 칸. 판과 승인 창이 같이 쓴다. 보일 것이 없으면 그리지 않는다. */
export function ApprovalTable({ a }: { a: Approval }) {
  if (a.type === "customer_add")
    return (
      <SmallTable
        label="적은 칸"
        heads={["칸", "요청한 값"]}
        rows={customerAddRows(a).map((r) => ({ key: r.label, cells: [r.label, r.value || <span className="text-mut">없음</span>] }))}
      />
    );
  const diff = approvalDiff(a);
  if (diff.length === 0) return null;
  return <SmallTable label="바뀌는 내용" heads={["칸", "요청할 때 값", "요청한 값"]} boldLast rows={diff.map((d) => ({ key: d.key, cells: [d.label, d.from, d.to] }))} />;
}

// ── 엑셀 올리기(AD-03) ──

function Count({ n, label, danger = false }: { n: number; label: string; danger?: boolean }) {
  return (
    <div className={cn("flex flex-col rounded-ctl px-3.5 py-2.5 text-[13.5px] text-mut", danger ? "bg-redbg2" : "bg-surface2")}>
      <b className={cn("num relative text-[24px] leading-tight", danger ? "text-red" : n === 0 ? "text-mut2" : "text-forest")}>
        <RollingNumber value={n} />
      </b>
      {label}
    </div>
  );
}

type PreviewTab = "stop" | "added" | "updated";

function BulkBody({ a, preview, loaded, error, onRetry, retrying }: Pick<Props, "preview" | "loaded" | "error" | "onRetry" | "retrying"> & { a: Approval }) {
  const b = bulkOf(a);
  const s = preview?.summary ?? b.summary;
  const pending = a.status === "pending";
  const moved = !!preview && !!b.summary && preview.summary.digest !== b.summary.digest;
  const n = (k: "total" | "error" | "new" | "update" | "stop") => Number(s?.[k]) || 0;
  return (
    <>
      <Block label="파일">
        <Who
          name={b.fileName ?? "올린 명단"}
          translate={!b.fileName}
          meta={`올린 줄 ${formatCount(n("total") || Number(b.rowCount) || 0)}명 · ${n("error") > 0 ? `오류 줄 ${formatCount(n("error"))}개는 빠져요` : "오류 줄 없음"}`}
        />
      </Block>
      <Block label="고른 상태 처리 방식">
        <Memo label="방식">{b.mode ? IMPORT_MODE_TITLE[b.mode] : "알 수 없음"}</Memo>
      </Block>
      <Block label="반영되는 것">
        <div className="grid grid-cols-3 gap-2.5">
          <Count n={n("new")} label="새 고객" />
          <Count n={n("update")} label="고칠 고객" />
          <Count n={n("stop")} label="중단될 고객" danger={n("stop") > 0} />
        </div>
        {moved && pending && (
          <Note tone="yellow" role="status">
            요청한 뒤 고객 정보가 바뀌었어요. 위 숫자와 아래 줄은 지금 승인하면 반영되는 것이에요.
          </Note>
        )}
      </Block>
      {pending && (
        <Block label="줄 미리 보기">
          {preview ? (
            <PreviewRows preview={preview} />
          ) : error && loaded ? (
            <ErrorBox title="줄 미리 보기를 불러오지 못했어요" onRetry={onRetry} retrying={retrying} />
          ) : (
            <Skeleton />
          )}
        </Block>
      )}
    </>
  );
}

function PreviewRows({ preview: p }: { preview: BulkPreview }) {
  const [tab, setTab] = useState<PreviewTab>(p.stop.length ? "stop" : p.added.length || !p.updated.length ? "added" : "updated");
  const options: { value: PreviewTab; label: string }[] = [
    ...(p.stop.length ? [{ value: "stop" as const, label: `중단될 고객 ${formatCount(p.stop.length)}` }] : []),
    { value: "added", label: `새 고객 ${formatCount(p.added.length)}` },
    { value: "updated", label: `고칠 고객 ${formatCount(p.updated.length)}` },
  ];
  const name = (v: string) => <b className="font-bold">{v}</b>;
  const day = (v: string | null) => <span className="num whitespace-nowrap">{v ? formatDay(v) : <span className="text-mut">없음</span>}</span>;
  const box = (table: ReactNode) => <div className="flex h-[300px] flex-col rounded-panel ring-1 ring-line [&>div]:shadow-none">{table}</div>;
  const common = { fill: true, unit: "명", rowNav: true, pageSize: 50 } as const;
  return (
    <>
      <Segmented label="줄 미리 보기 종류" hideLabel value={p.stop.length === 0 && tab === "stop" ? "added" : tab} options={options} onChange={setTab} />
      {tab === "stop" && p.stop.length > 0
        ? box(
            <DataTable
              {...common}
              key="stop"
              label="중단될 고객"
              data={p.stop}
              getRowId={(r) => String(r.id)}
              columns={[
                { id: "name", header: "이름", enableSorting: false, cell: ({ row }) => name(row.original.name) },
                { id: "birth", header: "생년월일", enableSorting: false, cell: ({ row }) => day(row.original.birth) },
                { id: "region", header: "행정구역", enableSorting: false, cell: ({ row }) => row.original.region1 || "-" },
                { id: "last", header: "마지막 방문", enableSorting: false, cell: ({ row }) => day(row.original.lastVisit) },
              ]}
            />,
          )
        : tab === "updated"
          ? box(
              <DataTable
                {...common}
                key="updated"
                label="고칠 고객"
                data={p.updated}
                getRowId={(r) => String(r.id)}
                empty="고칠 고객이 없어요."
                countText={p.summary.same > 0 ? `${formatCount(p.updated.length)}명 · 바뀐 칸이 없는 ${formatCount(p.summary.same)}명은 그대로예요` : undefined}
                columns={[
                  { id: "name", header: "이름", enableSorting: false, cell: ({ row }) => name(row.original.name) },
                  { id: "birth", header: "생년월일", enableSorting: false, cell: ({ row }) => day(row.original.birth) },
                  {
                    id: "fields",
                    header: "바뀌는 칸",
                    enableSorting: false,
                    cell: ({ row }) =>
                      Object.entries(row.original.changes)
                        // 상태는 결과가 커서 값까지, 나머지는 어느 칸인지만.
                        .map(([k, c]) => (k === "status" ? `상태 ${String(c.from ?? "")} → ${String(c.to ?? "")}` : fieldLabel(k)))
                        .join(" · "),
                  },
                ]}
              />,
            )
          : box(
              <DataTable
                {...common}
                key="added"
                label="새 고객"
                data={p.added}
                getRowId={(r) => String(r.row)}
                empty="새 고객이 없어요."
                columns={[
                  { id: "name", header: "이름", enableSorting: false, cell: ({ row }) => name(row.original.name) },
                  { id: "birth", header: "생년월일", enableSorting: false, cell: ({ row }) => day(row.original.birth) },
                  { id: "region", header: "행정구역", enableSorting: false, cell: ({ row }) => row.original.region1 || "-" },
                  { id: "type", header: "이용자구분", enableSorting: false, cell: ({ row }) => row.original.userType || "-" },
                ]}
              />,
            )}
    </>
  );
}
