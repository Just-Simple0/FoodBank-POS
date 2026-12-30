import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useMatch } from "react-router";
import { useWaitingCount } from "../api/admin";
import { useTodayExtraCount } from "../api/dashboard";
import { displayNameOf, ROLE_LABEL } from "../api/me";
import { BeforeChange } from "../components/BeforeChange";
import { Curtain, viewOf } from "../components/Curtain";
import { Icon, GiftBox } from "../components/Icon";
import { Kbd } from "../components/Kbd";
import { useWhatsNew } from "../features/changes/useWhatsNew";
import { cn } from "../lib/cn";
import { bump, DUR, EASE_MOVE, play } from "../lib/motion";
import { reloadPage } from "../lib/reloadPage";
import { rem, useTextScale } from "../lib/textSize";
import { useOldScreen } from "./oldScreen";
import { useActiveMe } from "./Gate";
import { useLockNow } from "./PinScreens";
import { NAV } from "./nav";
import { QuickFind } from "./QuickFind";
import { useNarrowWindow, useSidebarCollapsed } from "./sidebarPref";

/** 옆 줄 너비(시안의 px). 열면 이름까지 읽히게 넓게, 접으면 예전의 좁은 줄. */
const OPEN_WIDTH = 232;
const RAIL_WIDTH = 84;
const SIDE_ID = "side-nav";

/** 이름의 첫 글자(옆 줄 맨 아래 동그라미). */
export function initialOf(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? "?";
}

/** 단축키: 옆 줄 접기·펴기(Ctrl+\, 한국어 자판은 ₩ 자리)와 전체 찾기(Ctrl+K). */
const isFoldKey = (e: KeyboardEvent) => e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && (e.code === "Backslash" || e.key === "\\");
const isFindKey = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.code === "KeyK" || e.key.toLowerCase() === "k");

/** 다른 창(고치기 창·확인 창)이 떠 있으면 그 위에 찾기를 겹쳐 열지 않고, 뒤의 옆 줄도 접고 펴지 않는다. */
const otherDialogOpen = () => document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;

