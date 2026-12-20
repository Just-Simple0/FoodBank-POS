import { Tabs } from "radix-ui";
import { useSearchParams } from "react-router";
import { useSummary } from "../../api/admin";
import { PageHeader } from "../../components/PageHeader";
import { CountBadge, PageTab, PageTabList } from "../../components/PageTabs";
import { ApprovalsTab } from "./ApprovalsTab";
import { DataTab } from "./DataTab";
import type { AdminTab } from "./labels";
import { NotificationsTab } from "./NotificationsTab";
import { UsersTab } from "./UsersTab";

const TABS: { id: AdminTab; label: string; badge?: "pendingUsers" | "pendingApprovals" | "openNotifications" }[] = [
  { id: "users", label: "사용자 관리", badge: "pendingUsers" },
  { id: "approvals", label: "승인 요청", badge: "pendingApprovals" },
  { id: "notifications", label: "알림", badge: "openNotifications" },
  { id: "data", label: "데이터 관리" },
];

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
    <Tabs.Root value={tab} onValueChange={go} activationMode="manual">
      <PageHeader
        title="관리"
        description="계정과 기기, 승인 요청, 알림, 백업과 오래된 기록 정리를 여기서 해요."
        tabs={
          <PageTabList aria-label="관리 화면 고르기">
            {TABS.map((t) => (
              <PageTab key={t.id} value={t.id}>
                {t.label}
                {t.badge && " "}
                {t.badge && <CountBadge n={summary.data?.[t.badge]} what={t.badge === "openNotifications" ? "확인 안 한 알림" : "대기"} />}
              </PageTab>
            ))}
          </PageTabList>
        }
      />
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
  );
}
