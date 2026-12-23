import { Tabs } from "radix-ui";
import { Navigate, useMatch, useNavigate } from "react-router";
import { useActiveMe } from "../../app/Gate";
import { TabPanel } from "../../components/Curtain";
import { PageHeader } from "../../components/PageHeader";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { FillPage } from "../../components/SidePanel";
import { AccountTab } from "./AccountTab";
import { RequestsTab } from "./RequestsTab";

const TABS = [
  { id: "requests", label: "내 요청", to: "/me/requests" },
  { id: "account", label: "계정·기기", to: "/me" },
] as const;

/**
 * 내 정보(ME-01~06). 담당자는 내 요청(/me/requests, 열린 요청은 /me/requests/:id)과 계정·기기(/me) 두 탭,
 * 책임자는 승인 요청을 보내지 않으니 탭 없이 계정·기기 하나다.
 */
export function MePage() {
  const manager = useActiveMe().user.role === "manager";
  const navigate = useNavigate();
  const onRequests = useMatch("/me/requests/*") !== null;
  const sub = useMatch("/me/requests/:id")?.params.id;

  if (manager) {
    if (onRequests) return <Navigate to="/me" replace />;
    return (
      <FillPage>
        <PageHeader title="내 정보" />
        <AccountTab />
      </FillPage>
    );
  }

  const openId = sub !== undefined && /^[1-9]\d{0,14}$/.test(sub) ? Number(sub) : null;
  if (sub !== undefined && openId === null) return <Navigate to="/me/requests" replace />;
  const tab = onRequests ? TABS[0] : TABS[1];

  return (
    <FillPage>
      <Tabs.Root
        value={tab.id}
        onValueChange={(v) => void navigate(TABS.find((t) => t.id === v)!.to)}
        activationMode="manual"
        className="flex min-h-0 flex-1 flex-col"
      >
        <PageHeader
          title={tab.label}
          tabs={
            <PageTabList aria-label="내 정보 고르기">
              {TABS.map((t) => (
                <PageTab key={t.id} value={t.id}>
                  {t.label}
                </PageTab>
              ))}
            </PageTabList>
          }
        />
        <TabPanel value={tab.id} shape={onRequests ? "requests" : "cards"} className="flex min-h-0 flex-1 flex-col">
          {onRequests ? <RequestsTab openId={openId} /> : <AccountTab />}
        </TabPanel>
      </Tabs.Root>
    </FillPage>
  );
}
