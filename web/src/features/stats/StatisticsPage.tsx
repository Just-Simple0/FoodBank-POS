import { Tabs } from "radix-ui";
import { Navigate, useMatch, useNavigate, useSearchParams } from "react-router";
import { useActiveMe } from "../../app/Gate";
import { TabPanel } from "../../components/Curtain";
import { PageHeader } from "../../components/PageHeader";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { FillPage } from "../../components/SidePanel";
import { FindText, useFindVisit } from "../../lib/useFind";
import { NotFound } from "../../pages/NotFound";
import { LifeloveTab } from "./LifeloveTab";
import { ProvisionsTab } from "./ProvisionsTab";
import { StatCards } from "./StatCards";
import { VisitsTab } from "./VisitsTab";

const TABS = [
  { id: "provisions", label: "제공 내역", to: "/records" },
  { id: "visits", label: "방문 일자", to: "/records/visits" },
  { id: "life", label: "생명사랑", to: "/records/life" },
] as const;

/**
 * 기록(예전 앱의 통계 및 제공 이력). 탭과 열린 제공은 주소에 남는다: /records, /records/:id, /records/visits, /records/life.
 * 탭을 바꾸면 그 탭의 검색은 비워진다(안 보이는 탭은 내려 둔다). 전체 찾기에서 찾을 말을 들고 오면 그 말로 찾은 채 새로 연다.
 */
export function StatisticsPage() {
  const manager = useActiveMe().user.role === "manager";
  const navigate = useNavigate();
  const sub = useMatch("/records/:sub")?.params.sub;
  const tab = TABS.find((t) => t.id === sub) ?? TABS[0];
  const find = useFindVisit(tab.id);
  const openId = sub !== undefined && /^[1-9]\d{0,14}$/.test(sub) ? Number(sub) : null;
  if (sub !== undefined && tab.id !== sub && openId === null) return <NotFound />;

  return (
    <FillPage>
      <Tabs.Root
        value={tab.id}
        onValueChange={(v) => void navigate(TABS.find((t) => t.id === v)!.to)}
        // 화살표로 지나갈 때마다 불러오지 않게, 누르거나 Enter로 고를 때만 바꾼다.
        activationMode="manual"
        className="flex min-h-0 flex-1 flex-col"
      >
        <PageHeader
          title={tab.label}
          tabs={
            <PageTabList aria-label="기록 표 고르기">
              {TABS.map((t) => (
                <PageTab key={t.id} value={t.id}>
                  {t.label}
                </PageTab>
              ))}
            </PageTabList>
          }
        />
        <div className="flex min-h-0 flex-1 flex-col gap-3.5">
          <StatCards />
          <TabPanel value={tab.id} shape={manager ? (`records/${tab.id}` as const) : (`records/${tab.id}/staff` as const)} className="flex min-h-0 flex-1 flex-col">
            <FindText value={find.text}>
              {tab.id === "provisions" ? <ProvisionsTab key={find.id} manager={manager} openId={openId} /> : tab.id === "visits" ? <VisitsTab key={find.id} manager={manager} /> : <LifeloveTab key={find.id} manager={manager} />}
            </FindText>
          </TabPanel>
        </div>
      </Tabs.Root>
    </FillPage>
  );
}

/** 예전 주소(/statistics?tab=…)로 들어오면 새 주소로. */
export function OldStatisticsPath() {
  const [params] = useSearchParams();
  const tab = params.get("tab");
  return <Navigate to={tab === "visits" ? "/records/visits" : tab === "lifelove" ? "/records/life" : "/records"} replace />;
}
