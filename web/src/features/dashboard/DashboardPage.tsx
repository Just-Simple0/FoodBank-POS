import * as m from "motion/react-m";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { TODAY_CARDS, useDashboard, useSaveToday, type Dashboard, type TodayCard, type TodayExtra, type TodaySettings } from "../../api/dashboard";
import { useActiveMe } from "../../app/Gate";
import { BeforeChange } from "../../components/BeforeChange";
import { Button } from "../../components/Button";
import { ErrorBox } from "../../components/ErrorBox";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { placeMotion, SETTLE, useMoves } from "../../components/Motion";
import { PageHeader } from "../../components/PageHeader";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { clipOverflow, DUR, EASE_MOVE, play } from "../../lib/motion";
import { dayWithWeekday } from "../stats/periods";
import { SlotContext } from "./Card";
import { TodayCardBody } from "./cards";
import { TodaySettingsDialog } from "./TodaySettingsDialog";
import { useCardMove } from "./useCardMove";

const DEFAULT: TodaySettings = { order: [...TODAY_CARDS], extras: [] };

/**
 * 오늘(앱을 열면 처음 보이는 화면). 여섯 카드와, 오늘 설정에서 켠 카드가 맨 아래 한 줄로 붙는다.
 * 카드 자리와 켠 카드는 직원 계정마다 서버에 저장된다(#49). FHD 한 화면에 다 들어오고, 창이 낮거나 좁으면 화면째 스크롤한다.
 *
 * 날짜 계산기(예전 앱의 '날짜 계산기' 창, ExpiryDialog.tsx)는 쓰임이 드물어 #28에서 숨겼다(지우지 않음).
 * 살릴 때 cards.tsx의 ExpiryCard에서:
 *   1. const [open, setOpen] = useState(false); const opener = useRef<HTMLButtonElement>(null); 를 둔다.
 *   2. Card의 제목을 링크 대신 버튼으로 그릴 수 있게 하고(className="stretch", aria-haspopup="dialog", ref={opener}), 누르면 setOpen(true).
 *      제목 옆 글(go)은 "날짜 계산기", 안내 문장 끝에 " 누르면 다른 날로 계산할 수 있어요."를 붙인다.
 *   3. <ExpiryDialog open={open} onOpenChange={setOpen} restoreFocus={() => opener.current?.focus()} />를 그린다.
 * 그리고 DashboardPage.test.tsx의 it.skip("날짜 계산기를 …")을 it으로 바꾸고, "숨겨 둔다" 시험에서 버튼이 없다는 줄을 지운다.
 * 창의 새 모양은 디자인 저장소의 TD-04에 있다. 계산기 자체와 그 시험(ExpiryDialog.test.tsx)은 숨긴 동안에도 돈다.
 */
