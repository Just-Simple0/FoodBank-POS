import { useEffect, useRef, type KeyboardEvent } from "react";
import { GUARD_MS } from "../../lib/pressGuard";
import { useAdminNav } from "./useAdminNav";

/** ↑↓를 누르고 있을 때 지나가는 줄마다 새로 받지 않게, 잠깐 멈춘 줄만 판에 연다. */
const FOLLOW_MS = 120;

interface Options {
  /** 판을 닫으면 돌아갈 목록 주소와, 줄을 열 주소. */
  base: string;
  pathOf: (id: number) => string;
  /** 지금 열린 줄. */
  openId: number | null;
  /** 줄이 아닌 판(직원 추가, 등록 링크 만들기)까지 넣어 지금 판이 열려 있는지. 열린 채 다른 줄로 바꾸는 것은 방문 기록에 쌓지 않는다. 없으면 openId로 본다. */
  panelOpen?: boolean;
  /** 판에서 처음 초점을 둘 곳. */
  panelFocus: () => HTMLElement | null;
  /** 돌아갈 줄이 없을 때 초점을 둘 곳. */
  focusTop: () => void;
}

/**
 * 목록과 오른쪽 판을 오가는 길(승인 요청·직원·PC·내 요청). 줄을 열고 닫기, 목록에서 ↑↓를 누르면 판이 따라오기,
 * 판의 단추에 초점이 있어도 ↑↓로 이웃 줄로 가기, 닫으면 그 줄로 초점 돌리기.
 */
export function usePanelList({ base, pathOf, openId, panelOpen = openId !== null, panelFocus, focusTop }: Options) {
  const nav = useAdminNav(base);
  const focusRowsRef = useRef<((id?: string) => boolean | void) | null>(null);
  /** 판이 열릴 때 초점을 가져갈지. ↑↓로 목록을 넘겨 보는 동안에는 초점을 목록에 둔다. */
  const takeFocus = useRef(true);
  /** 초점을 가져가며 판을 연 때. */
  const openedAt = useRef(-GUARD_MS);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const focusRow = (id: number | null | undefined) => {
    if (id == null || !focusRowsRef.current?.(String(id))) focusTop();
  };
  const open = (id: number, focus = true) => {
    clearTimeout(timer.current);
    takeFocus.current = focus;
    if (focus) openedAt.current = performance.now();
    if (id !== openId) nav.open(pathOf(id), panelOpen);
    else if (focus) panelFocus()?.focus();
  };
  const close = () => {
    clearTimeout(timer.current);
    nav.close();
  };
  /** 판을 닫아도 초점을 옮기지 않는다: 목록 위의 고르는 칸을 쓰는 중이다. */
  const stay = useRef(false);
  const leave = (search: string) => {
    clearTimeout(timer.current);
    stay.current = true;
    nav.leave(search);
  };
  const latest = useRef({ open, focusRow });
  useEffect(() => {
    latest.current = { open, focusRow };
  });

  const was = useRef(openId);
  useEffect(() => {
    if (was.current !== null && openId === null) {
      if (!stay.current) latest.current.focusRow(was.current);
      stay.current = false;
    }
    was.current = openId;
  }, [openId]);

  /** 목록에서 그 줄의 이웃(열 수 없는 줄은 건너뛴다). step이 없으면 아래 줄, 없으면 위 줄(처리해서 빠질 줄 다음에 볼 것). 정렬해 둔 순서를 따르도록 화면에 놓인 줄에서 찾는다. */
  const neighbor = (id: number, step?: 1 | -1): number | undefined => {
    const ids = [...document.querySelectorAll<HTMLElement>("tr[data-row]")].map((tr) => Number(tr.dataset.row)).filter(Number.isFinite);
    const i = ids.indexOf(id);
    if (i < 0) return undefined;
    return step ? ids[i + step] : (ids[i + 1] ?? ids[i - 1]);
  };

  return {
    nav,
    open,
    close,
    leave,
    neighbor,
    focusRow,
    focusRowsRef,
    takeFocus,
    /** 목록에서 ↑↓로 옮긴 줄을 판에 이어서 연다. */
    follow: (id: number) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => latest.current.open(id, false), FOLLOW_MS);
    },
    /** 판을 감싼 자리의 onKeyDown. 좁은 창에서는 목록이 가려져 있어 판에서도 넘길 수 있어야 한다. */
    onPanelKey: (e: KeyboardEvent) => {
      // 줄에서 Enter를 두 번 치면 둘째가 막 초점을 받은 「닫기」를 눌러 판이 열리자마자 닫힌다.
      if ((e.key === "Enter" || e.key === " ") && !e.ctrlKey && !e.metaKey && e.target === panelFocus() && performance.now() - openedAt.current < GUARD_MS) return e.preventDefault();
      if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || openId === null) return;
      if (!(e.target instanceof HTMLElement) || !e.target.closest("aside") || e.target.closest("table, [role=radiogroup], input, textarea, select")) return;
      const to = neighbor(openId, e.key === "ArrowDown" ? 1 : -1);
      if (to === undefined) return;
      e.preventDefault();
      open(to);
    },
  };
}
