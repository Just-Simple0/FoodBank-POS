import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { refreshAdmin, resolveNotification, useNotifications, useUsers } from "../../api/admin";
import { Button } from "../../components/Button";
import { Tag } from "../../components/Tag";
import { toastError } from "../../components/toast";
import { formatDateTime } from "../../lib/format";
import { notificationLabel, notificationText, type AdminTab } from "./labels";
import { selectClass } from "./ui";
import { UpdatePanel } from "./UpdatePanel";

const TAB_LABEL: Record<AdminTab, string> = { users: "사용자 관리로", approvals: "승인 요청으로", notifications: "", data: "데이터 관리로" };

/**
 * 서버가 남기는 알림(새 계정, 승인 요청, 3년 지난 기록, 오래 안 쓴 기기, 새 버전 등). 확인하면 목록과 메뉴 배지에서 빠진다.
 * 위에는 프로그램 버전과 업데이트(11단계)를 둔다.
 * 계정 승인이나 요청 처리처럼 일을 마치면 저절로 확인된다.
 */
export function NotificationsTab({ onGo }: { onGo: (tab: AdminTab) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(true);
  const list = useNotifications(open);
  const users = useUsers();
  const [busy, setBusy] = useState<number | null>(null);
  const userName = (id: number) => {
    const u = users.data?.find((x) => x.id === id);
    return u ? u.displayName?.trim() || u.login : null;
  };

  async function resolve(id: number) {
    setBusy(id);
    try {
      await resolveNotification(id);
    } catch (err) {
      toastError(err);
    } finally {
      await refreshAdmin(qc);
      setBusy(null);
      // 확인한 알림은 목록에서 빠지므로 보기 고르는 칸으로 초점을 돌린다.
      if (!document.activeElement || document.activeElement === document.body) document.getElementById("notification-open")?.focus();
    }
  }

  const rows = list.data ?? [];
  return (
    <>
      <div className="mb-6">
        <UpdatePanel />
      </div>
      <div className="mb-4 flex items-center gap-3">
        <label htmlFor="notification-open" className="text-sm font-semibold">
          보기
        </label>
        <select id="notification-open" className={selectClass()} value={open ? "open" : "all"} onChange={(e) => setOpen(e.target.value === "open")}>
          <option value="open">확인 안 한 알림</option>
          <option value="all">모든 알림(최근 200건)</option>
        </select>
      </div>
      {list.isPending ? (
        <p className="text-ink-soft">불러오는 중…</p>
      ) : list.isError ? (
        <p role="alert" className="text-danger">
          알림을 불러오지 못했어요. 잠시 뒤 다시 열어 보세요.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-panel border border-line bg-paper px-5 py-10 text-center text-ink-soft">{open ? "확인할 알림이 없어요." : "알림이 없어요."}</p>
      ) : (
        <ul className="divide-y divide-line rounded-panel border border-line bg-paper" aria-busy={list.isFetching || undefined}>
          {rows.map((n) => {
            const { text, tab } = notificationText(n, userName);
            return (
              <li key={n.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5">
                <div className="min-w-0 flex-1 basis-72">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{notificationLabel(n.kind)}</span>
                    <span className="num text-sm text-ink-soft">{formatDateTime(n.createdAt)}</span>
                    {n.resolvedAt && <Tag>확인함</Tag>}
                  </p>
                  {text && <p className="mt-0.5 break-words text-ink-soft">{text}</p>}
                </div>
                <div className="flex gap-1">
                  {tab && (
                    <Button size="sm" variant="ghost" onClick={() => onGo(tab)}>
                      {TAB_LABEL[tab]}
                    </Button>
                  )}
                  {!n.resolvedAt && (
                    <Button size="sm" pending={busy === n.id} disabled={busy !== null && busy !== n.id} onClick={() => resolve(n.id)} aria-label={`${notificationLabel(n.kind)} 알림 확인`}>
                      확인
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
