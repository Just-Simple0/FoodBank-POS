import { Tabs } from "radix-ui";
import { useEffect, useRef } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useActiveMe } from "../../app/Gate";
import { TabPanel } from "../../components/Curtain";
import { PageHeader } from "../../components/PageHeader";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { FillPage } from "../../components/SidePanel";
import { NotFound } from "../../pages/NotFound";
import { BarcodePrintPage } from "./BarcodePrintPage";
import { PoliciesTab } from "./PoliciesTab";
import { ProductImportPage } from "./ProductImportPage";
import { LIST_BUTTONS, ProductListTab } from "./ProductListTab";
import type { ProductTarget } from "./ProductPanel";

type Sub = { kind: "list"; target: ProductTarget | null } | { kind: "import" } | { kind: "print-barcodes" } | null;

/** /products 아래 주소. 모르는 주소면 null. */
function readSub(path: string): Sub {
  if (path === "") return { kind: "list", target: null };
  if (path === "new") return { kind: "list", target: { kind: "new" } };
  if (path === "import" || path === "print-barcodes") return { kind: path };
  if (/^[1-9]\d{0,14}$/.test(path)) return { kind: "list", target: { kind: "edit", id: Number(path) } };
  return null;
}

/** 상품 / 분류 정책. 탭은 주소(?tab=policies)에, 연 상품·올리기·인쇄는 경로에 남는다. */
export function ProductsPage() {
  const sub = readSub(useParams()["*"]?.replace(/\/$/, "") ?? "");
  return sub ? <Products sub={sub} /> : <NotFound />;
}

function Products({ sub }: { sub: NonNullable<Sub> }) {
  const me = useActiveMe();
  const manager = me.user.role === "manager";
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const page = sub.kind === "list" && !sub.target && params.get("tab") === "policies" ? "policies" : sub.kind;

  // 올리기·인쇄 화면에서 돌아오면(뒤로 가기 포함) 그 화면을 연 단추로 초점을 돌려준다.
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (page === "import" || page === "print-barcodes") returnTo.current = LIST_BUTTONS[page];
  }, [page]);

  // 목록의 찾기·거르기·쪽은 두고 옮긴다.
  function go(tab: "list" | "policies") {
    const next = new URLSearchParams(params);
    if (tab === "policies") next.set("tab", "policies");
    else next.delete("tab");
    void navigate({ pathname: "/products", search: next.toString() }, { replace: true });
  }
  function backToList() {
    // 목록에서 왔으면 뒤로 가서, 같은 목록이 기록에 두 번 남지 않게 한다.
    if ((location.state as { from?: string } | null)?.from !== undefined) void navigate(-1);
    else void navigate({ pathname: "/products", search: location.search }, { replace: true });
  }

  return (
    <FillPage>
      <Tabs.Root
        value={page === "policies" ? "policies" : "list"}
        onValueChange={(v) => go(v === "policies" ? "policies" : "list")}
        activationMode="manual"
        className="flex min-h-0 flex-1 flex-col"
      >
        <PageHeader
          title={page === "policies" ? "분류 정책" : "상품"}
          tabs={
            <PageTabList aria-label="상품 또는 분류 정책">
              {/* 올리기·인쇄 화면에서도 이 탭이 켜져 있으니, 누르면 목록으로 돌아간다. */}
              <PageTab value="list" onClick={() => (page === "import" || page === "print-barcodes") && backToList()}>
                상품
              </PageTab>
              <PageTab value="policies">분류 정책</PageTab>
            </PageTabList>
          }
        />
        <TabPanel value={page === "policies" ? "policies" : "list"} shape={page === "policies" ? "policies" : "products"} className="flex min-h-0 flex-1 flex-col gap-3.5">
          {page === "policies" ? (
            <PoliciesTab manager={manager} onProducts={() => go("list")} />
          ) : sub.kind === "import" ? (
            <ProductImportPage onClose={backToList} />
          ) : sub.kind === "print-barcodes" ? (
            <BarcodePrintPage onClose={backToList} onAdd={() => void navigate({ pathname: "/products/new", search: location.search }, { replace: true, state: location.state })} />
          ) : (
            <ProductListTab manager={manager} target={sub.target} returnTo={returnTo} />
          )}
        </TabPanel>
      </Tabs.Root>
    </FillPage>
  );
}
