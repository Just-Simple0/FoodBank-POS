import { createBrowserRouter } from "react-router";
import { MePage } from "../pages/MePage";
import { NotFound } from "../pages/NotFound";
import { ProvisionPage } from "../features/provision/ProvisionPage";
import { DashboardPage } from "../features/dashboard/DashboardPage";
import { CustomersPage } from "../features/customers/CustomersPage";
import { ProductsPage } from "../features/products/ProductsPage";
import { StatisticsPage } from "../features/stats/StatisticsPage";
import { AdminPage } from "../features/admin/AdminPage";
import { AppShell } from "./AppShell";
import { Gate } from "./Gate";
import { RequireManager } from "./RequireManager";
import { RouteError } from "./RouteError";

export const routes = [
  {
    path: "/",
    element: (
      <Gate>
        <AppShell />
      </Gate>
    ),
    errorElement: <RouteError />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: "provision", element: <ProvisionPage /> },
      { path: "customers", element: <CustomersPage /> },
      { path: "products", element: <ProductsPage /> },
      { path: "statistics", element: <StatisticsPage /> },
      { path: "me", element: <MePage /> },
      {
        path: "admin",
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

export function createRouter() {
  return createBrowserRouter(routes);
}
