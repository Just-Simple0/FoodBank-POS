import { Tabs } from "radix-ui";
import { Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { useSummary } from "../../api/admin";
import { TabPanel } from "../../components/Curtain";
import { PageHeader } from "../../components/PageHeader";
import { CountBadge, PageTab, PageTabList } from "../../components/PageTabs";
import { FillPage } from "../../components/SidePanel";
import { FindText, useFindVisit } from "../../lib/useFind";
import { NotFound } from "../../pages/NotFound";
import { ApprovalsTab } from "./ApprovalsTab";
import { AuditTab } from "./AuditTab";
import { DataTab } from "./DataTab";
import { DevicesTab, type PcTarget } from "./DevicesTab";
import type { AdminTab } from "./labels";
import { NotificationsTab } from "./NotificationsTab";
import { UsersTab, type UserTarget } from "./UsersTab";

const TABS: { id: AdminTab; label: string; to: string; badge?: "pendingApprovals" | "openNotifications" }[] = [
  { id: "approvals", label: "승인 요청", to: "/admin", badge: "pendingApprovals" },
  { id: "users", label: "직원", to: "/admin/users" },
  { id: "devices", label: "PC", to: "/admin/devices" },
  { id: "alerts", label: "알림", to: "/admin/alerts", badge: "openNotifications" },
  { id: "data", label: "데이터 관리", to: "/admin/data" },
  { id: "audit", label: "감사 기록", to: "/admin/audit" },
];

/** 예전 주소(/admin?tab=…)로 들어오면 갈 탭. */
const OLD_TABS: Record<string, string> = { users: "/admin/users", approvals: "/admin", notifications: "/admin/alerts", data: "/admin/data" };

type Sub = { tab: AdminTab; request?: number; user?: UserTarget; pc?: PcTarget };
const idOf = (s: string | undefined) => (s && /^[1-9]\d{0,14}$/.test(s) ? Number(s) : undefined);

/** /admin 아래 주소. 모르는 주소면 null. */
function readSub(path: string): Sub | null {
  const [head = "", rest, ...more] = path.replace(/\/$/, "").split("/");
  if (more.length) return null;
  if (head === "requests") {
    const request = idOf(rest);
    return request === undefined ? null : { tab: "approvals", request };
  }
  if (head === "users" || head === "devices") {
    if (rest === undefined) return { tab: head };
    const id = idOf(rest);
    if (rest !== "new" && id === undefined) return null;
    const target = id === undefined ? ({ kind: "new" } as const) : ({ kind: "edit", id } as const);
    return head === "users" ? { tab: head, user: target } : { tab: head, pc: target };
  }
  if (rest !== undefined) return null;
  if (head === "") return { tab: "approvals" };
  return head === "alerts" || head === "data" || head === "audit" ? { tab: head } : null;
}

/**
 * 관리(책임자만). 탭과 연 요청·직원·PC는 주소에 남는다:
 * /admin(승인 요청), /admin/requests/:id, /admin/users, /admin/users/:id, /admin/users/new, /admin/devices(와 /:id, /new), /admin/alerts, /admin/data, /admin/audit.
 */
export function AdminPage() {
  const path = useParams()["*"] ?? "";
  const [params] = useSearchParams();
  const old = params.get("tab");
  const sub = readSub(path);
  if (path === "" && old !== null) return <Navigate to={OLD_TABS[old] ?? "/admin"} replace />;
  return sub ? <Admin sub={sub} /> : <NotFound />;
}

function Admin({ sub }: { sub: Sub }) {
  const navigate = useNavigate();
  const summary = useSummary();
  const find = useFindVisit(sub.tab);
  const tab = TABS.find((t) => t.id === sub.tab)!;
  /** open: 그 탭에서 바로 열 요청, 직원, PC. */
  const go = (id: AdminTab, open?: number) =>
    void navigate(open && id === "approvals" ? `/admin/requests/${open}` : open && (id === "users" || id === "devices") ? `/admin/${id}/${open}` : TABS.find((t) => t.id === id)!.to);

  return (
    <FillPage>
      <Tabs.Root value={tab.id} onValueChange={(v) => go(v as AdminTab)} activationMode="manual" className="flex min-h-0 flex-1 flex-col">
        <PageHeader
          title={tab.label}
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
        <TabPanel value={tab.id} shape={tab.id === "alerts" || tab.id === "data" || tab.id === "audit" ? tab.id : "list"} className="flex min-h-0 flex-1 flex-col gap-3.5">
          {tab.id === "approvals" ? (
            <ApprovalsTab openId={sub.request ?? null} />
          ) : tab.id === "users" ? (
            <FindText value={find.text}>
              <UsersTab key={find.id} target={sub.user ?? null} />
            </FindText>
          ) : tab.id === "devices" ? (
            <DevicesTab target={sub.pc ?? null} base={tab.to} />
          ) : tab.id === "alerts" ? (
            <NotificationsTab onGo={go} />
          ) : tab.id === "data" ? (
            <DataTab />
          ) : (
            <FindText value={find.text}>
              <AuditTab key={find.id} />
            </FindText>
          )}
        </TabPanel>
      </Tabs.Root>
    </FillPage>
  );
}
