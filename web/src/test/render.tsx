import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { createQueryClient } from "../app/queryClient";
import { routes } from "../app/router";
import { MotionProvider } from "../components/Motion";
import { Toaster } from "../components/Toaster";

export function renderApp(path = "/") {
  const qc = createQueryClient();
  qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retry: false } });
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
