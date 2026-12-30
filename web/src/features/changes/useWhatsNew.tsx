import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { useActiveMe } from "../../app/activeMe";
import { useOldScreen } from "../../app/oldScreen";
import { toastError } from "../../components/toast";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { ChangesDialog } from "./ChangesDialog";
import { useChanges, type Changes } from "./useChanges";

/** 일을 시작했는지: 창이 떠 있거나 칸에 무언가 적었다. */
const busyNow = () => {
  const at = document.activeElement;
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null || ((at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) && at.value !== "");
};

/**
 * 업데이트한 뒤 직원마다 한 번: 들어와서 「오늘」이 열리면 바뀐 점을 창으로 보이고, 닫으면 본 것으로 적는다.
 * 다른 화면이 열렸거나(보던 화면으로 돌아옴, 창구) 이미 일을 시작했으면 막지 않고, 볼 때까지 옆 줄에 「바뀐 점」만 둔다.
 * 옛 화면에서는 아직 바뀌지 않은 화면에 대고 말하는 것이라, 새로 고칠 때까지 알리지 않는다.
 */
export function useWhatsNew(): { waiting: boolean; ask: () => void; dialog: ReactNode } {
  const { news } = useActiveMe();
  const old = useOldScreen();
  const waiting = news === true && !old;
  const { pathname } = useLocation();
  const { load, markSeen } = useChanges();
  const [shown, setShown] = useState<Changes | null>(null);
  const [open, setOpen] = useState(false);
  const [landed] = useState(waiting && pathname === "/");

  const at = useRef(pathname);
  useEffect(() => {
    at.current = pathname;
  });

  const show = (c: Changes) => {
    const fresh = c.versions.filter((v) => v.isNew);
    // 그사이 다른 PC에서 이미 봤으면 모두 보인다.
    setShown({ ...c, versions: fresh.length ? fresh : c.versions });
    setOpen(true);
  };
  const home = () => document.getElementById("main")?.focus();

  useChangeEffect(() => {
    if (!landed) return;
    // 못 받았으면 옆 줄의 단추가 남아 있다.
    void load().then(
      (c) => {
        if (at.current === "/" && !busyNow() && c.versions.some((v) => v.isNew)) show(c);
      },
      () => undefined,
    );
  }, [landed]);

  return {
    waiting: waiting && !open,
    ask: () => void load().then(show, (err: unknown) => toastError(err)),
    dialog: shown && (
      <ChangesDialog
        open={open}
        onClose={() => {
          setOpen(false);
          void markSeen(shown.current);
        }}
        title="바뀐 점"
        versions={shown.versions}
        // 연 단추(옆 줄)는 본 뒤에 사라진다.
        restoreFocus={home}
      />
    ),
  };
}
