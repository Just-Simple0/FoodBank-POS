import { Dialog } from "radix-ui";
import { useEffect, useId, useLayoutEffect, useRef, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/cn";
import { asPicture, canMove, clearLeaving, DUR, EASE_DRAWER, keepScroll, leaveBehind, play, type Ease } from "../lib/motion";
import { maxWidthQuery } from "../lib/textSize";
import { BeforeChange } from "./BeforeChange";
import { IconButton } from "./Button";
import { Icon } from "./Icon";
import { LeaveImage } from "./Motion";
import { useChangeEffect } from "../lib/useChangeEffect";
import { useHoldRenew } from "../lib/useHoldRenew";
import { usePortalHost, usePutAway } from "./PortalHost";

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
 * 목록은 곧바로 끝 모습으로 짜고(표를 장면마다 다시 짜지 않게), 글이 든 옛 목록은 겹쳐 두지 않는다(moveList).
 */
export function SplitView({ panel, children, className }: { panel: ReactNode; children: ReactNode; className?: string }) {
  const open = !!panel;
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const before = useRef<ListBefore | null>(null);
  const moving = useRef<ListMove | null>(null);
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
    if (!was || !box.current || !list.current) return;
    moving.current?.played.forEach((a) => a.cancel());
    moving.current = moveList(was, list.current, box.current, open);
  }, [open]);

  return (
    <BeforeChange
      of={open}
      onChange={() => {
        before.current = list.current && canMove() ? seeList(list.current, open, moving.current) : null;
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

/** 바뀌기 바로 앞의 목록. */
interface ListBefore {
  at: DOMRect;
  /** 보이던 오른쪽 끝(목록 왼쪽에서부터). 여닫는 사이에 다시 바뀌면 그때까지 간 자리. */
  edge: number;
  cardTop: number;
  /** 도구 줄의 조각과 안내 띠가 있던 자리. */
  tools: Map<HTMLElement, DOMRect>;
  /** 표의 칸(빈 상태면 그 글)이 있던 자리. */
  texts: Map<Element, DOMRect>;
  /** 좁은 창에서 판이 덮을 때까지 뒤에 두는 옛 목록의 그림. */
  picture?: { copy: HTMLElement; restore: () => void };
}
interface ListMove {
  played: Animation[];
  /** 지금 보이는 오른쪽 끝. 다 움직였으면 null. */
  edge: () => number | null;
}

/** 목록의 흰 판(표나 빈 상태). */
const cardOf = (list: HTMLElement) => list.querySelector<HTMLElement>(".rounded-panel");
/** 흰 판 밖의 것: 안내 띠·도구 줄·고른 것 띠, 그리고 도구 줄의 조각. */
function toolsOf(list: HTMLElement): HTMLElement[] {
  const parts = ([...list.children] as HTMLElement[]).filter((el) => !el.matches(".rounded-panel") && !el.querySelector(".rounded-panel"));
  return parts.flatMap((el) => [el, ...(el.children as Iterable<HTMLElement>)]);
}
/** 보이는 줄. 스크롤로 가려진 줄은 움직여도 보이지 않으니 뺀다. */
function rowsOf(card: HTMLElement): HTMLElement[] {
  const view = card.getBoundingClientRect();
  return [...card.querySelectorAll("tr")].filter((tr) => {
    const r = tr.getBoundingClientRect();
    return r.bottom > view.top && r.top < view.bottom;
  });
}
function textsOf(card: HTMLElement): Element[] {
  const cells = rowsOf(card).flatMap((tr) => [...tr.children]);
  return cells.length ? [...cells, ...(card.querySelector("nav")?.children ?? [])] : [...card.children];
}
function placesOf<E extends Element>(all: readonly E[]): Map<E, DOMRect> {
  return new Map(all.map((el) => [el, el.getBoundingClientRect()] as const).filter(([, r]) => r.width > 0));
}

function seeList(list: HTMLElement, opening: boolean, moving: ListMove | null): ListBefore {
  const at = list.getBoundingClientRect();
  const card = cardOf(list);
  const was: ListBefore = { at, edge: moving?.edge() ?? at.width, cardTop: card?.getBoundingClientRect().top ?? 0, tools: placesOf(toolsOf(list)), texts: placesOf(card ? textsOf(card) : []) };
  if (opening && window.matchMedia(maxWidthQuery(1199)).matches) {
    const copy = list.cloneNode(true) as HTMLElement;
    // 고른 값은 cloneNode가 옮기지 않는다.
    const to = copy.querySelectorAll("select");
    list.querySelectorAll("select").forEach((n, i) => (to[i]!.selectedIndex = n.selectedIndex));
    was.picture = { copy, restore: keepScroll(list, copy) };
  }
  return was;
}

/**
 * 오른쪽만 자른다. 나머지는 그림자만큼 남긴다. 모서리는 위아래로 8px 밖에서 시작하므로, 흰 판의 끝에서 16px로 둥글어 보이게 옆으로 길게 둥글린다.
 */
const clip = (right: number) => ({ clipPath: `inset(-8px ${right || -8}px -8px -8px round 0 40px 40px 0 / 0 24px 24px 0)` });
/** 안내 띠(rounded-note)의 오른쪽을 자른다. */
const clipBand = (right: number) => ({ clipPath: `inset(0px ${right}px 0px 0px round 12px)` });
/** 두 자리가 겹치는지. */
const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const FADE: Keyframe[] = [{ opacity: 0 }, { opacity: 1 }];
/** 있던 글이 새 자리로 갈 때. 0에서 시작하면 한 장면 동안 표가 비어 번쩍인다. */
const SOFT: Keyframe[] = [{ opacity: 0.45 }, { opacity: 1 }];
const middle = (r: DOMRect | undefined) => (r ? r.top + r.height / 2 : 0);
/** 움직이는 내내 그대로 두는 모습. */
const hold = (style: Keyframe): Keyframe[] => [style, style];

/**
 * 목록을 여닫힌 모습으로 잇는다. 목록은 이미 끝 모습이고 하나뿐이다. 옛 목록을 겹쳐 놓고 맞추면 줄 수·열 폭·스크롤 막대가 하나만 달라도 두 벌로 보인다.
 * - 닫을 때: 넓은 새 목록의 오른쪽을 판이 나가는 만큼 드러낸다.
 * - 열 때: 좁은 새 목록 뒤에 글 없는 바탕(줄·머리줄의 띠)만 옛 폭으로 깔고, 판이 들어오는 만큼 줄인다.
 * - 제자리에 있는 글은 가만히 두고, 자리가 바뀐 글은 새 자리에서 반쯤 보이는 데서부터 또렷해진다. 옛 자리에서 미끄러지게 하면 줄 높이나 열 폭이 달라지는 표에서 글끼리 겹친다. 도구 줄의 조각은 옛 자리에서 옮겨 온다.
 * - 새로 생기는 조각은 그 자리를 아직 지나는 조각이 있으면 비켜난 뒤에 나타나고, 없어지는 조각은 그 자리로 오는 조각이 있으면 먼저 걷힌다.
 */
function moveList(was: ListBefore, list: HTMLElement, box: HTMLElement, open: boolean): ListMove | null {
  const now = list.getBoundingClientRect();
  const ms = open ? DUR.panel : DUR.panelOut;
  if (!open) clearLeaving(box);
  // 좁은 창: 열 때는 판이 목록 자리를 통째로 덮고, 닫을 때는 있던 목록이 드러난다.
  if (now.width === 0) {
    if (was.picture) {
      leaveBehind(was.picture.copy, box, was.at, [{}, {}], ms, undefined, 0);
      was.picture.restore();
    }
    return null;
  }
  if (was.at.width === 0) return null;

  const played: Animation[] = [];
  const go = (el: Element | null | undefined, frames: Keyframe[], time: number, ease?: Ease, delay?: number) => {
    const a = play(el, frames, time, ease, delay);
    if (a) played.push(a);
    return a;
  };
  // 재는 것을 먼저 다 한다. 움직이기 시작하면 자리가 달라진다.
  const tools = placesOf(toolsOf(list));
  const card = cardOf(list);
  const at = card?.getBoundingClientRect();
  const texts = placesOf(card ? textsOf(card) : []);

  let lead: Animation | null | undefined;
  if (card && at) {
    // 위의 도구 줄 높이가 달라졌으면 흰 판은 옛 높이에서 함께 옮겨 온다.
    const dy = was.cardTop - at.top;
    const down = Math.abs(dy) > 0.5 ? [{ transform: `translateY(${dy}px)` }, { transform: "none" }] : [{}, {}];
    const edge = (width: number): Keyframe[] => [{ ...clip(width - was.edge), ...down[0] }, { ...clip(width - now.width), ...down[1] }];
    if (was.edge > now.width) {
      lead = leaveBehind(sheetOf(card, at), box, new DOMRect(at.left, at.top, was.edge, at.height), edge(was.edge), ms, EASE_DRAWER, 0);
      // 바탕과 그림자는 뒤의 것 하나만 보인다. 스크롤 막대는 다 물러난 자리에 미리 서 있지 않게 끝날 때까지 감춘다.
      const bare = { backgroundColor: "transparent", boxShadow: "none" };
      go(card, [{ ...bare, ...down[0] }, { ...bare, ...down[1] }], ms, EASE_DRAWER);
      go(card.querySelector("table")?.parentElement, hold({ scrollbarColor: "transparent transparent" }), ms);
    } else lead = go(card, edge(now.width), ms, EASE_DRAWER);

    for (const [el, r] of texts) {
      const from = was.texts.get(el);
      const side = getComputedStyle(el).textAlign === "right" ? "right" : "left";
      const still = from && Math.abs(from[side] - r[side]) < 1 && Math.abs(middle(from) - was.cardTop - (middle(r) - at.top)) < 1;
      // 있던 글은 비지 않게 반쯤 보이는 데서, 새로 생긴 칸은 처음부터.
      if (!still) go(el, from ? SOFT : FADE, DUR.base);
    }
  }

  // 앞뒤로 다 있는 조각이 옛 자리와 새 자리 가운데 어디든 걸치는지.
  const stays = [...tools].filter(([el]) => el.parentElement !== list && was.tools.has(el));
  const crossed = (el: Element, r: DOMRect) => stays.some(([o, to]) => !o.contains(el) && !el.contains(o) && (overlap(was.tools.get(o)!, r) || overlap(to, r)));
  for (const [el, r] of tools) {
    const from = was.tools.get(el);
    const inside = el.parentElement !== list;
    if (!from) {
      // 줄째 새로 생겼으면 그 줄 하나로 나타난다.
      // 빠르게 시작해 느리게 앉는 곡선이라, 삼분의 일쯤이면 거의 다 비켜났다. 거기서부터 끝까지 옅게 나타나 맨 끝에 툭 생기지 않는다.
      if (!inside || was.tools.has(el.parentElement!)) {
        if (crossed(el, r)) go(el, FADE, (ms * 2) / 3, undefined, ms / 3);
        else go(el, FADE, DUR.base);
      }
      continue;
    }
    // 안내 띠는 흰 판의 오른쪽 끝과 함께 줄고 는다. 줄 때는 흰 판처럼 글 없는 바탕만 뒤에 옛 폭으로 깐다.
    if ("band" in el.dataset && Math.abs(was.edge - r.width) > 0.5) {
      if (was.edge > r.width) {
        const back = document.createElement("div");
        back.className = el.className;
        leaveBehind(back, box, new DOMRect(r.left, r.top, was.edge, r.height), [clipBand(0), clipBand(was.edge - r.width)], ms, EASE_DRAWER, 0);
        go(el, hold({ backgroundColor: "transparent" }), ms);
      } else go(el, [clipBand(r.width - was.edge), clipBand(0)], ms, EASE_DRAWER);
    }
    // 줄 자체는 폭과 높이만 달라진다. 옆으로 움직이는 것은 그 안의 조각이고, 위아래는 줄과 함께 간다.
    const row = inside ? el.parentElement! : null;
    const dx = inside ? from.left - r.left : 0;
    const dy = from.top - r.top - (row ? was.tools.get(row)!.top - tools.get(row)!.top : 0);
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) go(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], ms, EASE_DRAWER);
    else if ("grow" in el.dataset && Math.abs(from.width - r.width) > 0.5) {
      // 찾기 칸은 진짜 폭이 옛 폭에서부터 줄고 는다. 오른쪽 여백으로 하면 옆 조각의 자리는 그대로다. 줄이 둘로 넘어간 때는 여백이 줄 나눔을 바꾸니 두지 않는다.
      const oneLine = [...el.parentElement!.children].every((o) => Math.abs(middle(tools.get(o as HTMLElement) ?? r) - middle(r)) < 4);
      if (oneLine) go(el, [{ marginRight: `${r.width - from.width}px` }, { marginRight: "0px" }], ms, EASE_DRAWER);
    }
  }
  for (const [el, r] of was.tools) {
    if (list.contains(el) || (el.parentElement && was.tools.has(el.parentElement))) continue;
    leaveBehind(el, box, r, [{}, { opacity: 0 }], crossed(el, r) ? DUR.fast / 2 : DUR.fast, undefined, 0);
  }

  return {
    played,
    edge() {
      const t = lead?.effect?.getComputedTiming().progress;
      return t == null ? null : was.edge + (now.width - was.edge) * t;
    },
  };
}

/** 글 없는 목록의 바탕: 흰 판에 머리줄·줄·아래 줄의 띠만. 띠의 색과 선은 진짜 줄과 같은 클래스라 고른 줄이 두 색으로 보이지 않는다. */
function sheetOf(card: HTMLElement, at: DOMRect): HTMLElement {
  const sheet = document.createElement("div");
  sheet.className = "overflow-hidden rounded-panel bg-surface shadow-card";
  const band = (el: Element | null | undefined, className: string) => {
    if (!el) return;
    const r = el.getBoundingClientRect();
    const d = document.createElement("div");
    d.className = className;
    Object.assign(d.style, { position: "absolute", left: "0", right: "0", top: `${r.top - at.top}px`, height: `${r.height}px` });
    sheet.append(d);
    // 방금 저장해 초록으로 물들어 있는 줄이면 띠도 같은 때에 빠진다.
    for (const a of el.getAnimations?.() ?? []) {
      if (!(a.effect instanceof KeyframeEffect)) continue;
      d.animate(a.effect.getKeyframes(), a.effect.getTiming()).currentTime = a.currentTime;
    }
  };
  const head = card.querySelector("thead tr");
  for (const tr of rowsOf(card)) if (tr !== head) band(tr, tr.className);
  // 머리줄과 아래 줄은 넘겨진 줄 위에 얹힌다.
  band(head, "bg-surface2");
  band(card.querySelector("nav"), "border-t border-line bg-surface");
  return sheet;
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
  const host = usePortalHost();
  const putAway = usePutAway();

  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });

  const scrim = useRef<HTMLDivElement>(null);
  useHoldRenew(true);

  // 목록 옆 판은 열릴 때 스스로 초점을 받는다(떠 있는 판은 아래 Dialog가 한다). 다른 고객으로 바꿀 때는 부르는 쪽이 key로 새로 연다.
  useChangeEffect(() => {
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

  const beforeSwap = useKeptPanel(ref, props.shown, !floating);

  if (!floating)
    return (
      <BeforeChange of={props.shown ?? null} onChange={beforeSwap}>
        <aside
          ref={ref}
          tabIndex={-1}
          aria-labelledby={titleId}
          className={cn(
            // 화면 키보드가 올라와 있으면 보이는 높이까지만 차지해 저장 단추가 가려지지 않게 한다(lib/touch.ts).
            "side-panel flex min-h-0 touch:max-h-[var(--room,none)] min-w-0 flex-col rounded-panel bg-surface shadow-card outline-none",
            props.className,
          )}
        >
          <PanelBody {...props} titleId={titleId} titleTag="h2" />
        </aside>
      </BeforeChange>
    );

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal container={host}>
        {/* 찾기 창의 가림막이 있던 자리를 이어받는다. 다시 옅은 데서 시작하면 화면이 한 번 번쩍인다. */}
        <Dialog.Overlay ref={scrim} className="fixed inset-0 z-40 bg-scrim">
          <LeaveImage box={ref} scrim={scrim} scrimMs={DUR.panelOut} ms={DUR.panelOut} ease={EASE_DRAWER} out={(at) => ({ transform: `translateX(${window.innerWidth - at.left + 8}px)` })} />
        </Dialog.Overlay>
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
            if (putAway()) e.preventDefault();
            else if (restoreFocus) {
              e.preventDefault();
              restoreFocus();
            }
          }}
          className={cn(
            "side-panel panel-in fixed inset-y-[18px] touch:top-[calc(18px+var(--pan,0px))] touch:bottom-[calc(18px+var(--keyboard,0px))] right-[22px] z-50 flex w-[min(600px,calc(100vw-44px))] flex-col rounded-panel bg-surface shadow-dialog outline-none",
            props.className,
          )}
        >
          <PanelBody {...props} titleId={titleId} titleTag="dialog" />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 이보다 오래 걸리면 앞 줄의 판을 걷는다. */
