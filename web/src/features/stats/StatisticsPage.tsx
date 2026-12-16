import { Tabs } from "radix-ui";
import { useSearchParams } from "react-router";
import { useActiveMe } from "../../app/Gate";
import { PageHeader } from "../../components/PageHeader";
import { cn } from "../../lib/cn";
import { LifeloveTab } from "./LifeloveTab";
import { ProvisionsTab } from "./ProvisionsTab";
import { StatCards } from "./StatCards";
import { VisitsTab } from "./VisitsTab";

const tabClass = cn(
  "relative h-11 px-1 text-[15px] font-semibold text-ink-soft transition-colors duration-150 ease-out hover:text-ink",
  "data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:-bottom-px",
  "data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-full data-[state=active]:after:bg-leaf",
);

const TABS = [
  { id: "provisions", label: "물품 제공 내역" },
  { id: "visits", label: "이용자별 방문 일자" },
  { id: "lifelove", label: "생명사랑 제공 현황" },
] as const;
type TabId = (typeof TABS)[number]["id"];

/**
 * 통계 및 제공 이력(예전 앱의 통계 화면). 탭은 주소(?tab=)에 남는다.
 * 탭을 바꾸면 그 탭의 검색은 비워진다(예전 앱과 같음: 안 보이는 탭은 내려 둔다).
 */
export function StatisticsPage() {
  const me = useActiveMe();
  const manager = me.user.role === "manager";
  const [params, setParams] = useSearchParams();
  const raw = params.get("tab");
  const tab: TabId = TABS.some((t) => t.id === raw) ? (raw as TabId) : "provisions";

  return (
    <>
      <PageHeader
        title="통계 및 제공 이력"
        description={
          manager ? "일별·월별 현황을 보고 내역을 엑셀로 내려받아요." : "일별·월별 현황을 보고 내역을 엑셀로 내려받아요. 지원 중인 고객의 내역만 보이고, 고치기·지우기는 관리직 승인 뒤 반영돼요."
        }
      />
      <StatCards />
      <Tabs.Root
        value={tab}
        onValueChange={(v) => {
          const next = new URLSearchParams(params);
          if (v === "provisions") next.delete("tab");
          else next.set("tab", v);
          setParams(next, { replace: true });
        }}
        activationMode="manual"
      >
        <Tabs.List aria-label="통계 표 고르기" className="mb-5 flex gap-6 border-b border-line">
          {TABS.map((t) => (
            <Tabs.Trigger key={t.id} value={t.id} className={tabClass}>
              {t.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="provisions" tabIndex={-1} className="outline-none">
          <ProvisionsTab manager={manager} />
        </Tabs.Content>
        <Tabs.Content value="visits" tabIndex={-1} className="outline-none">
          <VisitsTab />
        </Tabs.Content>
        <Tabs.Content value="lifelove" tabIndex={-1} className="outline-none">
          <LifeloveTab manager={manager} />
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}
