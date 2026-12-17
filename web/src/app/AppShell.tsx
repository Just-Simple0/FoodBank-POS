import { NavLink, Outlet } from "react-router";
import { useOpenNotificationCount } from "../api/admin";
import { displayNameOf, ROLE_LABEL } from "../api/me";
import { cn } from "../lib/cn";
import { useActiveMe } from "./Gate";
import { NAV } from "./nav";

const itemBase =
  "relative flex h-10 shrink-0 items-center gap-2 rounded-ctl px-3 text-[15px] font-semibold transition-colors duration-150 ease-out " +
  "focus-visible:outline-grain md:h-11";

function itemClass({ isActive }: { isActive: boolean }) {
  return cn(
    itemBase,
    isActive
      ? "bg-white/12 text-white before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-full before:bg-grain max-md:before:hidden"
      : "text-forest-ink/80 hover:bg-white/6 hover:text-white",
  );
}

export function AppShell() {
  const me = useActiveMe();
  const isManager = me.user.role === "manager";
  const open = useOpenNotificationCount(isManager);
  const items = NAV.filter((n) => !n.managerOnly || isManager);

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[13.5rem_1fr]">
      <a
        href="#main"
        className="fixed top-2 left-2 z-50 -translate-y-20 rounded-ctl bg-paper px-3 py-2 font-semibold focus:translate-y-0"
      >
        본문으로 건너뛰기
      </a>
      <aside className="bg-forest text-forest-ink md:sticky md:top-0 md:flex md:h-dvh md:flex-col">
        <div className="flex items-center justify-between px-5 pt-4 pb-3 md:block md:pt-6 md:pb-6">
          <p translate="no" className="text-[17px] font-bold tracking-tight text-white">
            FoodBank POS
          </p>
          <NavLink to="/me" className="max-w-[50%] truncate text-sm font-semibold text-forest-ink/80 hover:text-white md:hidden">
            {displayNameOf(me)}
          </NavLink>
        </div>
        <nav aria-label="메뉴" className="px-3 pb-3 md:flex-1">
          <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {items.map((n) => (
              <li key={n.to}>
                <NavLink to={n.to} end={n.to === "/"} className={itemClass}>
                  {n.label}
                  {n.to === "/admin" && open.data !== undefined && open.data > 0 && " "}
                  {n.to === "/admin" && open.data !== undefined && open.data > 0 && (
                    <span className="num ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-grain px-1.5 text-xs font-bold text-grain-ink">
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
        <div className="hidden border-t border-white/10 px-3 py-3 md:block">
          <NavLink to="/me" className={(s) => cn(itemClass(s), "h-auto flex-col items-start gap-0 py-2.5 md:h-auto")}>
            <span className="max-w-full truncate text-white">{displayNameOf(me)}</span>
            <span className="text-[13px] font-medium text-forest-ink/70">{ROLE_LABEL[me.user.role]} · 내 정보</span>
          </NavLink>
        </div>
      </aside>
      <main id="main" tabIndex={-1} className="min-w-0 px-5 py-6 outline-none md:px-10 md:py-9">
        <Outlet />
      </main>
    </div>
  );
}
