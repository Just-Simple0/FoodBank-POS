import { Tabs } from "radix-ui";
import { PageHeader } from "../../components/PageHeader";
import { useActiveMe } from "../../app/Gate";
import { cn } from "../../lib/cn";
import { useSearchParams } from "react-router";
import { PoliciesTab } from "./PoliciesTab";
import { ProductListTab } from "./ProductListTab";

const tabClass = cn(
  "relative h-10 px-1 text-[15px] font-semibold text-ink-soft transition-colors duration-150 ease-out hover:text-ink",
  "data-[state=active]:text-ink data-[state=active]:after:absolute data-[state=active]:after:inset-x-0 data-[state=active]:after:-bottom-px",
  "data-[state=active]:after:h-[3px] data-[state=active]:after:rounded-full data-[state=active]:after:bg-leaf",
);

/** 상품 / 분류 정책. 탭은 주소(?tab=policies)에 남는다. */
export function ProductsPage() {
  const me = useActiveMe();
  const manager = me.user.role === "manager";
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "policies" ? "policies" : "list";

  return (
    <Tabs.Root value={tab} onValueChange={(v) => {
        // 목록의 찾기·거르기·쪽은 두고 탭만 바꾼다.
        const next = new URLSearchParams(params);
        if (v === "policies") next.set("tab", "policies");
        else next.delete("tab");
        setParams(next, { replace: true });
      }} activationMode="manual">
      <PageHeader
        title={tab === "policies" ? "분류 정책" : "상품"}
        actions={
          <Tabs.List aria-label="상품 또는 분류 정책" className="flex gap-6">
            <Tabs.Trigger value="list" className={tabClass}>
              상품
            </Tabs.Trigger>
            <Tabs.Trigger value="policies" className={tabClass}>
              분류 정책
            </Tabs.Trigger>
          </Tabs.List>
        }
      />
      <Tabs.Content value="list" tabIndex={-1} className="outline-none">
        <ProductListTab manager={manager} />
      </Tabs.Content>
      <Tabs.Content value="policies" tabIndex={-1} className="outline-none">
        <PoliciesTab />
      </Tabs.Content>
    </Tabs.Root>
  );
}
