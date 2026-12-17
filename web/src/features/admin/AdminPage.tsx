import { Tabs } from "radix-ui";
import { useSearchParams } from "react-router";
import { useSummary } from "../../api/admin";
import { PageHeader } from "../../components/PageHeader";
import { cn } from "../../lib/cn";
import { ApprovalsTab } from "./ApprovalsTab";
import { DataTab } from "./DataTab";
import type { AdminTab } from "./labels";
import { NotificationsTab } from "./NotificationsTab";
import { UsersTab } from "./UsersTab";

const tabClass = cn(
  "relative inline-flex h-11 items-center gap-1.5 px-1 text-[15px] font-semibold text-ink-soft transition-colors duration-150 ease-out hover:text-ink",
  "data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:-bottom-px",
  "data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-full data-[state=active]:after:bg-leaf",
);

const TABS: { id: AdminTab; label: string; badge?: "pendingUsers" | "pendingApprovals" | "openNotifications" }[] = [
  { id: "users", label: "사용자 관리", badge: "pendingUsers" },
  { id: "approvals", label: "승인 요청", badge: "pendingApprovals" },
  { id: "notifications", label: "알림", badge: "openNotifications" },
  { id: "data", label: "데이터 관리" },
];

function Badge({ n, what }: { n: number | undefined; what: string }) {
  if (!n) return null;
  return (
    <span className="num inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-grain px-1.5 text-xs font-bold text-grain-ink">
      <span className="sr-only">{what}</span>
      {` ${n > 99 ? "99+" : n}`}
      <span className="sr-only">건</span>
    </span>
  );
}

/**
 * 관리 화면(예전 앱의 관리자 페이지). 탭은 주소(?tab=)에 남는다.
 * 예전 앱의 세 탭(사용자 관리·승인 요청·데이터 관리)에, 서버가 남기는 알림을 볼 탭을 더했다.
 */
export function AdminPage() {
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: AdminTab = TABS.some((t) => t.id === raw) ? (raw as AdminTab) : "users";
  const summary = useSummary();
  const go = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === "users") next.delete("tab");
    else next.set("tab", v);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHeader title="관리" description="계정과 기기, 승인 요청, 알림, 백업과 오래된 기록 정리를 여기서 해요." />
      <Tabs.Root value={tab} onValueChange={go} activationMode="manual">
        <Tabs.List aria-label="관리 화면 고르기" className="mb-6 flex gap-6 overflow-x-auto border-b border-line">
          {TABS.map((t) => (
            <Tabs.Trigger key={t.id} value={t.id} className={tabClass}>
              {t.label}
              {t.badge && " "}
              {t.badge && <Badge n={summary.data?.[t.badge]} what={t.badge === "openNotifications" ? "확인 안 한 알림" : "대기"} />}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="users" tabIndex={-1} className="outline-none">
          <UsersTab />
        </Tabs.Content>
        <Tabs.Content value="approvals" tabIndex={-1} className="outline-none">
          <ApprovalsTab />
        </Tabs.Content>
        <Tabs.Content value="notifications" tabIndex={-1} className="outline-none">
          <NotificationsTab onGo={go} />
        </Tabs.Content>
        <Tabs.Content value="data" tabIndex={-1} className="outline-none">
          <DataTab />
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}