/** 처리할 일 수(관리 옆): 기다리는 승인 요청. 화면 읽기 프로그램에는 "처리할 일 n건"으로 읽힌다. */
function Badge({ n, className }: { n: number | undefined; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const before = useRef(n);
  // 늘었을 때만 한 번 커졌다 돌아온다. 처음 받아 온 수와 처리해서 준 수는 그냥 바뀐다.
  useEffect(() => {
    const was = before.current;
    before.current = n;
    if (n !== undefined && was !== undefined && n > was) bump(ref.current);
  }, [n]);
  if (!n) return null;
  return (
    <>
      {" "}
      <span ref={ref} className={cn("num inline-flex items-center justify-center rounded-full bg-carrot font-extrabold text-ink", className)}>
        <span className="sr-only">처리할 일</span>
        {` ${n > 99 ? "99+" : n}`}
        <span className="sr-only">건</span>
      </span>
    </>
  );
}

const toolButton =
  "inline-flex shrink-0 items-center justify-center rounded-[10px] bg-forest2 text-on-soft transition-colors duration-150 ease-out hover:bg-forest3 hover:text-on disabled:opacity-60";
const railItem =
  "flex w-16 flex-col items-center gap-1 rounded-[13px] pt-[9px] pb-2 text-[12.5px] leading-none font-semibold text-on-soft transition-colors duration-150 ease-out hover:bg-forest2/60 hover:text-on";

/**
 * 화면 틀(4판): 왼쪽 옆 줄 + 본문. 옆 줄은 기본으로 넓게 열고(로고 · 찾기 · 메뉴 · 사용자 줄),
 * 접으면 예전의 좁은 아이콘 줄이 된다. 접힘은 PC마다 기억한다.
 * 사용자 줄: 이름(누르면 내 정보) 오른쪽에 잠금과 접기.
 */
export function AppShell() {
  const me = useActiveMe();
  const isManager = me.user.role === "manager";
  const badge = useWaitingCount(isManager).data;
  const items = NAV.filter((n) => !n.managerOnly || isManager);
  const lockNow = useLockNow();
  const [locking, setLocking] = useState(false);
  const name = displayNameOf(me);
  const role = ROLE_LABEL[me.user.role];
  // 담당자는 보낸 요청의 결과를 보러 오는 일이 대부분이라 내 요청부터 연다. 책임자에게는 그 탭이 없다.
  const mePath = isManager ? "/me" : "/me/requests";
  const onMe = useMatch("/me/*") !== null;
  const { pathname } = useLocation();
  const tab = pathname.split("/")[1] ?? "";
  const extras = useTodayExtraCount();
  const [stored, setCollapsed] = useSidebarCollapsed();
  // 좁은 창(1200px 미만)에서는 기억한 선택과 상관없이 접는다. 접기·펴기 단추는 숨기고, 넓히면 기억한 대로 돌아간다.
  const narrow = useNarrowWindow();
  const collapsed = stored || narrow;
  const width = collapsed ? RAIL_WIDTH : OPEN_WIDTH;

  // 접고 펼 때 폭이 앞 폭에서 이어서 바뀌고, 새 모양의 메뉴는 그 위로 서서히 나타난다.
  // 글자 크기를 바꾼 때는 글자가 바로 커지니 폭도 바로 바꾼다(폭의 CSS transition으로 두면 뒤따라 늘어 글자가 잘린다).
  const side = useRef<HTMLDivElement>(null);
  const scale = useTextScale();
  const folded = useRef({ collapsed, scale });
  const fold = useRef<{ from: number; anim: Animation | null }>({ from: 0, anim: null });
  useLayoutEffect(() => {
    const was = folded.current;
    folded.current = { collapsed, scale };
    if (was.scale !== scale) fold.current.anim?.cancel();
    if (was.collapsed === collapsed || was.scale !== scale) return;
    const aside = side.current?.parentElement;
    if (aside) {
      fold.current.anim?.cancel();
      fold.current.anim = play(aside, [{ width: `${fold.current.from}px` }, { width: rem(width) }], DUR.move, EASE_MOVE);
    }
    for (const el of side.current?.children ?? []) {
      play(el, [{ opacity: 0.2 }, { opacity: 1 }], DUR.move);
    }
  }, [collapsed, scale, width]);

  // 접고 펴면 옆 줄의 단추 몇이 새로 만들어져 거기 있던 초점이 사라진다. 바뀌기 바로 앞에 어디였는지 보고, 새로 생긴 같은 것으로 옮긴다.
  const focusedPart = useRef<string | null>(null);
  useLayoutEffect(() => {
    const part = focusedPart.current;
    focusedPart.current = null;
    if (!part || (document.activeElement && document.activeElement !== document.body)) return;
    // 창이 좁아져 접기 단추가 없어졌으면 내 정보로.
    (side.current?.querySelector<HTMLElement>(`[data-part="${part}"]`) ?? side.current?.querySelector<HTMLElement>('[data-part="me"]'))?.focus();
  }, [collapsed]);

  const [finding, setFinding] = useState(false);
  const findFrom = useRef<HTMLElement | null>(null);
  const openFind = () => {
    const el = document.activeElement;
    findFrom.current = el instanceof HTMLElement && el !== document.body ? el : null;
    setFinding(true);
  };

  useEffect(() => {
    const root = document.documentElement;
    // 짧은 알림과 찾기 창을 본문 가운데에 두려고 옆 줄 너비를 알린다.
    root.style.setProperty("--toast-shift", rem(width / 2));
    root.style.setProperty("--rail-w", rem(width));
    return () => {
      root.style.removeProperty("--toast-shift");
      root.style.removeProperty("--rail-w");
    };
  }, [width]);


  const latest = useRef({ stored, narrow, openFind, finding });
  useEffect(() => {
    latest.current = { stored, narrow, openFind, finding };
  });
  useEffect(() => {
    // 창구 바코드 칸처럼 키를 직접 받는 칸에 초점이 있어도 먼저 받게 잡기 단계에서 듣는다.
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      if (isFindKey(e)) {
        // 크롬의 Ctrl+K(주소창 검색)는 앱 화면 안에서만 막는다.
        e.preventDefault();
        if (!latest.current.finding && !otherDialogOpen()) latest.current.openFind();
      } else if (isFoldKey(e)) {
        e.preventDefault();
        if (!latest.current.narrow && !otherDialogOpen()) setCollapsed(!latest.current.stored);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [setCollapsed]);

  const lock = async () => {
    setLocking(true);
    try {
      await lockNow();
    } finally {
      setLocking(false);
    }
  };

  const old = useOldScreen();
  const whatsNew = useWhatsNew();
  const tool = collapsed ? "h-9 w-10 touch:size-11" : "size-8.5 touch:size-11";
  const foldLabel = collapsed ? "옆 줄 펴기" : "옆 줄 접기";
  const foldButton = !narrow && (
    <button
      type="button"
      data-part="fold"
      aria-label={foldLabel}
      title={`${foldLabel} (Ctrl+\\)`}
      aria-expanded={!collapsed}
      aria-controls={SIDE_ID}
      aria-keyshortcuts="Control+\"
      onClick={() => setCollapsed(!collapsed)}
      className={cn(toolButton, tool)}
    >
      <Icon name={collapsed ? "panelOpen" : "panelClose"} size={18} />
    </button>
  );
  // 누르면 직원 고르기로 돌아간다.
  const lockButton = (
    <button type="button" data-part="lock" aria-label="잠금" title="잠금" disabled={locking} onClick={lock} className={cn(toolButton, tool)}>
      <Icon name="lock" size={18} />
    </button>
  );
  const meLabel = (
    <span className="sr-only">
      내 정보: {name}, {role}
    </span>
  );

  return (
    <div className="flex min-h-dvh">
      <BeforeChange
        of={collapsed}
        onChange={() => {
          // 접히는 도중에 다시 펴면 그때까지 간 폭에서부터.
          fold.current.from = side.current?.parentElement?.getBoundingClientRect().width ?? 0;
          const at = document.activeElement?.closest<HTMLElement>("[data-part]");
          focusedPart.current = at && side.current?.contains(at) ? at.dataset.part! : null;
        }}
      >
        {null}
      </BeforeChange>
      <a
        href="#main"
        onClick={(e) => {
          // 주소에 #main을 남기면 뒤로 가기에 같은 화면이 한 칸 더 생긴다.
          e.preventDefault();
          document.getElementById("main")!.focus();
        }}
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-ctl bg-surface px-3 py-2 font-semibold focus:translate-y-0"
      >
        본문으로 건너뛰기
      </a>
      <aside
        id={SIDE_ID}
        style={{ width: rem(width) }}
        className="on-dark sticky top-0 h-dvh shrink-0 overflow-x-hidden overflow-y-auto bg-forest text-on"
      >
        {/* 폭이 바뀌는 동안 글자가 꺾이지 않게 안쪽은 처음부터 끝 폭으로 짠다. */}
        <div ref={side} style={{ width: rem(width) }} className={cn("flex min-h-full flex-col", collapsed ? "items-center gap-1 pt-3.5 pb-3" : "gap-1.5 px-3 pt-4 pb-3")}>
          {collapsed ? (
            <p translate="no" title="FoodBank POS" className="mb-1.5">
              <GiftBox size={30} />
              <span className="sr-only">FoodBank POS</span>
            </p>
          ) : (
            <p translate="no" className="flex items-center gap-2.5 px-1.5 pb-2 text-[16px] font-extrabold tracking-[-0.02em]">
              <GiftBox size={30} />
              FoodBank POS
            </p>
          )}
          {collapsed ? (
            <>
              <button
                type="button"
                onClick={openFind}
                data-find-button
                data-part="find"
                aria-keyshortcuts="Control+K"
                title="찾기 (Ctrl+K)"
                className={railItem}
              >
                <Icon name="search" size={22} />
                찾기
              </button>
              <span aria-hidden className="my-1 h-px w-10 bg-on/15" />
            </>
          ) : (
            <button
              type="button"
              onClick={openFind}
              data-find-button
              data-part="find"
              aria-keyshortcuts="Control+K"
              className="mb-2 flex h-[42px] shrink-0 items-center gap-[9px] rounded-[11px] bg-forest2 pr-2.5 pl-3 font-semibold text-on-soft transition-colors duration-150 ease-out hover:bg-forest3 hover:text-on"
            >
              <Icon name="search" size={18} />
              찾기
              <Kbd keys={["Ctrl", "K"]} onDark className="ml-auto" />
            </button>
          )}
          <nav aria-label="메뉴">
            <ul className={cn("flex flex-col", collapsed ? "gap-1" : "gap-0.5")}>
              {items.map((n) => (
                <li key={n.to}>
                  <NavLink
                    to={n.to}
                    end={n.to === "/"}
                    className={({ isActive }) =>
                      cn(
                        "relative",
                        collapsed
                          ? railItem
                          : "flex h-[46px] items-center gap-3 rounded-[12px] px-3 text-[15.5px] font-semibold text-on-soft transition-colors duration-150 ease-out hover:bg-forest2/60 hover:text-on",
                        isActive && "bg-forest2 font-extrabold text-on [&_svg]:text-leaf",
                      )
                    }
                  >
                    <Icon name={n.icon} size={collapsed ? 22 : 20} />
                    {n.label}
                    {n.to === "/admin" && (
                      <Badge
                        n={badge}
                        className={
                          collapsed
                            ? "absolute top-[5px] right-[9px] h-[17px] min-w-[17px] px-1 text-[10.5px]"
                            : "ml-auto h-5 min-w-5 px-1.5 text-[11.5px]"
                        }
                      />
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <span className="flex-1" />
          {old && (
            <button
              type="button"
              data-part="renew"
              onClick={reloadPage}
              title="프로그램이 새 버전으로 바뀌었어요. 새로 고치면 새 화면이 열려요. 적다 만 것은 사라져요."
              className={collapsed ? cn(railItem, "mb-1") : "flex h-[42px] shrink-0 items-center gap-[9px] rounded-[11px] bg-forest2 px-3 font-semibold text-on transition-colors duration-150 ease-out hover:bg-forest3"}
            >
              <Icon name="refresh" size={collapsed ? 22 : 18} className="text-leaf" />
              {collapsed ? "새 버전" : "새 버전으로 새로 고침"}
            </button>
          )}
          {whatsNew.waiting && (
            <button
              type="button"
              data-part="news"
              onClick={whatsNew.ask}
              title="업데이트하면서 바뀐 점이 있어요."
              className={collapsed ? cn(railItem, "mb-1") : "flex h-[42px] shrink-0 items-center gap-[9px] rounded-[11px] px-3 font-semibold text-on-soft transition-colors duration-150 ease-out hover:bg-forest2/60 hover:text-on"}
            >
              <Icon name="info" size={collapsed ? 22 : 18} className="text-leaf" />
              바뀐 점
            </button>
          )}
          {collapsed ? (
            <>
              <div className="mb-1 flex flex-col items-center gap-1.5">
                {foldButton}
                {lockButton}
              </div>
              <Link
                to={mePath}
                data-part="me"
                aria-current={onMe ? "page" : undefined}
                title={`${name} · ${role}`}
                className={cn(
                  "relative mt-1 flex size-8 touch:after:absolute touch:after:-inset-1.5 items-center justify-center rounded-[10px] bg-leaf text-[15px] font-extrabold text-forest",
                  // 메뉴에서 고른 줄처럼 밝은 숲색 바탕을 두른다. 잎색 선은 키보드 초점의 것이라 쓰지 않는다.
                  onMe && "ring-[7px] ring-forest2",
                )}
              >
                <span aria-hidden>{initialOf(name)}</span>
                {meLabel}
              </Link>
            </>
          ) : (
            <div className="mt-1.5 flex items-center gap-2 border-t border-on/15 pt-2.5 pl-1">
              <Link
                to={mePath}
                data-part="me"
                aria-current={onMe ? "page" : undefined}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2 rounded-[10px] py-1 pr-1 pl-0.5 transition-colors duration-150 ease-out hover:bg-forest2/60",
                  onMe && "bg-forest2",
                )}
              >
                <span aria-hidden className="flex size-[30px] shrink-0 items-center justify-center rounded-[10px] bg-leaf text-[15px] font-extrabold text-forest">
                  {initialOf(name)}
                </span>
                <span aria-hidden className="flex min-w-0 flex-col leading-tight">
                  <b className="truncate text-[14px]">{name}</b>
                  <small className="truncate text-[12px] tracking-[-0.02em] text-on-soft">
                    {role}
                  </small>
                </span>
                {meLabel}
              </Link>
              <div className="flex shrink-0 gap-0.5">
                {lockButton}
                {foldButton}
              </div>
            </div>
          )}
        </div>
      </aside>
      <main id="main" tabIndex={-1} className="relative min-w-0 flex-1 overflow-x-clip px-[22px] pt-[18px] pb-[calc(18px+var(--below,0px))] outline-none">
        <Curtain tab={tab} view={viewOf(pathname, isManager, extras)}>
          <Outlet />
        </Curtain>
      </main>
      {whatsNew.dialog}
      <QuickFind open={finding} onOpenChange={setFinding} manager={isManager} returnTo={() => findFrom.current} />
    </div>
  );
}