export function DashboardPage() {
  const manager = useActiveMe().user.role === "manager";
  const q = useDashboard();
  const d = q.data;
  const save = useSaveToday();
  const [setting, setSetting] = useState(false);
  const settingButton = useRef<HTMLButtonElement>(null);

  // 옮긴 자리는 저장을 기다리지 않고 바로 보인다. 보낸 저장이 모두 끝나면 저장된 것을 보인다(실패했으면 원래 자리로).
  const [moved, setMoved] = useState<Partial<TodaySettings>>({});
  const saves = useRef(0);
  const saved = d?.settings ?? DEFAULT;
  const settings: TodaySettings = { order: moved.order ?? saved.order, extras: moved.extras ?? saved.extras };

  const { mutateAsync } = save;
  const move = useCallback(
    async (patch: Partial<TodaySettings>) => {
      setMoved((m) => ({ ...m, ...patch }));
      const n = ++saves.current;
      try {
        await mutateAsync(patch);
        toastSuccess("카드 자리를 바꿨어요.", "today-move");
      } catch (err) {
        toastError(err, "카드 자리를 저장하지 못했어요. 잠시 뒤 다시 옮겨 주세요.");
      } finally {
        if (n === saves.current) setMoved({});
      }
    },
    [mutateAsync],
  );
  const compact = settings.extras.length > 0;
  // 카드가 부드럽게 옮겨 가는 때: 차례나 켠 카드가 바뀔 때만. 저장된 자리를 처음 받아 그리는 순간은 옮기는 것이 아니라 바로 그 자리에.
  const [settled, setSettled] = useState(!!d);
  useEffect(() => {
    if (d) setSettled(true);
  }, [d]);
  // 이 화면을 연 뒤에 켠 카드인지. 처음부터 있던 카드는 나타나는 움직임이 없다.
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (settled) setLate(true);
  }, [settled]);
  const place = settled ? `${settings.order.join()}/${settings.extras.join()}` : "";

  return (
    <div className="@container flex min-h-[calc(100dvh-36px)] flex-col">
      <PageHeader
        title="오늘"
        actions={
          <>
            {d && (
              <p className="num mr-2 text-[15px] text-mut">
                기준일 <b className="text-ink">{dayWithWeekday(d.refDay)}</b>
              </p>
            )}
            <Button ref={settingButton} size="sm" icon="gear" disabled={!d} onClick={() => setSetting(true)}>
              오늘 설정
            </Button>
          </>
        }
      />
      {q.isError && !d ? (
        <div className="flex flex-1 items-center justify-center rounded-panel bg-surface p-6 shadow-card">
          <ErrorBox title="오늘 기록을 불러오지 못했어요" onRetry={() => void q.refetch()} retrying={q.isFetching} />
        </div>
      ) : (
        <>
          <CardGrid<TodayCard>
            order={settings.order}
            onSwap={(order) => void move({ order })}
            place={place}
            late={late}
            movable={!!d}
            compact={compact}
            d={d}
            manager={manager}
            className={cn(
              // 줄 높이는 남는 자리를 나눠 갖되, 내용보다 낮아지지 않는다(창이 낮으면 화면째 스크롤).
              "flex-1 auto-rows-fr grid-cols-2",
              "@min-[1040px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]",
              compact ? "@min-[1040px]:grid-rows-[1.25fr_1fr]" : "@min-[1040px]:grid-rows-[1.3fr_1fr]",
            )}
          />
          {compact && (
            <CardGrid<TodayExtra>
              order={settings.extras}
              onSwap={(extras) => void move({ extras })}
              place={place}
              late={late}
              movable={!!d}
              compact
              d={d}
              manager={manager}
              // 좁은 창에서 셋이면 둘 + 하나(한 줄 다)로. 셋을 한 줄에 두면 제목과 이름이 잘린다.
              className={cn("mt-3.5 shrink-0", { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-2 @max-[1040px]:[&>:last-child]:col-span-2 @min-[1040px]:grid-cols-3" }[settings.extras.length])}
            />
          )}
          {d && <Foot d={d} failed={q.isError} retrying={q.isFetching} onRetry={() => void q.refetch()} />}
        </>
      )}
      {d && (
        <TodaySettingsDialog
          open={setting}
          onOpenChange={setSetting}
          settings={settings}
          manager={manager}
          restoreFocus={() => settingButton.current?.focus()}
        />
      )}
    </div>
  );
}

/** 자리를 바꿀 수 있는 카드 묶음 하나(위 여섯, 아래 더 볼 카드). 묶음끼리는 섞이지 않는다. */
function CardGrid<K extends TodayCard | TodayExtra>({
  order,
  onSwap,
  place,
  late,
  movable,
  compact,
  d,
  manager,
  className,
}: {
  order: readonly K[];
  onSwap: (next: K[]) => void;
  /** 두 묶음의 카드 배치. 바뀌면 카드가 새 자리로 옮겨 간다. */
  place: string;
  /** 화면을 다 그린 뒤에 새로 켠 카드는 늦게 나타난다. */
  late: boolean;
  /** 설정을 받기 전에는 옮기지 않는다(처음 배치로 저장된 자리를 덮지 않게). */
  movable: boolean;
  compact: boolean;
  d: Dashboard | undefined;
  manager: boolean;
  className?: string;
}) {
  const { gridRef, drag, onGrip, onKeyDown } = useCardMove(order, onSwap);
  return (
    <div ref={gridRef} className={cn("grid gap-3.5", className)}>
      {order.map((k) => (
        <Slot key={k} name={k} place={place} late={late} state={drag?.from === k ? "from" : drag?.to === k ? "to" : null} onKeyDown={movable ? (e) => onKeyDown(k, e) : undefined}>
          <SlotContext value={{ onGrip: movable ? (e) => onGrip(k, e) : undefined, compact }}>
            <TodayCardBody k={k} d={d} manager={manager} />
          </SlotContext>
        </Slot>
      ))}
    </div>
  );
}

function Slot({ name, place, late, state, onKeyDown, children }: { name: string; place: string; late: boolean; state: "from" | "to" | null; onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void; children: ReactNode }) {
  const moves = useMoves();
  const el = useRef<HTMLDivElement>(null);
  const was = useRef<{ w: number; h: number } | null>(null);
  // 다른 너비의 자리로 옮기면(첫 칸이 넓다) 카드 끝도 옮겨 가는 동안 함께 늘고 준다. 바깥 여백으로 그려 자리 자체는 그대로다.
  useLayoutEffect(() => {
    const slot = el.current;
    if (!slot || !was.current) return;
    const dw = slot.offsetWidth - was.current.w;
    const dh = slot.offsetHeight - was.current.h;
    was.current = null;
    // 크기가 같아도 자리는 옮긴다. 옮기는 동안 화면 밖으로 걸친 카드 때문에 스크롤 막대가 생기지 않게 본문 밖은 자른다.
    const a = play(slot.querySelector("section"), [{ marginRight: `${dw}px`, marginBottom: `${dh}px` }, { marginRight: "0px", marginBottom: "0px" }], DUR.move);
    const main = slot.closest("main");
    if (!a || !main) return;
    a.onfinish = a.oncancel = clipOverflow(main);
  }, [place]);
  // 오늘 설정에서 켠 카드는 있던 카드들이 자리를 비켜 준 뒤에 나타난다.
  useLayoutEffect(() => {
    if (late) play(el.current, [{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], DUR.panel, EASE_MOVE);
    // 처음 그려질 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <BeforeChange
      of={place}
      onChange={() => {
        const slot = el.current;
        was.current = place && slot ? { w: slot.offsetWidth, h: slot.offsetHeight } : null;
      }}
    >
      <m.div
        ref={el}
        {...placeMotion(moves, place, SETTLE)}
        data-slot={name}
        data-drag={state ?? undefined}
        onKeyDown={onKeyDown}
        className={cn(
          // 자리를 바꾸는 동안 고른 카드가 위로 지나간다.
          "relative flex min-w-0 focus-within:z-10",
          // 집어 든 카드: 떠서 손을 따라온다. 놓을 카드: 옅어지고 바탕이 초록으로.
          state === "from" && "z-20 [&>section]:pointer-events-none [&>section]:shadow-dialog [&>section]:ring-2 [&>section]:ring-pine [&_[data-grip]]:text-pine",
          state === "to" && "[&>section]:bg-mint2 [&>section]:shadow-none [&>section>*]:opacity-35",
        )}
      >
        {state === "from" && (
          <span aria-hidden className="absolute inset-0 flex items-center justify-center rounded-panel border-2 border-dashed border-line text-[14px] text-mut2">
            원래 자리
          </span>
        )}
        {children}
        {state === "to" && (
          <>
            <span aria-hidden className="pointer-events-none absolute inset-0 rounded-panel border-[2.5px] border-dashed border-pine" />
            <span className="pointer-events-none absolute top-3 left-1/2 z-30 inline-flex h-[34px] -translate-x-1/2 items-center rounded-[10px] bg-forest px-3.5 text-[14px] font-bold whitespace-nowrap text-on">
              놓으면 이 카드와 자리를 바꿔요
            </span>
          </>
        )}
      </m.div>
    </BeforeChange>
  );
}

function Foot({ d, failed, retrying, onRetry }: { d: Dashboard; failed: boolean; retrying: boolean; onRetry: () => void }) {
  return (
    <footer className="mt-3.5 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-[13.5px] text-mut">
      <p className="flex min-w-0 items-start gap-2">
        <Icon name="info" size={16} className="mt-0.5 text-pine" />
        <span>
          기준일 {dayWithWeekday(d.refDay)}, 견준 날 {dayWithWeekday(d.prevDay)}. 주말 · 공휴일은 건너뛰어요.
          {d.holidaysUnknown && " 공휴일 목록을 받아오지 못해 이번에는 주말과 근로자의 날만 건너뛰었어요."}
        </span>
      </p>
      {/* 숫자를 새로 받지 못했으면 앞의 숫자를 그대로 두고 여기서 알린다. */}
      {failed && (
        <p role="alert" className="flex items-center gap-1 text-red">
          오늘 기록을 불러오지 못했어요.
          <Button size="sm" variant="quiet" icon="refresh" pending={retrying} onClick={onRetry}>
            다시 불러오기
          </Button>
        </p>
      )}
      <p className="ml-auto flex flex-wrap items-center gap-1 touch:hidden">
        <Key k="Tab" />으로 카드를 고르고 <Key k="Enter" />로 열어요 · <Key k="Alt" />+
        {["←", "→", "↑", "↓"].map((k) => (
          <Key key={k} k={k} />
        ))}
        로 자리를 바꿔요
      </p>
    </footer>
  );
}

function Key({ k }: { k: string }) {
  return (
    <>
      <Kbd keys={[k]} />
      <span className="sr-only">{k}</span>
    </>
  );
}
