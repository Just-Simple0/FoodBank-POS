import { Tabs } from "radix-ui";
import { useSearchParams } from "react-router";
import { TabPanel } from "../../components/Curtain";
import { PageHeader } from "../../components/PageHeader";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { FillPage } from "../../components/SidePanel";
import { ExchangeTab } from "./ExchangeTab";
import { LinkBand } from "./LinkBand";
import { ProvideTab } from "./ProvideTab";

/** 창구: 물품 제공 / 교환. 탭은 주소(?tab=exchange)에 남는다. 화면 높이를 채우고 목록·표 안에서만 넘긴다. */
export function ProvisionPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "exchange" ? "exchange" : "provide";
  // 탭 내용 자체는 초점을 받지 않는다(안의 칸들이 받는다).
  const content = "flex min-h-0 flex-1 flex-col outline-none";
  return (
    <Tabs.Root
      value={tab}
      onValueChange={(v) => setParams(v === "exchange" ? { tab: "exchange" } : {}, { replace: true })}
      activationMode="manual"
    >
      {/* 배치는 창이 아니라 본문 폭을 보고 바꾼다(옆 줄을 펴고 접는 데 따라 달라진다). */}
      <FillPage className="@container">
        <PageHeader
          title="창구"
          band={tab === "provide" && <LinkBand />}
          tabs={
            <PageTabList aria-label="제공 또는 교환">
              <PageTab value="provide">물품 제공</PageTab>
              <PageTab value="exchange">물품 교환</PageTab>
            </PageTabList>
          }
        />
        <TabPanel value={tab} shape={tab === "exchange" ? "exchange" : "counter"} className={content}>
          {tab === "exchange" ? <ExchangeTab /> : <ProvideTab />}
        </TabPanel>
      </FillPage>
    </Tabs.Root>
  );
}
