import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { refreshAdmin, resolveNotification, useApprovals, useNotifications, useUpdateInfo, useUsers, type Notification } from "../../api/admin";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { MotionItem, MotionList } from "../../components/Motion";
import { Segmented } from "../../components/Segmented";
import { toastError } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { requester } from "./ApprovalPanel";
import { approvalWho, notificationLabel, notificationText, shortWhen, type AdminTab } from "./labels";
import { Card, Skeleton } from "./ui";
import { UpdateCard } from "./UpdateCard";

/** 마지막으로 따라간 알림. 돌아오면 그 줄로 초점을 돌린다. */
let left: number | null = null;

const GO_LABEL: Record<AdminTab, string> = { users: "사용자 관리로", approvals: "승인 요청으로", alerts: "", data: "데이터 관리로", audit: "감사 기록으로" };

/**
 * 알림(AD-13): 왼쪽은 프로그램 버전, 오른쪽은 서버가 남기는 알림(새 계정, 승인 요청, 3년 지난 기록 등).
 * 확인 안 한 알림은 확인할 때까지 남고, 모든 알림은 최근 30일까지(#44). 계정 승인·요청 처리처럼 일을 마치면 저절로 확인된다.
 */
export function NotificationsTab({ onGo }: { onGo: (tab: AdminTab, open?: number) => void }) {
  const qc = useQueryClient();
  const [view, setView] = useState<"open" | "all">("open");
  const openList = useNotifications(true);
  const list = useNotifications(view === "open");
  const users = useUsers();
  const approvals = useApprovals("pending");
  const update = useUpdateInfo();
  // 확인하는 중인 알림들. 다른 알림의 단추는 그대로 누를 수 있다(모두 흐려졌다 돌아오면 하나 누를 때마다 줄 전체가 깜빡인다).
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const [active, setActive] = useState<number | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const userName = (id: number) => {
    const u = users.data?.find((x) => x.id === id);
    return u ? u.displayName?.trim() || u.login : null;
  };
  /** 알림에는 개인정보를 저장하지 않으므로, 누구의 무슨 요청인지는 아직 기다리는 요청 목록에서 찾아 붙인다. */
  const requestOf = (n: Notification) => {
    const a = n.kind === "pending_approval" ? approvals.data?.find((x) => x.id === Number(n.detail?.approvalId)) : undefined;
    return a ? ` ${requester(a)} · ${approvalWho(a).name}` : "";
  };

  /** 목록이 아니라 그 요청이나 그 사람을 바로 연다. */
  const go = (n: Notification, tab: AdminTab) => {
    left = n.id;
    const d = n.detail ?? {};
    const person = Number(d.user_id ?? d.userId);
    onGo(tab, tab === "approvals" ? Number(d.approvalId) || undefined : tab === "users" && users.data?.some((u) => u.id === person) ? person : undefined);
  };

  const rows = list.data ?? [];
  const waiting = openList.data?.length ?? 0;
  const stop = rows.find((n) => n.id === active)?.id ?? rows[0]?.id;
  const focusRow = (i: number) => listRef.current?.querySelectorAll<HTMLElement>("li:not([data-leaving])")[i]?.focus();

  // 다른 화면에서 뒤로 돌아오면 초점이 아무 데도 없다. 떠날 때 누른 알림으로, 없어졌으면 첫 알림으로.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current || !list.data) return;
    arrived.current = true;
    const at = left;
    left = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    focusRow(Math.max(0, list.data.findIndex((n) => n.id === at)));
  }, [list.data]);

  async function resolve(n: Notification) {
    if (busy.has(n.id)) return;
    const at = rows.findIndex((x) => x.id === n.id);
    setBusy((b) => new Set(b).add(n.id));
    try {
      await resolveNotification(n.id);
    } catch (err) {
      toastError(err);
    } finally {
      await refreshAdmin(qc);
      setBusy((b) => new Set([...b].filter((id) => id !== n.id)));
      // 확인한 줄이 빠지면(확인 단추가 사라지면) 그 자리의 줄로, 줄이 없으면 보기 고르는 칸으로.
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        const left = listRef.current?.querySelectorAll("li:not([data-leaving])").length ?? 0;
        if (left) focusRow(Math.min(at, left - 1));
        else document.querySelector<HTMLElement>("#notification-view input:checked")?.focus();
      });
    }
  }

  const onKey = (e: KeyboardEvent<HTMLLIElement>, i: number, n: Notification, tab: AdminTab | null) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
    if (to !== null) focusRow(to);
    else if (e.key === "Enter") {
      if (tab && !e.repeat) go(n, tab);
    } else if (e.key === " ") {
      if (!n.resolvedAt && !e.repeat) void resolve(n);
    } else return;
    e.preventDefault();
  };

  let body: ReactNode;
  if (list.isError && !list.data)
    body = <ErrorBox title="알림을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} className="my-auto" />;
  else if (list.isPending) body = <Skeleton rows={5} />;
  else if (rows.length === 0)
    body = (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto rounded-note ring-1 ring-line ring-inset">
        {view === "open" ? (
          <EmptyState title="확인할 알림이 없어요">새 계정 · 승인 요청 · 잠긴 PIN · 정리할 기록 같은 일이 생기면 여기에 쌓이고, 탭에 숫자가 붙어요.</EmptyState>
        ) : (
          <EmptyState title="최근 30일 동안 알림이 없어요" />
        )}
      </div>
    );
  else
    body = (
      <ul key={`${view}-${list.isPlaceholderData}`} ref={listRef} aria-label="알림" aria-busy={list.isFetching || undefined} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-note ring-1 ring-line ring-inset">
        <MotionList>
          {rows.map((n, i) => {
            const { text, tab } = notificationText(n, userName);
            const label = notificationLabel(n.kind);
            const here = n.id === stop;
            return (
              <MotionItem
                key={n.id}
                place={rows.map((x) => x.id).join()}
                tabIndex={here ? 0 : -1}
                onFocus={() => setActive(n.id)}
                onKeyDown={(e) => onKey(e, i, n, tab)}
                className={cn(
                  "flex flex-wrap items-center gap-x-[18px] gap-y-1.5 border-line2 px-[18px] py-3 not-last:border-b hover:bg-off",
                  "focus-visible:bg-surface2 focus-visible:outline-[2.5px] focus-visible:-outline-offset-3 focus-visible:outline-pine",
                )}
              >
                <span className="flex w-[180px] shrink-0 flex-col max-[1599px]:w-full max-[1599px]:flex-row max-[1599px]:items-baseline max-[1599px]:gap-2">
                  <b className={cn("text-[14.5px]", n.resolvedAt ? "text-mut" : "text-forest")}>{label}</b>
                  <span className="num text-[13px] whitespace-nowrap text-mut">
                    {shortWhen(n.createdAt)}
                    {n.resolvedAt && " · 확인함"}
                  </span>
                </span>
                <p className={cn("min-w-0 flex-1 basis-56 text-[15px] leading-normal break-words", n.resolvedAt ? "text-mut" : "text-ink2")}>
                  {text}
                  {requestOf(n)}
                </p>
                <span className="ml-auto flex gap-2">
                  {tab && (
                    <Button size="sm" tabIndex={here ? 0 : -1} onClick={() => go(n, tab)}>
                      {GO_LABEL[tab]}
                    </Button>
                  )}
                  {!n.resolvedAt && (
                    <Button size="sm" icon="check" tabIndex={here ? 0 : -1} pending={busy.has(n.id)} onClick={() => void resolve(n)} aria-label={`${label} 알림 확인`}>
                      확인
                    </Button>
                  )}
                </span>
              </MotionItem>
            );
          })}
        </MotionList>
      </ul>
    );

  // 업데이트를 모르는 서버(404)면 버전 카드 없이 알림만.
  const versions = update.data !== null;
  return (
    <div
      className={cn(
        "grid min-h-0 flex-1 gap-5",
        !versions && "grid-rows-[minmax(0,1fr)]",
        versions && "min-[1280px]:grid-cols-[clamp(340px,34%,560px)_minmax(0,1fr)] min-[1280px]:grid-rows-[minmax(0,1fr)] max-[1279px]:grid-rows-[auto_minmax(360px,1fr)] max-[1279px]:overflow-y-auto",
      )}
    >
      {versions && <UpdateCard info={update.data ?? undefined} failed={update.isError} retrying={update.isFetching} onRetry={() => void update.refetch()} />}
      <Card
        title="알림"
        description="계정 승인 · 요청 처리처럼 일을 마치면 그 알림은 저절로 확인돼요."
        className="min-h-0"
        aside={
          <div id="notification-view">
            <Segmented
              label="보기"
              hideLabel
              value={view}
              options={[
                { value: "open", label: waiting > 0 ? `확인 안 한 알림 ${formatCount(waiting)}` : "확인 안 한 알림" },
                { value: "all", label: "모든 알림(최근 30일)" },
              ]}
              onChange={setView}
            />
          </div>
        }
      >
        {body}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-0.5 text-[13px] text-mut">
          <span className="flex items-center gap-1 touch:hidden">
            <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Enter"]} /> 그 탭으로 · <Kbd keys={["Space"]} /> 확인
          </span>
          {list.data && (
            <span className="num">
              {view === "open" ? (rows.length ? `확인 안 한 알림 ${formatCount(rows.length)}건` : "확인 안 한 알림 없음") : `최근 30일 · ${formatCount(rows.length)}건`}
            </span>
          )}
        </div>
      </Card>
    </div>
  );
}
