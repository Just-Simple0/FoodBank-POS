import { Dialog } from "radix-ui";
import { useEffect, useId, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/cn";
import { canMove, clearLeaving, DUR, EASE_DRAWER, keepScroll, leaveBehind, play } from "../lib/motion";
import { BeforeChange } from "./BeforeChange";
import { IconButton } from "./Button";
import { Icon } from "./Icon";

/**
 * 창 높이를 채우는 화면(4판): 제목 줄은 그대로 두고 표와 판이 화면 아래까지 차서 안에서만 넘긴다.
 * 창이 아주 낮으면 560px까지만 줄이고 화면째 스크롤한다. 앞뒤 18px은 AppShell의 본문 여백.
 */
export function FillPage({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex h-[max(560px,calc(100dvh-36px))] min-h-0 flex-col", className)}>{children}</div>;
}

/** 화면 오른쪽 끝을 막 벗어난 자리까지의 거리. AppShell의 본문이 넘친 쪽을 잘라 가로 스크롤은 생기지 않는다. */
const offscreen = (box: HTMLElement, left: number) => (box.closest("main") ?? box).getBoundingClientRect().right - left + 8;

/**
 * 왼쪽 목록 + 오른쪽 판(600px). panel이 없으면 목록이 다 쓴다.
 * 창이 1200px보다 좁으면(FHD 반 화면) 나란히 두지 않고, 판이 열린 동안 목록 자리를 판이 쓴다.
 *
 * 판은 화면 오른쪽 끝에서 밀려 들어오고 나가며, 목록의 오른쪽 끝이 그 앞에서 같은 빠르기로 물러나고 따라 나온다.
 * 목록 자체는 곧바로 끝 모습으로 짠다(표를 장면마다 다시 짜지 않게). 그 위에서 자르는 자리(clip-path)와 칸의 자리(transform)만 움직인다.
 */
export function SplitView({ panel, children, className }: { panel: ReactNode; children: ReactNode; className?: string }) {
  const open = !!panel;
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const before = useRef<ListBefore | null>(null);
  // 이 화면이 떠 있는 동안에만 움직인다: 처음부터 판이 열린 주소로 왔거나 다른 화면으로 떠날 때는 그대로.
  // 안쪽의 효과가 먼저 돌아서 처음 그릴 때는 아직 false이고, 정리는 바깥이 먼저라 떠날 때도 false다.
  const settled = useRef(false);
  useLayoutEffect(() => {
    settled.current = true;
    return () => {
      settled.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const was = before.current;
    before.current = null;
    if (was && box.current && list.current) joinList(was, list.current, box.current, open);
  }, [open]);

  return (
    <BeforeChange
      of={open}
      onChange={() => {
        before.current = list.current && canMove() ? captureList(list.current) : null;
      }}
    >
      <div ref={box} className={cn("relative grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-5", open && "min-[1200px]:grid-cols-[minmax(0,1fr)_600px]", className)}>
        <div ref={list} className={cn("relative z-[1] flex min-h-0 min-w-0 flex-col gap-3.5", open && "max-[1199px]:hidden")}>
          {children}
        </div>
        {open && (
          <PanelSlot box={box} settled={settled}>
            {panel}
          </PanelSlot>
        )}
      </div>
    </BeforeChange>
  );
}

interface ListBefore {
  at: DOMRect;
  /** 칸과 도구 줄 조각이 있던 자리. 같은 요소가 남아 있으면 거기서부터 옮겨 온다. */
  places: Map<Element, DOMRect>;
  /** 바뀌기 전 목록의 그림과, 진짜 요소마다 그림 속의 짝. */
  copy: HTMLElement;
  pairs: Map<Element, HTMLElement>;
  restore: () => void;
}

const toolsOf = (list: HTMLElement) => [...list.children].filter((el) => !(el.matches("table") || el.querySelector("table"))).flatMap((el) => [...el.children]);
/** 보이는 줄의 칸. 스크롤로 가려진 줄은 움직여도 보이지 않으니 뺀다. */
function cellsOf(list: HTMLElement): Element[] {
  const view = list.getBoundingClientRect();
  return [...list.querySelectorAll("tr")]
    .filter((tr) => {
      const r = tr.getBoundingClientRect();
      return r.bottom > view.top && r.top < view.bottom;
    })
    .flatMap((tr) => [...tr.children]);
}

function captureList(list: HTMLElement): ListBefore {
  const places = new Map<Element, DOMRect>();
  for (const el of [...cellsOf(list), ...toolsOf(list)]) {
    const r = el.getBoundingClientRect();
    if (r.width > 0) places.set(el, r);
  }
  const copy = list.cloneNode(true) as HTMLElement;
  const from = [...list.querySelectorAll<HTMLElement>("*")];
  const to = [...copy.querySelectorAll<HTMLElement>("*")];
  // 고른 값은 cloneNode가 옮기지 않는다.
  from.forEach((n, i) => n instanceof HTMLSelectElement && ((to[i] as HTMLSelectElement).selectedIndex = n.selectedIndex));
  return { at: list.getBoundingClientRect(), places, copy, pairs: new Map(from.map((n, i) => [n, to[i]!])), restore: keepScroll(list, copy) };
}

/** 오른쪽만 자른다. 나머지는 그림자와 초점 테두리만큼 남긴다. */
const clip = (right: number, radius = 16) => ({ clipPath: `inset(-8px ${right}px -8px -8px round 0 ${radius}px ${radius}px 0)` });

function joinList(was: ListBefore, list: HTMLElement, box: HTMLElement, open: boolean) {
  const now = list.getBoundingClientRect();
  const ms = open ? DUR.panel : DUR.panelOut;
  if (!open) clearLeaving(box);
  // 좁은 창: 열 때는 판이 목록 자리를 통째로 덮고, 닫을 때는 있던 목록이 드러난다.
  if (now.width === 0) {
    leaveBehind(was.copy, box, was.at, [{}, {}], ms, undefined, 0);
    return was.restore();
  }
  if (was.at.width === 0) return;

  // 판에 밀리고 따라 나오듯, 넓은 쪽 모습의 오른쪽 끝을 판과 같은 빠르기로 자른다.
  const cells = cellsOf(list);
  const sameRows = cells.every((el) => {
    const r = was.places.get(el);
    return !r || Math.abs(r.top - el.getBoundingClientRect().top) < 1;
  });
  if (open) {
    leaveBehind(was.copy, box, was.at, [clip(-8), clip(was.at.width - now.width)], ms, EASE_DRAWER, 0);
    was.restore();
  } else play(list, [clip(now.width - was.at.width), clip(-8)], ms, EASE_DRAWER);

  // 줄 높이가 달라지는 표(제공 내역)는 칸을 옮기면 엇갈려 보인다. 표만 두 모습을 짧게 갈아 끼우고, 도구 줄은 다른 화면처럼 옮긴다.
  const swap = !sameRows || !cells.some((el) => was.places.has(el));
  const tools = toolsOf(list);
  if (swap && open) {
    for (const part of list.children) if (part.querySelector("table")) play(part, [{ opacity: 0 }, { opacity: 1 }], DUR.fast);
    // 판이 덮기 전 옆에 남는 자리에 옛 줄이나 없어진 도구가 보이지 않게 그림의 글은 함께 옅어진다(바탕은 남는다).
    for (const el of was.places.keys()) {
      const twin = was.pairs.get(el);
      if (!twin || tools.includes(el)) continue;
      twin.style.opacity = "0";
      play(twin, [{ opacity: 1 }, { opacity: 0 }], DUR.fast);
    }
  } else if (swap) {
    // 옮겨 가는 도구가 그림에도 남아 있으면 두 벌로 겹쳐 보인다.
    for (const el of tools) {
      const twin = was.pairs.get(el);
      if (twin) twin.style.opacity = "0";
    }
    leaveBehind(was.copy, box, was.at, [{}, { opacity: 0 }], DUR.fast, undefined, 1);
    was.restore();
  }

  // 고른 줄의 바탕이 자른 자리에서 끊기지 않게.
  if (open) for (const tr of list.querySelectorAll('tr[aria-selected="true"]')) was.pairs.get(tr)?.classList.add("bg-sprout");
  let last: Animation | null = null;
  /** 열마다 제목 칸의 움직임. */
  const heads: { frames: Keyframe[]; a: Animation }[] = [];
  const move = (el: Element, frames: Keyframe[], ease?: typeof EASE_DRAWER) => {
    const a = play(el, frames, ms, ease);
    if (a && el instanceof HTMLTableCellElement && el.closest("thead")) heads[el.cellIndex] = { frames, a };
    return a;
  };
  for (const el of [...(swap ? [] : cells), ...tools]) {
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    const from = was.places.get(el);
    if (!from) {
      last = move(el, [{ opacity: 0 }, { opacity: 1 }]);
      continue;
    }
    // 글이 붙은 쪽(오른쪽으로 맞춘 칸은 오른쪽 끝)을 맞춘다.
    const dx = getComputedStyle(el).textAlign === "right" ? from.right - r.right : from.left - r.left;
    // 도구 줄은 폭이 바뀌며 다음 줄로 넘어가기도 한다.
    const dy = tools.includes(el) ? from.top - r.top : 0;
    const twin = open ? was.pairs.get(el) : undefined;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      last = move(el, [{ transform: Math.abs(dy) > 0.5 ? `translate(${dx}px, ${dy}px)` : `translateX(${dx}px)` }, { transform: "none" }], EASE_DRAWER);
      // 옮겨 가는 것이 둘로 보이지 않게 그림 쪽은 감춘다.
      if (twin) twin.style.opacity = "0";
    } else if (!el.matches("td, th") && Math.abs(from.width - r.width) > 0.5) {
      // 폭만 바뀐 것(찾기 칸)은 넓은 쪽을 잘라, 옆의 것이 옮겨 가는 만큼 줄고 늘게.
      const cut = Math.abs(from.width - r.width);
      if (from.width < r.width) play(el, [clip(cut, 13), clip(-8, 13)], ms, EASE_DRAWER);
      else if (open) play(twin, [clip(-8, 13), clip(cut, 13)], ms, EASE_DRAWER);
      else {
        // 닫으면서 좁아지는 것은 넓은 옛 모습이 화면에 없다. 그림에서 그 칸만 꺼내 위에서 줄인다.
        const wide = was.pairs.get(el);
        if (wide) leaveBehind(wide, box, from, [clip(-8, 13), clip(cut, 13)], ms, EASE_DRAWER, 1);
      }
    }
  }
  // 닫힌 뒤 새로 들어온 줄(방금 추가한 것)은 같은 열의 제목 칸을 따라 옮겨, 혼자 먼저 가 있지 않게 한다.
  const body = list.querySelector("tbody");
  if (!open && body && last) {
    const follow = (tr: Node) => {
      if (!(tr instanceof HTMLTableRowElement)) return;
      for (const td of tr.cells) {
        const head = heads[td.cellIndex];
        const a = head && !was.places.has(td) ? play(td, head.frames, ms, EASE_DRAWER) : null;
        if (a) a.currentTime = head!.a.currentTime;
      }
    };
    const born = new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach(follow)));
    born.observe(body, { childList: true });
    setTimeout(() => born.disconnect(), ms);
    // 닫히는 것과 같은 때에 이미 들어와 있기도 하다. 위에서 스며 나오게 한 것 위에 옮기기를 덧입힌다.
    for (const tr of new Set(cells.map((c) => c.parentElement!))) if (![...tr.children].some((c) => was.places.has(c))) follow(tr);
  }
  // 옮겨 오는 칸이 잠깐 바깥에 걸쳐도 가로 스크롤 막대가 생기지 않게.
  const scroller = list.querySelector("table")?.parentElement;
  if (last && scroller) {
    scroller.style.overflowX = "hidden";
    last.onfinish = last.oncancel = () => scroller.style.removeProperty("overflow-x");
  }
}

