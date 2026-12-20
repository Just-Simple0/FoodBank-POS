import { Tabs } from "radix-ui";
import { PageHeader } from "../../components/PageHeader";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { useActiveMe } from "../../app/Gate";
import { useSearchParams } from "react-router";
import { PoliciesTab } from "./PoliciesTab";
import { ProductListTab } from "./ProductListTab";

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
        tabs={
          <PageTabList aria-label="상품 또는 분류 정책">
            <PageTab value="list">상품</PageTab>
            <PageTab value="policies">분류 정책</PageTab>
          </PageTabList>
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
