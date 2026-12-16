import { Tabs } from "radix-ui";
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

/** 물품 제공 / 교환. 탭은 주소(?tab=exchange)에 남는다. */
export function ProvisionPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "exchange" ? "exchange" : "provide";
  return (
    <>
      <PageHeader title={tab === "exchange" ? "물품 교환" : "물품 제공"} />
      <Tabs.Root
        value={tab}
        onValueChange={(v) => setParams(v === "exchange" ? { tab: "exchange" } : {}, { replace: true })}
        activationMode="manual"
      >
        <Tabs.List aria-label="제공 또는 교환" className="-mt-3 mb-6 flex gap-6 border-b border-line">
          <Tabs.Trigger value="provide" className={tabClass}>
            제공
          </Tabs.Trigger>
          <Tabs.Trigger value="exchange" className={tabClass}>
            교환
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="provide" className="outline-none">
          <ProvideTab />
        </Tabs.Content>
        <Tabs.Content value="exchange" className="outline-none">
          <ExchangeTab />
        </Tabs.Content>
      </Tabs.Root>
    </>
  );
}