/** 판의 자리. 판이 있는 동안 그대로라, 다른 줄을 열어 내용만 바뀔 때는 움직이지 않는다. */
function PanelSlot({ box, settled, children }: { box: RefObject<HTMLDivElement | null>; settled: RefObject<boolean>; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // 처음부터 판이 열려 있었으면 바깥 상자는 아직 이어지지 않았다. 나갈 때는 있으니 그때 다시 본다.
    const b = box.current;
    if (b && settled.current && canMove()) {
      // 나가던 판이 있으면 그 자리에서 되돌아 들어온다.
      const leaving = b.querySelector<HTMLElement>(":scope > [data-panel-slot][data-leaving]");
      const { left } = el.getBoundingClientRect();
      const from = leaving ? leaving.getBoundingClientRect().left - left : offscreen(b, left);
      clearLeaving(b);
      play(el, [{ transform: `translateX(${from}px)` }, { transform: "none" }], DUR.panel, EASE_DRAWER);
    }
    return () => {
      const b = box.current;
      if (!settled.current || !b || !canMove()) return;
      const at = el.getBoundingClientRect();
      const restore = keepScroll(el);
      // 지워지기 직전이다. React가 지운 뒤 그림으로만 되돌려 놓는다. 정말 지워지지 않았으면(StrictMode의 되감기) 아무 일도 하지 않는다.
      queueMicrotask(() => {
        if (el.isConnected || !b.isConnected) return;
        leaveBehind(el, b, at, [{ transform: "none" }, { transform: `translateX(${offscreen(b, at.left)}px)` }], DUR.panelOut, EASE_DRAWER, 2);
        restore();
      });
    };
  }, [box, settled]);
  return (
    // 목록(1)과 걷히는 그림(0)보다 위.
    <div ref={ref} data-panel-slot className="relative z-[2] grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]">
      {children}
    </div>
  );
}

