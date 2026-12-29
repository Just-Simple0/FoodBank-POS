import { createBrowserRouter } from "react-router";
import { NotFound } from "../pages/NotFound";
import { ProvisionPage } from "../features/provision/ProvisionPage";
import { DashboardPage } from "../features/dashboard/DashboardPage";
import { CustomersPage } from "../features/customers/CustomersPage";
import { ProductsPage } from "../features/products/ProductsPage";
import { OldStatisticsPath, StatisticsPage } from "../features/stats/StatisticsPage";
import { MePage } from "../features/me/MePage";
import { AdminPage } from "../features/admin/AdminPage";
import { AppShell } from "./AppShell";
import { RequireManager } from "./RequireManager";
import { RouteError } from "./RouteError";

export const routes = [
  {
    path: "/",
    // 문(DeviceDoor, Gate)과 등록 링크, 휴대폰 안내는 라우터 바깥에 있다(app/App.tsx). 라우터는 직원마다 따로라서 들어온 뒤에야 생긴다.
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "provision", element: <ProvisionPage /> },
      {
        path: "customers",
        element: <CustomersPage />,
        // 열린 고객·추가·엑셀 올리기가 주소에 남는다. 무엇을 그릴지는 CustomersPage가 주소를 보고 정한다(목록이 그대로 남게).
        children: [{ index: true }, { path: ":sub" }],
      },
      // 상품 정보·추가 판, 엑셀 올리기, 바코드 인쇄가 주소에 남는다. 판을 열고 닫아도 목록은 그대로 있게 한 화면이 맡는다.
      { path: "products/*", element: <ProductsPage /> },
      {
        path: "records",
        element: <StatisticsPage />,
        // 탭과 열린 제공(:id)은 StatisticsPage가 주소를 보고 그린다. 옮겨 다녀도 화면이 새로 만들어지지 않게 한 화면 아래에 둔다.
        children: [
          { index: true, element: null },
          { path: ":sub", element: null },
        ],
      },
      { path: "statistics", element: <OldStatisticsPath /> },
      {
        path: "me",
        element: <MePage />,
        // 탭(내 요청·계정)과 열린 요청은 MePage가 주소를 보고 그린다.
        children: [
          { index: true, element: null },
          { path: "requests", element: null },
          { path: "requests/:id", element: null },
        ],
      },
      {
        // 탭(users·devices·alerts·data·audit)과 연 요청·직원·PC가 주소에 남는다. 판을 열고 닫아도 목록이 그대로 있게 한 화면이 맡는다.
        path: "admin/*",
        element: (
          <RequireManager>
            <AdminPage />
          </RequireManager>
        ),
      },
      { path: "*", element: <NotFound /> },
    ],
  },
];

/** win: 그 직원의 주소 기록과 잇는 window(app/deskHistory.ts). */
export function createRouter(win: Window) {
  // 보통은 "/"(앱 서버가 바로 내보냄). 시안 비교용 정적 사본처럼 하위 경로에 둘 때는 vite --base가 정한 값을 따른다.
  return createBrowserRouter(routes, { basename: import.meta.env.BASE_URL, window: win });
}
