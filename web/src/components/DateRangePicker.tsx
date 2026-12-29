import { Popover } from "radix-ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { DayPicker, type Matcher } from "react-day-picker";
import { ko } from "react-day-picker/locale/ko";
import { cn } from "../lib/cn";
import { formatDay, todayKst } from "../lib/format";
import { useTextScale } from "../lib/textSize";
import { inputClass } from "./Field";
import { Icon } from "./Icon";
import { Kbd } from "./Kbd";
import { toastInfo } from "./toast";
import { useChangeEffect } from "../lib/useChangeEffect";
import { usePortalHost } from "./PortalHost";

/** 시작일·끝일 'YYYY-MM-DD'. */
export interface DateRange {
  from: string;
  to: string;
}
export interface RangeQuick extends DateRange {
  id: string;
  label: string;
}
type Edge = "from" | "to";

/** 날짜를 되풀이 잘못 쳐도 알림은 한 장만. */
const DAY_TOAST = "date-range-day";

const pad = (n: number) => String(n).padStart(2, "0");
/** 달력 부품은 Date로 말한다. 시간대와 상관없이 그날을 가리키게 PC 시간의 0시로 만들고 다시 글자로 되돌린다. */
const toDate = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const toDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** 직접 친 날짜: '2026. 12. 18.', '2026-12-18', '20261218', '26.12.18', 연도 없이 '12.18'(올해). 알 수 없으면 null. */
export function parseDay(text: string, today = todayKst()): string | null {
  const t = text.trim();
  if (!/^[\d\s.\-/]+$/.test(t)) return null;
  let g = t.match(/\d+/g) ?? [];
  if (g.length === 1 && (g[0]!.length === 8 || g[0]!.length === 6)) g = [g[0]!.slice(0, -4), g[0]!.slice(-4, -2), g[0]!.slice(-2)];
  if (g.length === 2) g = [today.slice(0, 4), ...g];
  if (g.length !== 3) return null;
  const [y, m, d] = g as [string, string, string];
  if ((y.length !== 4 && y.length !== 2) || m.length > 2 || d.length > 2) return null;
  const day = `${y.length === 2 ? `20${y}` : y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const at = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(at.getTime()) || !at.toISOString().startsWith(day) || day < "1900" ? null : day;
}

/**
 * 시작일 ~ 끝일(4판). 칸에 직접 쳐도 되고(칸을 떠나거나 Enter 때 반영), 누르거나 ↓를 누르면 두 달 달력이 열린다.
 * 달력은 react-day-picker이고 모양은 앱의 토큰으로만 입힌다(부품의 CSS는 쓰지 않는다).
 * 달력에서는 ←→↑↓ 날짜, PageUp·PageDown 달, Enter로 시작일과 끝일, Esc로 닫기. 오늘 뒤는 고를 수 없다.
 * 직접 쳐서 시작일이 끝일보다 늦어지면 그대로 돌려주고(부르는 쪽이 안내), 칸을 빨갛게 보인다.
 */
export function DateRangePicker({
  value,
  onChange,
  quicks = [],
  className,
}: {
  value: DateRange;
  onChange: (r: DateRange) => void;
  /** 달력 왼쪽의 기간 바로 고르기. */
  quicks?: readonly RangeQuick[];
  className?: string;
}) {
  const scale = useTextScale();
  const id = useId();
  const today = todayKst();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputs = { from: useRef<HTMLInputElement>(null), to: useRef<HTMLInputElement>(null) };
  const popRef = useRef<HTMLDivElement>(null);
  /** 열린 달력이 고르는 쪽. 닫혀 있으면 null. */
  const [edge, setEdge] = useState<Edge | null>(null);
  /** 달력에서 시작일만 고른 상태. 끝일까지 골라야 반영된다. */
  const [start, setStart] = useState<string | null>(null);
  /** 끝일을 고르다 시작일보다 앞날을 골라, 그날을 새 시작일로 잡은 상태(안내를 보인다). */
  const [moved, setMoved] = useState(false);
  const [drafts, setDrafts] = useState<Partial<DateRange>>({});
  const [month, setMonth] = useState(() => toDate(value.to));
  // 연 칸(닫으면 초점이 돌아갈 곳)과, 열자마자 달력으로 들어갈지.
  const opener = useRef<Edge>("from");
  const enterGrid = useRef<string | null>(null);
  /** 칸에 막 들어온 누르기인지(글자를 모두 고른다). 이미 있던 칸을 누르면 고칠 자리만 옮긴다. */
  const entered = useRef(false);
  const host = usePortalHost();
  /** 닫으며 돌려주는 초점이 달력을 다시 열지 않게. */
  const returning = useRef(false);

  const inverted = value.from > value.to;

  /** 그 날짜가 보이게 두 달을 맞춘다. 이미 보이면 그대로 둔다. */
  function showMonth(e: Edge, day: string) {
    const d = toDate(day > today ? today : day);
    const last = toDate(today);
    // 끝일은 오른쪽에, 시작일은 왼쪽에. 다만 오늘 뒤의 빈 달은 보이지 않게 한다.
    const left = Math.min(d.getFullYear() * 12 + d.getMonth() - (e === "to" ? 1 : 0), last.getFullYear() * 12 + last.getMonth() - 1);
    const at = d.getFullYear() * 12 + d.getMonth() - (month.getFullYear() * 12 + month.getMonth());
    if (edge === null || at < 0 || at > 1) setMonth(new Date(0, left - 1900 * 12, 1));
  }

  function openAt(e: Edge, day = value[e]) {
    showMonth(e, day);
    opener.current = e;
    setStart(null);
    setMoved(false);
    setEdge(e);
  }
  function close(focus: boolean) {
    setEdge(null);
    setStart(null);
    if (!focus) return;
    returning.current = true;
    inputs[opener.current].current?.focus();
    returning.current = false;
  }
  /** 달력의 그 날짜로 들어간다. */
  function focusGrid(at: string) {
    const el =
      popRef.current?.querySelector<HTMLElement>(`[data-day="${at}"]:not([data-outside]) button`) ?? popRef.current?.querySelector<HTMLElement>('[role="grid"] button[tabindex="0"]');
    el?.focus();
  }

  /** 친 글자를 반영하고 그 칸의 날짜를 돌려준다. 알 수 없는 글자나 오늘 뒤면 알리고 원래 날짜로 되돌린다. */
  function commitText(e: Edge): string {
    const text = drafts[e];
    if (text === undefined) return value[e];
    setDrafts((d) => ({ ...d, [e]: undefined }));
    // 달력에서 시작일만 고르고 끝일은 친 것이면 둘을 함께 반영한다.
    const from = e === "to" && start !== null ? start : value.from;
    if (text.trim() === "" || (text === formatDay(value[e]) && from === value.from)) return value[e];
    const day = parseDay(text, today);
    if (day === null) toastInfo("날짜를 알아보지 못했어요. 2026. 12. 18.처럼 적어 주세요.", DAY_TOAST);
    else if (day > today) toastInfo("오늘 뒤의 날짜는 고를 수 없어요.", DAY_TOAST);
    else {
      if (day !== value[e] || from !== value.from) onChange({ ...value, from, [e]: day });
      setStart(null);
      return day;
    }
    return value[e];
  }

  function pick(day: string) {
    if (edge === "from") {
      setStart(day);
      setMoved(false);
      setEdge("to");
      return;
    }
    const from = start ?? value.from;
    // 시작일보다 앞을 고르면 그날이 새 시작일이 된다(기간이 거꾸로 되지 않게). 바뀐 것을 달력 위에 말한다.
    if (day < from) {
      setStart(day);
      setMoved(true);
      return;
    }
    close(true);
    onChange({ from, to: day });
  }

  // 다른 곳(바로 고르기 단추 등)에서 기간이 바뀌면 치던 글자는 버린다.
  useChangeEffect(() => setDrafts({}), [value.from, value.to]);

  const onKey = (e: KeyboardEvent<HTMLInputElement>, which: Edge) => {
    if (e.nativeEvent.isComposing) return;
    entered.current = false;
    if (e.key === "Enter") {
      e.preventDefault();
      commitText(which);
      close(false);
    } else if (e.key === "Escape") {
      // 달력이 닫혀 있어도 치던 글자부터 버린다. 옆에 열린 판은 한 번 더 눌러야 닫힌다.
      if (drafts[which] === undefined) return;
      e.preventDefault();
      setDrafts({});
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      const typed = commitText(which);
      if (edge === null) {
        enterGrid.current = typed;
        openAt(which, typed);
        return;
      }
      // 시작일을 고른 채 끝일로 들어가는 것이면 고른 시작일을 그대로 두고, 그날로 들어간다.
      const picked = edge === which ? start : null;
      const at = picked ?? typed;
      flushSync(() => (picked === null ? openAt(which, at) : showMonth("from", at)));
      focusGrid(at);
    }
  };

  const nowGuide =
    edge === "from"
      ? "시작일을 고르세요."
      : start === null
        ? "끝일을 고르세요."
        : moved
          ? `시작일보다 앞이라 ${formatDay(start)} 날짜를 새 시작일로 잡았어요. 끝일을 고르세요.`
          : `시작일은 ${formatDay(start)} 이제 끝일을 고르세요.`;
  // 닫히며 옅어지는 동안에는 있던 글을 그대로 둔다.
  const [guide, setGuide] = useState(nowGuide);
  if (edge !== null && guide !== nowGuide) setGuide(nowGuide);

  const shown: DateRange = start ? { from: start, to: start } : inverted ? { from: value.from, to: value.from } : value;
  const after: Matcher = { after: toDate(today) };
  const field = (which: Edge, label: string) => (
    <div className="relative w-[172px] max-w-full min-w-0 max-[1100px]:w-[152px]">
      <Icon name="cal" size={18} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-mut" />
      <input
        ref={inputs[which]}
        id={`${id}-${which}`}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={edge !== null}
        aria-invalid={(inverted && which === "from") || undefined}
        title={`${label}: 직접 치거나 ↓로 달력 열기`}
        value={which === "from" && start !== null ? formatDay(start) : (drafts[which] ?? formatDay(value[which]))}
        onChange={(e) => {
          // 끝일을 치는 것이면 달력에서 고른 시작일을 그대로 둔다.
          if (which === "from") setStart(null);
          setDrafts((d) => ({ ...d, [which]: e.target.value }));
        }}
        onFocus={() => {
          entered.current = true;
          // 달력을 연 채 Tab으로 옆 칸에 가면 달력도 그 칸을 고른다. 시작일을 고른 뒤라면 이미 끝일 차례다.
          if (edge !== null && edge !== which && start === null && !returning.current) openAt(which);
        }}
        onClick={(e) => {
          if ((entered.current || edge !== which) && drafts[which] === undefined) e.currentTarget.select();
          entered.current = false;
          if (edge !== which) openAt(which);
        }}
        onBlur={() => commitText(which)}
        onKeyDown={(e) => onKey(e, which)}
        className={inputClass(inverted && which === "from", cn("num pr-2 pl-[38px]", edge === which && "ring-2 ring-pine"))}
      />
    </div>
  );

  return (
    <Popover.Root open={edge !== null} onOpenChange={(o) => !o && close(false)}>
      <Popover.Anchor asChild>
        <div ref={wrapRef} role="group" aria-label="기간" className={cn("flex min-w-0 items-center gap-2", className)}>
          {field("from", "시작일")}
          <span aria-hidden className="text-mut">
            ~
          </span>
          {field("to", "끝일")}
        </div>
      </Popover.Anchor>
      <Popover.Portal container={host}>
        <Popover.Content
          ref={popRef}
          aria-label="기간 고르기"
          align="start"
          sideOffset={8 * scale}
          collisionPadding={12 * scale}
          onOpenAutoFocus={(e) => {
            // 칸을 눌러 열면 초점은 칸에 남아 바로 칠 수 있고, ↓로 열면 달력으로 들어간다.
            e.preventDefault();
            if (enterGrid.current) focusGrid(enterGrid.current);
            enterGrid.current = null;
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            e.preventDefault();
            // 치던 글자를 먼저 버린다. 남겨 두면 초점이 옮겨 갈 때 그 날짜가 반영된다.
            flushSync(() => setDrafts({}));
            close(!wrapRef.current?.contains(document.activeElement));
          }}
          onInteractOutside={(e) => {
            if (e.target instanceof Node && wrapRef.current?.contains(e.target)) e.preventDefault();
          }}
          className={cn(
            // 좁은 창(태블릿 세로·전화)에서는 바로 고르기를 위로, 두 달을 위아래로 놓고 안에서 넘긴다.
            "pop z-50 flex max-h-[var(--radix-popover-content-available-height)] max-w-[calc(100vw-24px)] overflow-y-auto rounded-ctl-lg bg-surface p-2 shadow-float outline-none max-[799px]:w-[360px] max-[799px]:flex-col",
            quicks.length > 0 ? "w-[760px]" : "w-[640px]",
          )}
        >
          {quicks.length > 0 && (
            <div role="group" aria-label="기간 바로 고르기" className="mr-2.5 flex min-w-[110px] flex-col gap-0.5 border-r border-line py-1.5 pr-2 pl-1 max-[799px]:mr-0 max-[799px]:mb-2 max-[799px]:flex-row max-[799px]:flex-wrap max-[799px]:border-r-0 max-[799px]:border-b max-[799px]:pb-2">
              {quicks.map((q) => {
                const on = q.from === value.from && q.to === value.to;
                return (
                  <button
                    key={q.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => {
                      close(true);
                      onChange({ from: q.from, to: q.to });
                    }}
                    className={cn(
                      "rounded-ctl-sm px-3 py-[9px] text-left text-[14.5px] whitespace-nowrap transition-colors duration-150 ease-out",
                      on ? "bg-mint font-extrabold text-forest" : "font-semibold text-mut hover:bg-fill hover:text-forest",
                    )}
                  >
                    {q.label}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col">
            <p aria-live="polite" className="keep-lines mb-1.5 px-1 text-[13px] font-semibold text-pine">
              {guide}
            </p>
            <DayPicker
              mode="range"
              required
              selected={{ from: toDate(shown.from), to: toDate(shown.to) }}
              onSelect={(_r, day) => pick(toDay(day))}
              numberOfMonths={2}
              month={month}
              onMonthChange={setMonth}
              endMonth={toDate(today)}
              today={toDate(today)}
              disabled={after}
              fixedWeeks
              locale={ko}
              formatters={{ formatCaption: (d) => `${d.getFullYear()}년 ${d.getMonth() + 1}월` }}
              labels={{
                labelGrid: (d) => `${d.getFullYear()}년 ${d.getMonth() + 1}월`,
                labelNav: () => "달 넘기기",
                labelPrevious: () => "이전 달",
                labelNext: () => "다음 달",
              }}
              components={{ Chevron: ({ orientation }) => <Icon name={orientation === "left" ? "left" : "right"} size={18} /> }}
              classNames={{
                root: "",
                months: "relative grid grid-cols-2 gap-[18px] max-[799px]:grid-cols-1",
                month: "min-w-0",
                month_caption: "flex h-[30px] touch:h-11 items-center justify-center",
                caption_label: "text-[15px] font-bold text-forest",
                nav: "pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-between px-0.5",
                button_previous: navClass,
                button_next: navClass,
                month_grid: "w-full table-fixed border-collapse",
                weekday: "w-10 py-1.5 text-center text-[12px] font-normal text-mut",
                day: "p-0 text-center text-[14px]",
                day_button: "num h-[34px] touch:h-11 w-full rounded-ctl-sm not-disabled:hover:bg-fillh",
                today: "font-extrabold",
                outside: "invisible",
                hidden: "invisible",
                disabled: "text-dis2",
                range_middle: "bg-sprout [&>button]:rounded-none",
                range_start: edgeClass,
                range_end: edgeClass,
              }}
            />
            <p className="mt-1.5 flex flex-wrap gap-x-[18px] gap-y-1 border-t border-line2 px-1 pt-2 pb-0.5 text-[12px] text-mut">
              <Hint keys={["←", "→", "↑", "↓"]}>날짜 옮기기</Hint>
              <Hint keys={["PageUp", "PageDown"]}>달 넘기기</Hint>
              <Hint keys={["Enter"]}>시작일·끝일 고르기</Hint>
              <Hint keys={["Esc"]}>닫기</Hint>
            </p>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const navClass =
  "pointer-events-auto inline-flex size-[30px] touch:size-11 items-center justify-center rounded-ctl-sm text-mut transition-colors duration-150 ease-out hover:bg-fill hover:text-forest aria-disabled:cursor-not-allowed aria-disabled:opacity-35";
const edgeClass = "[&>button]:bg-forest! [&>button]:font-extrabold [&>button]:text-on";

function Hint({ keys, children }: { keys: readonly string[]; children: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap touch:hidden">
      <Kbd keys={keys} />
      {children}
    </span>
  );
}
