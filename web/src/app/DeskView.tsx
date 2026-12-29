import { QueryClientProvider } from "@tanstack/react-query";
import { Activity, useEffect, useInsertionEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { RouterProvider } from "react-router/dom";
import { BeforeChange } from "../components/BeforeChange";
import { PortalHostContext } from "../components/PortalHost";
import type { ActiveMe } from "../api/me";
import { MeContext } from "./activeMe";
import type { Desk } from "./desk";

/**
 * 책상 하나를 그린다. open이 false면 화면은 그대로 두되(적던 칸, 열어 둔 판) 효과를 모두 풀고 문서에서 뗀다.
 * 부르는 때가 중요하다: 치우기는 React가 문서를 고치기 전(BeforeChange), 놓기는 안쪽의 레이아웃 효과보다 먼저(useInsertionEffect),
 * 답 전하기는 안쪽의 효과가 모두 다시 걸린 뒤(useEffect).
 */
export function DeskView({ desk, open, me }: { desk: Desk; open: boolean; me: ActiveMe | null }) {
  // 치워 둔 동안에는 마지막에 본 내 상태를 그대로 둔다(지금의 내 상태는 다른 직원의 것이다).
  const [shown, setShown] = useState(me);
  if (open && me && me !== shown) setShown(me);

  useInsertionEffect(() => {
    if (!open) return;
    desk.attach();
    return () => desk.detach();
  }, [desk, open]);
  useLayoutEffect(() => {
    if (open) desk.settle();
    else desk.clearToasts();
  }, [desk, open]);
  useEffect(() => {
    if (open) desk.resume();
  }, [desk, open]);

  const { qc, router } = desk.parts;
  const screen = useMemo(
    () => (
      <PortalHostContext value={desk.host}>
        <MeContext value={shown}>
          <QueryClientProvider client={qc}>
            <RouterProvider router={router} />
          </QueryClientProvider>
        </MeContext>
      </PortalHostContext>
    ),
    [desk, qc, router, shown],
  );
  return (
    <BeforeChange of={open} onChange={() => !open && desk.putAway()}>
      {createPortal(<Activity mode={open ? "visible" : "hidden"}>{screen}</Activity>, desk.host)}
    </BeforeChange>
  );
}
