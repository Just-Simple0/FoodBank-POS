import { QueryObserver, type QueryClient } from "@tanstack/react-query";
import type { createBrowserRouter } from "react-router";
import { currentTurn, giveTurn, setCurrentTurn, Turn } from "../api/turn";
import type { Role } from "../api/me";
import { hasLastingToast, putAwayToasts } from "../components/toast";
import { clearLeaving } from "../lib/motion";
import { todayKst } from "../lib/format";
import { askOnUnload, hasUnsaved } from "../lib/useUnloadAsk";

/** 책상에 놓이는 것: 그 직원만의 화면 주소(라우터)와 받아 둔 자료(QueryClient). */
export interface DeskParts {
  router: ReturnType<typeof createBrowserRouter>;
  qc: QueryClient;
  /** 브라우저 주소창과 잇는 것. 시험의 메모리 라우터에는 없다. */
  history?: { enter: () => void; leave: () => void; stop: () => void };
}
/** start가 "today"면 오늘 화면에서, "here"면 지금 주소창의 주소에서 연다. */
export type OpenDesk = (owner: string, start: "today" | "here", recheckMe: () => void) => DeskParts;

interface Away {
  scrolled: (readonly [Element, number, number])[];
  focused: HTMLElement | null;
  selection: readonly [number, number, "forward" | "backward" | "none"] | null;
  letGo: () => void;
  /** 저장하지 않은 것이 있으면, 치워 둔 동안 창을 닫으려 할 때 대신 묻는다. 풀 때 부른다. */
  stopAsking?: () => void;
  toasts?: () => void;
  /** 닫지 않은 오류가 있어 돌아오면 다시 띄운다. */
  unread?: boolean;
}

/** 잠금 단추로 잠갔으면 돌아왔을 때 그 단추가 아니라 그 앞에 쓰던 칸으로 간다(Enter 한 번에 다시 잠기지 않게). */
const isLockButton = (el: Element | null) => el?.closest('[data-part="lock"]') != null;
const DIALOG = '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])';

/**
 * 직원 한 사람의 화면 한 벌. 화면을 잠그면 책상째 문서에서 떼어 이 탭의 메모리에만 두고, 같은 직원이 돌아오면 그대로 다시 놓는다.
 *
 * 화면은 host에 그린다(createPortal). host는 React가 모르는 상자라서 React의 상태를 그대로 둔 채 문서에서 떼었다 붙일 수 있다.
 * 떼어 둔 동안 뒤에서 아무것도 돌지 않는 것은 <Activity mode="hidden">이 맡는다(app/DeskView.tsx): 단축키·자동 새로 고침·소리를 거는 효과가 모두 풀린다.
 * 적던 내용은 브라우저 저장소나 서버에 쓰지 않는다. 새로 고치거나 탭을 닫으면 사라진다.
 */
export class Desk {
  readonly host = document.createElement("div");
  private readonly turn = new Turn();
  private focused: HTMLElement | null = null;
  private away: Away | null = null;
  /** 마지막으로 쓴 때의 날짜. 하루가 바뀌면 버린다. */
  day = todayKst();
  /** 마지막으로 연 차례. 가장 오래된 것부터 버린다. */
  used = 0;

  constructor(
    readonly key: string,
    readonly userId: number,
    /** 이 책상을 마지막으로 쓴 때의 역할. */
    public role: Role,
    readonly parts: DeskParts,
  ) {
    this.host.className = "desk";
    giveTurn(parts.qc, this.turn);
    this.host.addEventListener("focusin", (e) => {
      if (e.target instanceof HTMLElement && !isLockButton(e.target)) this.focused = e.target;
    });
  }

  /** 문서에 놓는다. 안쪽 화면의 레이아웃 효과(자리 재기, 초점)보다 먼저 불린다. */
  attach() {
    // 받아 둔 자료는 낡은 것으로 적어, 화면이 다시 보일 때 앞 값을 보인 채 새로 받게 한다.
    if (this.away) void this.parts.qc.invalidateQueries({ refetchType: "none" });
    this.parts.history?.enter();
    // 알림 자리(#root)보다 앞에 두어 Tab 차례를 지킨다.
    document.body.prepend(this.host);
    setCurrentTurn(this.turn);
  }

