import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { toastInfo } from "../../components/toast";

/**
 * 적던 것이 있을 때(when) 탭을 바꾸거나 다른 화면으로 가려 하면 버릴지 묻는다. 새로 고침·창 닫기는 브라우저가 묻게 한다.
 * 이미 보낸 요청은 버릴 수 없으니 답이 올 때까지(sending) 그대로 둔다(상품만 등록되고 담기지 않는 일이 없게).
 */
export function useLeaveGuard({
  when,
  sending,
  title,
  description,
  onDiscard,
  onStay,
}: {
  when: boolean;
  sending: boolean;
  title: string;
  description: string;
  onDiscard?: () => void;
  /** 「계속 고치기」로 창이 닫힌 뒤 초점을 둘 곳으로. */
  onStay: () => void;
}) {
  /** 화면 안에서 물을 때 버리면 이어서 할 일. */
  const [then, setThen] = useState<(() => void) | null>(null);
  const discarded = useRef(false);
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => when && (a.pathname !== b.pathname || a.search !== b.search));
  useEffect(() => {
    if (blocker.state !== "blocked" || !sending) return;
    blocker.reset();
    toastInfo("등록하거나 기록하는 중이에요. 끝난 뒤에 옮겨 주세요.");
  }, [blocker, sending]);
  useEffect(() => {
    if (!when) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [when]);

  const open = then !== null || (blocker.state === "blocked" && !sending);
  useEffect(() => {
    if (open) discarded.current = false;
  }, [open]);

  return {
    /** 적던 것이 있으면 묻고, 없으면 바로 한다. */
    guard(run: () => void) {
      if (when) setThen(() => run);
      else run();
    },
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={(o) => {
          if (o) return;
          setThen(null);
          // 버리기를 눌러 닫힌 것이면 이미 진행했다.
          if (!discarded.current && blocker.state === "blocked") blocker.reset();
        }}
        title={title}
        description={description}
        confirmLabel="버리기"
        cancelLabel="계속 고치기"
        destructive
        onConfirm={() => {
          discarded.current = true;
          onDiscard?.();
          setThen(null);
          if (blocker.state === "blocked") blocker.proceed();
          else then?.();
        }}
        // 버렸으면 옮겨 간 곳이 초점을 정한다.
        restoreFocus={() => {
          if (!discarded.current) onStay();
        }}
      />
    ),
  };
}
