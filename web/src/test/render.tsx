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

/** 늘 지금 놓인 책상의 것을 쓰는 대리. 직원이 바뀌면 따라 바뀐다. */
const following = <T extends object>(now: () => T): T =>
  new Proxy({} as T, {
    get: (_, key) => {
      const target = now();
      const v: unknown = Reflect.get(target, key, target);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });

/**
 * 앱을 통째로 띄운다. path는 주소창에 넣은 주소(등록 링크만은 진짜 주소창을 본다).
 * meClient는 내 상태를 든 것이고, router와 qc는 지금 놓인 화면(책상)의 것이다(잠긴 동안에는 마지막 것). 아직 아무 화면도 없으면 던진다.
 * 여러 직원이 들어오면 desks에 차례로 쌓인다.
 */
export function renderApp(path = "/") {
  const meClient = noRetry(createQueryClient());
  const desks: (DeskParts & { owner: string })[] = [];
  let current: DeskParts | null = null;
  const now = () => {
    if (!current) throw new Error("아직 놓인 화면이 없어요. 들어간 뒤에 보세요.");
    return current;
  };
  const openDesk: OpenDesk = (owner, start, recheckMe) => {
    const parts: DeskParts = {
      router: createMemoryRouter(routes, { initialEntries: [start === "here" ? path : "/"] }),
      qc: noRetry(createQueryClient(recheckMe)),
      history: { enter: () => (current = parts), leave: () => {}, stop: () => {} },
    };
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
  return { router: following(() => now().router), qc: following(() => now().qc), meClient, desks, unmount };
}