  /** 치운다. React가 문서를 고치기 전에 불러야 스크롤·초점이 아직 남아 있고, 닫히는 움직임의 그림이 잠긴 화면에 남지 않는다. */
  putAway() {
    this.day = todayKst();
    const at = document.activeElement;
    // 초점이 아무 데도 없으면(잠금 단추를 누른 때 포함) 마지막으로 있던 칸. 그 칸이 이미 사라졌으면 없는 채로 둔다.
    const focused = at instanceof HTMLElement && this.host.contains(at) && !isLockButton(at) ? at : this.focused?.isConnected ? this.focused : null;
    const page = document.scrollingElement;
    this.away = {
      scrolled: [...(page ? [page] : []), ...this.host.querySelectorAll("*")].flatMap((el) => (el.scrollTop || el.scrollLeft ? [[el, el.scrollTop, el.scrollLeft] as const] : [])),
      focused,
      selection: selectionOf(focused),
      letGo: holdQueries(this.parts.qc),
      stopAsking: hasUnsaved() ? askOnUnload() : undefined,
    };
    this.turn.pause();
    this.detach();
    clearLeaving(document.body);
    this.parts.history?.leave();
  }

  detach() {
    this.host.remove();
    if (currentTurn() === this.turn) setCurrentTurn(null);
  }

  /** 떠 있던 알림을 치운다. 화면을 그리기 전에 불린다. */
  clearToasts() {
    if (!this.away || this.away.toasts) return;
    this.away.unread = hasLastingToast();
    this.away.toasts = putAwayToasts();
  }

  /** 놓은 뒤 그리기 전에: 넘겨 둔 자리와 초점을 되돌린다. 다시 나타난 것의 들어오는 움직임은 보이지 않게 끝낸다. */
  settle() {
    const { away } = this;
    if (!away) return;
    for (const [el, top, left] of away.scrolled) {
      el.scrollTop = top;
      el.scrollLeft = left;
    }
    this.finishMoves();
    this.refocus(away);
  }

  /** 안쪽의 효과까지 모두 다시 걸린 뒤: 기다리던 답을 전하고 닫지 않은 오류를 다시 띄운다. */
  resume() {
    const { away } = this;
    if (away) {
      this.settle();
      away.letGo();
      away.stopAsking?.();
      away.toasts?.();
      this.away = null;
    }
    this.turn.resume();
  }

  /** 아직 서버에 가지 못한 것이 있는지(창구). */
  get unsent() {
    return this.turn.unsent();
  }

  /** 돌아올 직원에게 아직 전하지 못한 것이 있는지: 못 보낸 것, 읽지 않은 오류. 적다 만 것은 lib/useUnloadAsk.ts가 센다. */
  get owed() {
    return this.unsent || this.away?.unread === true;
  }

  /** 같은 직원이 돌아왔지만 이 화면은 다시 쓰지 않는다. 못 보낸 것은 그 직원이 한 일이라, 마저 보낸 뒤에 버린다. */
  retire() {
    this.turn.resume();
    void Promise.resolve(this.turn.finish()).finally(() => this.dispose());
  }

  /** 다시 쓰지 않는다. 기다리던 답도 버린다. */
  dispose() {
    this.turn.pause();
    this.away?.letGo();
    this.away?.stopAsking?.();
    this.detach();
    this.parts.history?.stop();
    this.parts.router.dispose();
    this.parts.qc.clear();
  }

  private finishMoves() {
    for (const a of this.host.getAnimations?.({ subtree: true }) ?? []) {
      const end = a.effect?.getComputedTiming().endTime;
      // 계속 도는 것(기다리는 표시)은 둔다.
      if (typeof end === "number" && Number.isFinite(end)) a.finish();
    }
  }