interface SidePanelProps {
  title: string;
  description?: ReactNode;
  /** 닫기(×, Esc). 고친 것이 있으면 부르는 쪽이 bar로 한 번 더 묻는다. */
  onClose: () => void;
  /** 주 단추(Ctrl+Enter). 있으면 판이 form이 되고, 주 단추는 type="submit"으로 둔다. 그 단추가 막혀 있거나 처리 중이면 부르지 않는다. */
  onSubmit?: () => void;
  /** Esc가 닫기와 다른 일을 할 때(적는 곳으로, 고치지 않기 등). 없으면 onClose. 떠 있는 판(floating)에서도 같다. */
  onEscape?: () => void;
  /** 둘째 단추(「하나 더」, Alt+Enter). 확인 띠가 떠 있으면 부르지 않는다. */
  onMore?: () => void;
  /** 제목 아래(안내 띠, 적어 둔 줄 등). 스크롤하지 않는다. */
  top?: ReactNode;
  children: ReactNode;
  /** 본문이 무엇을 보여 주는지. 받아 와서 채워지거나 바뀌면 본문이 스며 나온다(받는 중이면 비운다). */
  shown?: string | number | null;
  /** 단추 줄 바로 위 안내. */
  info?: ReactNode;
  /** 아래 단추 줄. 왼쪽 단추, 오른쪽 묶음 둘을 준다. */
  footer?: ReactNode;
  /** 있으면 단추 줄 대신 보이는 확인 띠(PanelBar). */
  bar?: ReactNode;
  /** 다른 화면 위에 띄울 때(전체 찾기에서 연 고객·상품). 가림막과 함께 오른쪽에 뜨고 초점을 가둔다. */
  floating?: boolean;
  /** floating일 때 닫힌 뒤 초점을 둘 곳. */
  restoreFocus?: () => void;
  /** 열릴 때 처음 초점을 둘 곳. 없으면 판의 첫 입력 칸, 그것도 없으면 판 자체. */
  initialFocus?: () => HTMLElement | null;
  className?: string;
}

