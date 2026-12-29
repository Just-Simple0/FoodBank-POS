import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { App } from "../app/App";
import type { DeskParts, OpenDesk } from "../app/desk";
import { createQueryClient } from "../app/queryClient";
import { routes } from "../app/router";
import { MotionProvider } from "../components/Motion";
import { Toaster } from "../components/Toaster";

const noRetry = (qc: ReturnType<typeof createQueryClient>) => {
  qc.setDefaultOptions({ queries: { ...qc.getDefaultOptions().queries, retry: false } });
  return qc;
};

/**
 * 앱을 통째로 띄운다. path는 주소창에 넣은 주소(등록 링크만은 진짜 주소창을 본다).
 * meClient는 내 상태를 든 것이고, router와 qc는 처음 여는 화면(책상)의 것이다. 여러 직원이 들어오면 desks에 차례로 쌓인다.
 */
export function renderApp(path = "/") {
  const meClient = noRetry(createQueryClient());
  let recheck = () => {};
  const make = (at: string): DeskParts => ({ router: createMemoryRouter(routes, { initialEntries: [at] }), qc: noRetry(createQueryClient(() => recheck())) });
  const first = make(path);
  const desks: (DeskParts & { owner: string })[] = [];
  const openDesk: OpenDesk = (owner, start, recheckMe) => {
    recheck = recheckMe;
    const parts = desks.length === 0 && start === "here" ? first : make(start === "here" ? path : "/");
    desks.push({ ...parts, owner });
    return parts;
  };
  const { unmount } = render(
    <QueryClientProvider client={meClient}>
      <MotionProvider>
        <App openDesk={openDesk} />
        <Toaster />
      </MotionProvider>
    </QueryClientProvider>,
  );
  return { ...first, meClient, desks, unmount };
}
