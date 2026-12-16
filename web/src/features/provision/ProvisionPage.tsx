import { Tabs } from "radix-ui";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { PageHeader } from "../../components/PageHeader";
import { cn } from "../../lib/cn";
import { ExchangeTab } from "./ExchangeTab";
import { ProvideTab } from "./ProvideTab";

const tabClass = cn(
  "relative h-10 px-1 text-[15px] font-semibold text-ink-soft transition-colors duration-150 ease-out hover:text-ink",
  "data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:-bottom-px",
  "data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-full data-[state=active]:after:bg-leaf",
);

/** 물품 제공 / 교환. 탭은 주소(?tab=exchange)에 남는다. 화면 높이를 아끼려고 탭을 제목 줄에 둔다. */
export function ProvisionPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "exchange" ? "exchange" : "provide";

  // 아래에 붙은 합계 막대가 Tab으로 옮긴 칸을 가리지 않게 스크롤 여백을 둔다.
  useEffect(() => {
    const html = document.documentElement;
    const before = html.style.scrollPaddingBottom;
    html.style.scrollPaddingBottom = "11rem";
    return () => {
      html.style.scrollPaddingBottom = before;
    };
  }, []);

  return (
    <Tabs.Root
      value={tab}
      onValueChange={(v) => setParams(v === "exchange" ? { tab: "exchange" } : {}, { replace: true })}
      activationMode="manual"
    >
      <PageHeader
        title={tab === "exchange" ? "물품 교환" : "물품 제공"}
        actions={
          <Tabs.List aria-label="제공 또는 교환" className="flex gap-6">
            <Tabs.Trigger value="provide" className={tabClass}>
              제공
            </Tabs.Trigger>
            <Tabs.Trigger value="exchange" className={tabClass}>
              교환
            </Tabs.Trigger>
          </Tabs.List>
        }
      />
      {/* 탭 내용 자체는 초점을 받지 않는다(안의 칸들이 받는다). */}
      <Tabs.Content value="provide" tabIndex={-1} className="outline-none">
        <ProvideTab />
      </Tabs.Content>
      <Tabs.Content value="exchange" tabIndex={-1} className="outline-none">
        <ExchangeTab />
      </Tabs.Content>
    </Tabs.Root>
  );
}