const FOCUSABLE = "input:not([type=hidden]):not(:disabled), select:not(:disabled), textarea:not(:disabled)";

/** 이 판 위에 다른 창(Modal, 확인 창, 펼친 목록)이 떠 있으면 단축키를 넘기지 않는다. */
function coveredBy(panel: HTMLElement | null): boolean {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')].some((d) => d !== panel && !d.contains(panel) && d.dataset.state !== "closed");
}

/** 주 단추(type="submit")가 막혀 있거나(값이 틀림) 처리 중이면 단축키도 같이 막는다. */
function submitBlocked(panel: HTMLElement | null): boolean {
  const b = panel?.querySelector<HTMLButtonElement>('button[type="submit"]');
  return !!b && (b.disabled || b.getAttribute("aria-disabled") === "true");
}

/**
 * 오른쪽 판(4판): 보기·고치기·추가를 창 대신 목록 옆에서 한다. 목록은 그대로 보이고 눌러 바꿀 수 있다.
 * Esc는 닫기, Ctrl+Enter는 주 단추. 두 키는 초점이 목록에 있어도 듣는다.
 */
export function SidePanel(props: SidePanelProps) {
  const { floating = false, onClose, restoreFocus, initialFocus } = props;
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();

  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const scrim = useRef<HTMLDivElement>(null);

  // 목록 옆 판은 열릴 때 스스로 초점을 받는다(떠 있는 판은 아래 Dialog가 한다). 다른 고객으로 바꿀 때는 부르는 쪽이 key로 새로 연다.
  useEffect(() => {
    // 확인 띠를 띄운 채 열리면 띠의 안전한 단추가 이미 초점을 가졌다(autoFocus). 뒤에 깔린 칸으로 빼앗지 않는다.
    if (floating || (latest.current.bar && ref.current?.contains(document.activeElement))) return;
    const el = latest.current.initialFocus?.() ?? ref.current?.querySelector<HTMLElement>(FOCUSABLE) ?? ref.current;
    el?.focus();
  }, [floating]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || coveredBy(ref.current)) return;
      if (e.key === "Escape" && !latest.current.floating) {
        e.preventDefault();
        (latest.current.onEscape ?? latest.current.onClose)();
      } else if (e.key === "Enter" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && latest.current.onMore) {
        e.preventDefault();
        if (!latest.current.bar) latest.current.onMore();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && latest.current.onSubmit && !latest.current.bar) {
        e.preventDefault();
        if (!submitBlocked(ref.current)) latest.current.onSubmit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!floating)
    return (
      <aside
        ref={ref}
        tabIndex={-1}
        aria-labelledby={titleId}
        className={cn("side-panel flex min-h-0 min-w-0 flex-col rounded-panel bg-surface shadow-card outline-none", props.className)}
      >
        <PanelBody {...props} titleId={titleId} titleTag="h2" />
      </aside>
    );

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        {/* 찾기 창의 가림막이 있던 자리를 이어받는다. 다시 옅은 데서 시작하면 화면이 한 번 번쩍인다. */}
        <Dialog.Overlay ref={scrim} className="fixed inset-0 z-40 bg-scrim" />
        <Dialog.Content
          ref={(el) => {
            ref.current = el;
          }}
          aria-labelledby={titleId}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            const el = initialFocus?.() ?? ref.current?.querySelector<HTMLElement>(FOCUSABLE);
            if (el) {
              e.preventDefault();
              el.focus();
            }
          }}
          onEscapeKeyDown={(e) => {
            if (!props.onEscape) return;
            e.preventDefault();
            props.onEscape();
          }}
          onCloseAutoFocus={(e) => {
            if (restoreFocus) {
              e.preventDefault();
              restoreFocus();
            }
          }}
          className={cn(
            "side-panel panel-in fixed inset-y-[18px] right-[22px] z-50 flex w-[min(600px,calc(100vw-44px))] flex-col rounded-panel bg-surface shadow-dialog outline-none",
            props.className,
          )}
        >
          <FloatingLeave panel={ref} scrim={scrim} />
          <PanelBody {...props} titleId={titleId} titleTag="dialog" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 떠 있는 판은 부르는 쪽이 통째로 지운다. 나가는 모습만 그림으로 남긴다(가림막도 함께 옅어진다). */
