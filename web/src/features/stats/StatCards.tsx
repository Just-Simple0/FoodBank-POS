import { useRef, useState, type ReactNode } from "react";
import { useMonthDays, useOverview } from "../../api/stats";
import { Button } from "../../components/Button";
import { ErrorBox } from "../../components/ErrorBox";
import { Icon } from "../../components/Icon";
import { Modal } from "../../components/Modal";
import { RollingNumber } from "../../components/RollingNumber";
import { cn } from "../../lib/cn";
import { formatCount, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { addMonths, shortDayWeek } from "./periods";

/** 앞 문 연 날과 견준 변화. 예전 앱과 같이 백분율은 소수 한 자리, 앞 값이 0이면 0%. */
export function changeOf(now: number, prev: number): { kind: "up" | "down" | "same"; diff: number; pct: string } {
  const diff = now - prev;
  const pct = prev === 0 ? "0" : (Math.round((Math.abs(diff) / prev) * 1000) / 10).toFixed(1).replace(/\.0$/, "");
  return { kind: diff > 0 ? "up" : diff < 0 ? "down" : "same", diff: Math.abs(diff), pct };
}

/** 화살표와 말로만 알린다. 늘어도 줄어도 좋고 나쁨이 아니라 색은 쓰지 않는다. */
function Change({ now, prev, prevDay, unit }: { now: number; prev: number; prevDay: string; unit: string }) {
  const c = changeOf(now, prev);
  const day = shortDayWeek(prevDay);
  if (c.kind === "same") return <p className={deltaClass}>{josa(day, "와/과")} 같아요</p>;
  return (
    <p className={deltaClass}>
      <Icon name={c.kind === "up" ? "up" : "down"} size={14} />
      {/* 앞 값이 0이면 몇 %인지 말할 수 없어 뺀다. */}
      {day}보다 {formatCount(c.diff)}
      {unit}
      {prev !== 0 && `(${c.pct}%)`} {c.kind === "up" ? "늘었어요" : "줄었어요"}
    </p>
  );
}
const deltaClass = "num flex items-center gap-1 text-[13px] text-mut";

function Card({ label, sub, value, unit, failed, action, children }: { label: string; sub?: string; value: number | undefined; unit: string; failed: boolean; action?: ReactNode; children?: ReactNode }) {
  return (
    <section className="flex min-w-0 items-center justify-between gap-3 touch:max-[899px]:flex-wrap touch:max-[899px]:gap-2 rounded-panel bg-surface px-[18px] py-3 shadow-card" aria-label={label} aria-busy={value === undefined && !failed}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 className="text-[13px] font-bold text-mut">
          {label}
          {sub && <span className="num ml-1.5 font-medium text-mut">{sub}</span>}
        </h2>
        <p className="num relative text-[28px] leading-[1.15] font-extrabold tracking-[-0.02em] text-forest">
          {failed ? (
            <>
              <span aria-hidden>—</span>
              <span className="sr-only">불러오지 못함</span>
            </>
          ) : value === undefined ? (
            <span className="inline-block h-7 w-20 animate-pulse rounded-key bg-fillh align-middle">
              <span className="sr-only">불러오는 중…</span>
            </span>
          ) : (
            <>
              <RollingNumber value={value} enter />
              <span className="ml-0.5 text-[15px] font-bold">{unit}</span>
            </>
          )}
        </p>
        {/* 숫자가 온 뒤 카드 높이가 바뀌어 표가 밀리지 않게 줄 자리를 비워 둔다. */}
        {children ?? <p className={deltaClass}>&nbsp;</p>}
      </div>
      {action}
    </section>
  );
}

/** 위쪽 숫자 세 개. 기준일은 가장 최근 문 연 날, 견준 날은 그 앞 문 연 날. 담당자에게도 모든 고객을 센 숫자다. */
export function StatCards() {
  const ov = useOverview();
  const [month, setMonth] = useState<string | null>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const d = ov.data;
  const failed = ov.isError && !d;
  const rate = d && d.supportCustomers > 0 ? Math.round((d.month.visitors / d.supportCustomers) * 100) : 0;
  const refDay = d && shortDayWeek(d.refDay);

  return (
    <div className="shrink-0">
      <div className="grid grid-cols-3 gap-3.5 max-[719px]:grid-cols-1">
        <Card
          label="일일 방문 인원"
          sub={refDay}
          value={d?.daily.visitors}
          unit="명"
          failed={failed}
          action={
            failed && (
              <Button size="sm" icon="refresh" pending={ov.isFetching} onClick={() => void ov.refetch()} aria-label="숫자 다시 불러오기">
                다시 불러오기
              </Button>
            )
          }
        >
          {d && <Change now={d.daily.visitors} prev={d.daily.prevVisitors} prevDay={d.prevDay} unit="명" />}
        </Card>
        <Card label="일일 제공 수량" sub={refDay} value={d?.daily.items} unit="개" failed={failed}>
          {d && <Change now={d.daily.items} prev={d.daily.prevItems} prevDay={d.prevDay} unit="개" />}
        </Card>
        <Card
          label="월간 방문 인원"
          sub={d && `${Number(d.month.month.slice(5))}월`}
          value={d?.month.visitors}
          unit="명"
          failed={failed}
          action={
            <Button ref={openRef} size="sm" icon="cal" onClick={() => setMonth(d?.month.month ?? todayKst().slice(0, 7))}>
              날짜별 보기
            </Button>
          }
        >
          {d && (
            <p className={cn(deltaClass, "whitespace-nowrap")}>
              방문률 {rate}%<span className="max-[1399px]:hidden"> · 지원 고객 {formatCount(d.supportCustomers)}명 중</span>
            </p>
          )}
        </Card>
      </div>
      {d?.holidaysUnknown && <p className="mt-2 text-[13px] text-mut">공휴일 목록을 받아오지 못해 이번에는 주말과 근로자의 날만 건너뛰었어요.</p>}
      <MonthModal month={month} onMonthChange={setMonth} restoreFocus={() => openRef.current?.focus()} />
    </div>
  );
}

const headClass = "h-[34px] bg-surface2 px-4 text-[13px] font-bold text-mut";

function DayTable({ rows }: { rows: { day: string; visitors: number }[] }) {
  return (
    <div className="overflow-hidden rounded-note ring-1 ring-line">
      <table className="w-full text-[14.5px]">
        <thead>
          <tr>
            <th scope="col" className={cn(headClass, "text-left")}>
              일자
            </th>
            <th scope="col" className={cn(headClass, "text-right")}>
              방문 인원
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.day}>
              <td className="num h-[33px] border-t border-line2 px-4">{shortDayWeek(r.day, r.day)}</td>
              <td className="num h-[33px] border-t border-line2 px-4 text-right">{formatCount(r.visitors)}명</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 월별 창의 본문 높이. 평일만 문 연 달은 많아야 23일(12줄)이라, 어느 달이든 [이전 달]·[다음 달]이 마우스 밑에 그대로 있다. */
const monthBodyClass = "flex min-h-[484px] flex-col";

/** 월별 일일 방문(숫자 카드의 '날짜별 보기'). 문 연 날만 두 줄로 나눠 보인다. */
function MonthModal({ month, onMonthChange, restoreFocus }: { month: string | null; onMonthChange: (m: string | null) => void; restoreFocus: () => void }) {
  // 닫힌 뒤에도 옅어지는 동안은 보던 달 그대로 둔다.
  const [last, setLast] = useState(month);
  if (month !== null && month !== last) setLast(month);
  const at = month ?? last;
  const q = useMonthDays(at, month !== null);
  const thisMonth = todayKst().slice(0, 7);
  const closeRef = useRef<HTMLButtonElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const shown = q.data;
  // 문 연 날 = 다녀간 분이 있는 날.
  const open = shown?.days.filter((d) => d.visitors > 0) ?? [];
  const half = Math.ceil(open.length / 2);
  const m = shown ? Number(shown.month.slice(5)) : at ? Number(at.slice(5)) : 0;
  return (
    <Modal
      open={month !== null}
      onOpenChange={(o) => !o && onMonthChange(null)}
      title="월별 일일 방문"
      closeButton
      className="w-[min(92vw,560px)]"
      initialFocus={() => closeRef.current}
      restoreFocus={restoreFocus}
      footer={
        <Button ref={closeRef} variant="primary" keys={["Esc"]} onClick={() => onMonthChange(null)}>
          닫기
        </Button>
      }
    >
      {at && (
        <div className="mb-3 flex items-center justify-between">
          <Button ref={prevRef} size="sm" icon="left" onClick={() => onMonthChange(addMonths(at, -1))}>
            이전 달
          </Button>
          <p className="num text-[17px] font-bold text-forest" aria-live="polite">
            {at.slice(0, 4)}년 {Number(at.slice(5))}월
          </p>
          <Button
            size="sm"
            disabled={at >= thisMonth}
            onClick={() => {
              const next = addMonths(at, 1);
              onMonthChange(next);
              // 이번 달에 닿으면 이 단추가 막혀 초점이 창 밖으로 빠진다.
              if (next >= thisMonth) prevRef.current?.focus();
            }}
          >
            다음 달
            <Icon name="right" size={16} />
          </Button>
        </div>
      )}
      <div className={monthBodyClass}>
        {q.isError ? (
          <ErrorBox className="max-w-none!" title={`${at ? Number(at.slice(5)) : m}월 방문 기록을 불러오지 못했어요`} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : !shown ? (
          <div role="status" className="flex flex-col gap-2">
            <span className="sr-only">불러오는 중…</span>
            {Array.from({ length: 6 }, (_, i) => (
              <span key={i} className="h-6 animate-pulse rounded-key bg-fillh" />
            ))}
          </div>
        ) : open.length === 0 ? (
          <p className="my-auto text-center text-mut">이 달에는 방문 기록이 없어요.</p>
        ) : (
          <div className={cn("flex flex-1 flex-col justify-between", q.isPlaceholderData && "opacity-50")} aria-busy={q.isPlaceholderData || undefined}>
            <div className="grid grid-cols-2 items-start gap-3">
              <DayTable rows={open.slice(0, half)} />
              {open.length > half && <DayTable rows={open.slice(half)} />}
            </div>
            <p className="num mt-2.5 flex justify-between rounded-ctl bg-surface2 px-3.5 py-2.5 text-[15px] font-bold text-forest">
              <span>
                {m}월 합계 · 문 연 날 {open.length}일
              </span>
              <span>{formatCount(shown.total)}명</span>
            </p>
          </div>
        )}
      </div>
    </Modal>
  );
}