  private refocus(away: Away) {
    const dialog = [...this.host.querySelectorAll<HTMLElement>(DIALOG)].at(-1);
    // 초점이 어디에도 없던 화면(자료를 기다리던 중 등)은 그대로 둔다. 자료가 오면 화면이 스스로 정한다.
    if (!away.focused && !dialog) return;
    let to = away.focused;
    // 그 칸이 사라졌거나 창 밖이면 창으로, 창이 없으면 본문으로.
    if (!to?.isConnected || (dialog && !dialog.contains(to))) to = dialog ?? this.host.querySelector<HTMLElement>("#main");
    if (!to || document.activeElement === to) return;
    // 직원이 옮긴 초점이 아니다. 화면은 이미 그 칸에 있던 때의 모습이라, 초점을 받을 때 하는 일(목록 펴기, 모두 고르기)을 다시 하지 않는다.
    const quiet = (e: Event) => e.stopImmediatePropagation();
    const events = ["focus", "focusin", "blur", "focusout"];
    for (const type of events) window.addEventListener(type, quiet, true);
    to.focus({ preventScroll: true });
    if (away.selection && to === away.focused) (to as HTMLInputElement).setSelectionRange(...away.selection);
    for (const type of events) window.removeEventListener(type, quiet, true);
    this.focused = to;
  }
}

function selectionOf(el: HTMLElement | null): Away["selection"] {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || el.selectionStart === null || el.selectionEnd === null) return null;
  return [el.selectionStart, el.selectionEnd, el.selectionDirection ?? "none"];
}

/** 치워 둔 동안 보던 자료가 버려지지 않게 잡아 둔다(보는 곳이 없으면 5분 뒤 지워진다). 새로 받지는 않는다. */
function holdQueries(qc: QueryClient): () => void {
  const held = qc
    .getQueryCache()
    .getAll()
    .filter((q) => q.getObserversCount() > 0)
    .map((q) => new QueryObserver(qc, { ...q.options, queryKey: q.queryKey, enabled: false }).subscribe(() => {}));
  return () => held.forEach((stop) => stop());
}

/** 이 탭에 두는 책상 수(지금 쓰는 것까지). */
const KEEP = 4;

/** 이 탭의 책상들. 모두 메모리에만 있다. */
export class Desks {
  private list: readonly Desk[] = [];
  private turnNo = 0;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly open: OpenDesk) {}

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  readonly snapshot = () => this.list;

  /** 그 직원의 책상. 없으면 새로 연다. 역할이 바뀌었으면 옛 책상은 버린다(책임자일 때 받아 둔 것이 남지 않게). */
  use(who: { key: string; userId: number; role: Role }, start: "today" | "here", recheckMe: () => void) {
    this.keep((d) => d.key !== who.key || d.day === todayKst());
    this.keep((d) => d.key !== who.key || d.role === who.role, (d) => d.retire());
    let desk = this.list.find((d) => d.key === who.key);
    if (!desk) {
      desk = new Desk(who.key, who.userId, who.role, this.open(who.key, start, recheckMe));
      this.list = [...this.list, desk];
      this.notify();
    }
    desk.used = ++this.turnNo;
    // 많으면 오래된 것부터 버린다. 못 보낸 것이 있으면 그 직원이 돌아올 때까지 둔다.
    const old = this.list.filter((d) => d !== desk && !d.unsent).sort((a, b) => a.used - b.used);
    const drop = new Set(old.slice(0, Math.max(0, this.list.length - KEEP)));
    this.keep((d) => !drop.has(d));
  }

  /** 맞지 않는 책상을 버린다. */
  keep(ok: (d: Desk) => boolean, how = (d: Desk) => d.dispose()) {
    const drop = this.list.filter((d) => !ok(d));
    if (drop.length === 0) return;
    this.list = this.list.filter(ok);
    this.notify();
    for (const d of drop) how(d);
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }
}
