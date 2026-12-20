import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import { useOpenNotificationCount } from "../api/admin";
import { displayNameOf, ROLE_LABEL } from "../api/me";
import { Icon, GiftBox } from "../components/Icon";
import { cn } from "../lib/cn";
import { useActiveMe } from "./Gate";
import { useLockNow } from "./PinScreens";
import { NAV } from "./nav";

/** 옆 줄 너비. 짧은 알림을 본문 가운데에 띄우려고 절반만큼 옮긴다. */
const RAIL_WIDTH = 84;

const railItem =
  "relative flex w-16 flex-col items-center gap-1 rounded-[13px] pt-[9px] pb-2 text-[12.5px] leading-none font-semibold text-on-soft transition-colors duration-150 ease-out hover:bg-forest2/60 hover:text-on";

function navClass({ isActive }: { isActive: boolean }) {
  return cn(railItem, isActive && "bg-forest2 font-extrabold text-on [&_svg]:text-leaf");
}

/** 이름의 첫 글자(옆 줄 맨 아래 동그라미). */
export function initialOf(name: string): string {
  return [...name.trim()][0]?.toUpperCase() ?? "?";
}

/**
 * 화면 틀(4판): 왼쪽 좁은 옆 줄(아이콘 + 이름) + 본문. 위에 메뉴를 두지 않아 창구의 담은 물품 표가 한 줄이라도 더 보인다.
 * 관리 메뉴는 책임자만, 옆에 확인 안 한 알림 수. 메인 PC에서 고른 직원으로 쓰는 중이면 잠금 단추.
 */
export function AppShell() {
  const me = useActiveMe();
  const isManager = me.user.role === "manager";
  const open = useOpenNotificationCount(isManager);
  const items = NAV.filter((n) => !n.managerOnly || isManager);
  const lockNow = useLockNow();
  const [locking, setLocking] = useState(false);
  const name = displayNameOf(me);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--toast-shift", `${RAIL_WIDTH / 2}px`);
    return () => {
      root.style.removeProperty("--toast-shift");
    };
  }, []);

  return (
    <div className="flex min-h-dvh">
      <a
        href="#main"
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-ctl bg-surface px-3 py-2 font-semibold focus:translate-y-0"
      >
        본문으로 건너뛰기
      </a>
      <aside
        style={{ width: RAIL_WIDTH }}
        className="on-dark sticky top-0 flex h-dvh shrink-0 flex-col items-center gap-1 overflow-y-auto bg-forest pt-3.5 pb-3 text-on"
      >
        <p translate="no" title="FoodBank POS" className="mb-2.5">
          <GiftBox size={30} />
          <span className="sr-only">FoodBank POS</span>
        </p>
        <nav aria-label="메뉴">
          <ul className="flex flex-col gap-1">
            {items.map((n) => (
              <li key={n.to}>
                <NavLink to={n.to} end={n.to === "/"} className={navClass}>
                  <Icon name={n.icon} size={22} />
                  {n.label}
                  {n.to === "/admin" && open.data !== undefined && open.data > 0 && " "}
                  {n.to === "/admin" && open.data !== undefined && open.data > 0 && (
                    <span className="num absolute top-[5px] right-[9px] inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-carrot px-1 text-[10.5px] font-extrabold text-ink">
                      <span className="sr-only">확인 안 한 알림</span>
                      {` ${open.data > 99 ? "99+" : open.data}`}
                      <span className="sr-only">건</span>
                    </span>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <span className="flex-1" />
        {/* 메인 PC(공용 계정의 기기)에서 고른 직원으로 쓰는 중이면 잠금. 누르면 직원 고르기로 돌아간다. */}
        {me.pin && (
          <button
            type="button"
            disabled={locking}
            onClick={async () => {
              setLocking(true);
              try {
                await lockNow();
              } finally {
                setLocking(false);
              }
            }}
            className={cn(railItem, "disabled:opacity-60")}
          >
            <Icon name="lock" size={20} />
            잠금
          </button>
        )}
        <NavLink
          to="/me"
          title={`${name} · ${ROLE_LABEL[me.user.role]}`}
          className={({ isActive }) =>
            cn(
              "mt-1.5 flex size-8 items-center justify-center rounded-[10px] bg-leaf text-[15px] font-extrabold text-forest",
              isActive && "outline-2 outline-offset-3 outline-leaf",
            )
          }
        >
          <span aria-hidden>{initialOf(name)}</span>
          <span className="sr-only">
            내 정보: {name}, {ROLE_LABEL[me.user.role]}
          </span>
        </NavLink>
      </aside>
      <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-[22px] py-[18px] outline-none">
        <Outlet />
      </main>
    </div>
  );
}
