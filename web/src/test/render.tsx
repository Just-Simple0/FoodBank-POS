import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach } from "vitest";
import { createQueryClient } from "../app/queryClient";
import { routes } from "../app/router";
import { MotionProvider } from "../components/Motion";
import { Toaster } from "../components/Toaster";

// 창구는 못 보낸 것을 화면 밖(QueryClient)에서도 다시 보낸다. 앞 시험의 앱을 닫아 다음 시험의 서버로 보내지 않게 한다.
const opened: (() => void)[] = [];
afterEach(() => opened.splice(0).forEach((close) => close()));

export function renderApp(path = "/") {
  const qc = createQueryClient();
  qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retry: false } });
  opened.push(() => qc.clear());
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={qc}>
      <MotionProvider>
        <RouterProvider router={router} />
        <Toaster />
      </MotionProvider>
    </QueryClientProvider>,
  );
  return { qc, router };
}