function FloatingLeave({ panel, scrim }: { panel: RefObject<HTMLElement | null>; scrim: RefObject<HTMLElement | null> }) {
  // 지워질 때는 바깥의 ref가 먼저 비므로 떠 있는 동안 적어 둔다.
  const shown = useRef<[HTMLElement, HTMLElement] | null>(null);
  useEffect(() => {
    if (panel.current && scrim.current) shown.current = [panel.current, scrim.current];
  });
  useLayoutEffect(
    () => () => {
      if (!shown.current || !canMove()) return;
      const [el, back] = shown.current;
      const at = el.getBoundingClientRect();
      const restore = keepScroll(el);
      queueMicrotask(() => {
        if (el.isConnected) return;
        const { body } = document;
        leaveBehind(back, body, new DOMRect(0, 0, window.innerWidth, window.innerHeight), [{}, { opacity: 0 }], DUR.panelOut, undefined, 40);
        leaveBehind(el, body, at, [{ transform: "none" }, { transform: `translateX(${window.innerWidth - at.left + 8}px)` }], DUR.panelOut, EASE_DRAWER, 50);
        restore();
      });
    },
    [],
  );
  return null;
}

function PanelBody({ title, description, onClose, onSubmit, top, children, shown, info, footer, bar, titleId, titleTag }: SidePanelProps & { titleId: string; titleTag: "h2" | "dialog" }) {
  const titleClass = "text-[20px] leading-snug font-extrabold tracking-[-0.02em] text-forest";
  const content = useRef<HTMLDivElement>(null);
  const showed = useRef(shown);
  useLayoutEffect(() => {
    if (showed.current === shown) return;
    showed.current = shown;
    if (shown != null) play(content.current, [{ opacity: 0 }, { opacity: 1 }], DUR.base);
  }, [shown]);
  const inner = (
    <>
      {top && <div className="mx-6 mt-2 flex shrink-0 flex-col items-stretch gap-2">{top}</div>}
      <div ref={content} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 pt-3 pb-3">{children}</div>
      {info && <div className="mr-5 mb-2.5 ml-6 shrink-0">{info}</div>}
      {bar ? (
        <div className="shrink-0 pt-1.5 pr-5 pb-[18px] pl-6">{bar}</div>
      ) : (
        footer && <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line2 pt-3.5 pr-5 pb-[18px] pl-6">{footer}</div>
      )}
    </>
  );
  return (
    <>
      <div className="flex shrink-0 items-start justify-between gap-3 pt-[18px] pr-5 pb-1.5 pl-6">
        <div className="min-w-0">
          {titleTag === "h2" ? (
            <h2 id={titleId} className={titleClass}>
              {title}
            </h2>
          ) : (
            <Dialog.Title id={titleId} className={titleClass}>
              {title}
            </Dialog.Title>
          )}
          {description && <div className="keep-lines mt-[3px] text-[13.5px] text-mut">{description}</div>}
        </div>
        <IconButton icon="x" label="닫기" onClick={onClose} />
      </div>
      {onSubmit ? (
        <form
          noValidate
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (!bar) onSubmit();
          }}
          // 바코드 리더기나 습관으로 누른 Enter가 저장하지 않게, 한 줄 칸의 Enter는 다음 칸으로만 간다. 저장은 Ctrl+Enter.
          onKeyDown={nextFieldOnEnter}
        >
          {inner}
        </form>
      ) : (
        inner
      )}
    </>
  );
}