const KEEP_MS = 250;
/** 방금 지워진 판의 그림. 다른 줄의 판이 새로 그려지는 화면(상품)에서 바로 이어 받는다. */
const handed = new WeakMap<Element, HTMLElement>();
/** 입력 칸을 같은 모양의 글로. 새로 붙인 입력 칸은 첫 장면에 글이 그려지지 않는다(크롬). */
function textOf(n: HTMLInputElement): HTMLElement {
  const d = document.createElement("div");
  const lines = n.matches("textarea");
  d.className = `${n.className} overflow-hidden ${lines ? "whitespace-pre-wrap" : "flex items-center whitespace-pre"}`;
  d.textContent = n.value || n.placeholder;
  d.style.height = `${n.offsetHeight}px`;
  if (!n.value) d.style.color = "var(--ph)";
  return d;
}
/** 판의 그림. 넘긴 자리와 적힌 값까지 그대로. */
function pictureOf(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  const restore = keepScroll(el, copy);
  const to = copy.querySelectorAll<HTMLInputElement>("input, select, textarea");
  el.querySelectorAll<HTMLInputElement>("input, select, textarea").forEach((n, i) => {
    if (n.type === "radio" || n.type === "checkbox") to[i]!.checked = n.checked;
    else if (n.matches("select")) to[i]!.value = n.value;
    else to[i]!.replaceWith(textOf(n));
  });
  asPicture(copy);
  Object.assign(copy.style, { position: "absolute", zIndex: "1", left: `${el.offsetLeft}px`, top: `${el.offsetTop}px`, width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px`, pointerEvents: "none" });
  queueMicrotask(restore);
  return copy;
}

/**
 * 다른 줄로 옮겨 새 내용을 받는 잠깐 동안(shown이 null) 앞 판의 그림을 위에 둔다. 판이 하얗게 비었다 나오면 옮길 때마다 깜빡인다.
 * 돌려주는 것: 문서가 바뀌기 바로 앞에 부를 함수, 그리고 내용이 스며 나올지(처음 채워질 때만).
 */
function useKeptPanel(ref: RefObject<HTMLElement | null>, shown: string | number | null | undefined, keep: boolean) {
  const before = useRef<HTMLElement | null>(null);
  const kept = useRef<HTMLElement | null>(null);
  const showed = useRef(shown);
  const place = (copy: HTMLElement | null | undefined) => {
    const el = ref.current;
    if (!keep || !copy || !el?.parentElement) return;
    el.parentElement.append(copy);
    kept.current = copy;
    setTimeout(() => {
      copy.remove();
      if (kept.current === copy) kept.current = null;
    }, KEEP_MS);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    const slot = el?.parentElement;
    if (!keep || !el || !slot) return;
    if (showed.current === null) place(handed.get(slot));
    return () => {
      kept.current?.remove();
      if (showed.current == null || !canMove()) return;
      handed.set(slot, pictureOf(el));
      queueMicrotask(() => handed.delete(slot));
    };
    // 처음과 지워질 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    if (showed.current === shown) return;
    const was = showed.current;
    showed.current = shown;
    if (shown == null) {
      place(before.current);
      before.current = null;
      return;
    }
    const waited = was == null && !kept.current;
    const old = kept.current;
    kept.current = null;
    // 새 칸의 글이 그려진 다음 장면에 걷는다. 바로 걷으면 칸만 있고 글이 빈 장면이 한 번 보인다.
    if (old) requestAnimationFrame(() => requestAnimationFrame(() => old.remove()));
    if (waited) play(ref.current?.querySelector("[data-panel-content]"), FADE, DUR.base);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);
  return () => {
    before.current = shown == null && ref.current && canMove() ? pictureOf(ref.current) : null;
  };
}

function PanelBody({ title, description, onClose, onSubmit, top, children, info, footer, bar, titleId, titleTag }: SidePanelProps & { titleId: string; titleTag: "h2" | "dialog" }) {
  const titleClass = "text-[20px] leading-snug font-extrabold tracking-[-0.02em] text-forest";
  const inner = (
    <>
      {top && <div className="mx-6 mt-2 flex shrink-0 flex-col items-stretch gap-2">{top}</div>}
      <div data-panel-content className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-6 pt-3 pb-3">{children}</div>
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
export function PanelBar({
  title,
  items,
  children,
  tone = "yellow",
  again,
}: {
  title: string;
  items?: readonly ReactNode[];
  children: ReactNode;
  tone?: "yellow" | "red";
  /** 띠가 이미 떠 있는데 같은 것을 또 묻게 됐을 때(다른 곳으로 또 가려 함) 바뀌는 값. 누른 곳에 가 있는 초점을 안전한 쪽(맨 끝 단추)으로 다시 데려온다. */
  again?: unknown;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const asked = useRef(again);
  useHoldRenew(true);
  useEffect(() => {
    if (asked.current === again) return;
    asked.current = again;
    [...(box.current?.querySelectorAll("button") ?? [])].at(-1)?.focus();
  }, [again]);
  return (
    <div
      ref={box}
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