/** 한 줄 입력 칸에서 Enter를 누르면 같은 form의 다음 칸으로 옮긴다(마지막 칸이면 그대로). 직접 처리한 Enter는 건드리지 않는다. */
export function nextFieldOnEnter(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  const el = e.target;
  if (!(el instanceof HTMLInputElement) || ["submit", "button", "checkbox"].includes(el.type)) return;
  e.preventDefault();
  const fields = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((f) => !(f instanceof HTMLInputElement && f.type === "radio" && !f.checked));
  const next = fields[fields.indexOf(el) + 1];
  next?.focus();
  if (next instanceof HTMLInputElement && next.type !== "radio" && next.type !== "checkbox") next.select();
}

/**
 * 판 아래의 확인 띠(4판): 단추 줄 자리를 바꿔, 창을 띄우지 않고 그 자리에서 묻는다(버릴까요, 이미 있어요 등).
 * 처음 초점은 안전한 쪽 단추에 둔다(그 단추에 autoFocus).
 */
export function PanelBar({ title, items, children, tone = "yellow" }: { title: string; items?: readonly ReactNode[]; children: ReactNode; tone?: "yellow" | "red" }) {
  const id = useId();
  return (
    <div
      role="group"
      aria-labelledby={id}
      className={cn("bar-in flex flex-col gap-2.5 rounded-[15px] px-4 py-3.5", tone === "red" ? "bg-redbg text-red" : "bg-warnbg text-warn2")}
    >
      <p id={id} role="alert" className="flex items-center gap-2 text-[16px] font-bold">
        <Icon name="alert" size={20} />
        {title}
      </p>
      {items && items.length > 0 && (
        <ul className="flex list-disc flex-col gap-[3px] pl-5 text-[13.5px]">
          {items.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap justify-end gap-2">{children}</div>
    </div>
  );
}
