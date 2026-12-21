import type { ReactNode } from "react";
import { useId } from "react";
// 날짜 계산기(#28로 숨김): 살릴 때 위 줄을 지우고 아래 줄의 주석을 푼다.
// import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { useDashboard } from "../../api/dashboard";
import { ErrorBox } from "../../components/ErrorBox";
import { PageHeader } from "../../components/PageHeader";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { changeOf } from "../stats/StatCards";
import { addDays, dayWithWeekday } from "../stats/periods";
import { SNACK_DRINK_DAYS, FOOD_DAILY_DAYS } from "./ExpiryDialog";
// 날짜 계산기(#28로 숨김): 살릴 때 위 줄을 지우고 아래 줄의 주석을 푼다.
// import { ExpiryDialog, SNACK_DRINK_DAYS, FOOD_DAILY_DAYS } from "./ExpiryDialog";
import { VisitTrend } from "./VisitTrend";

/**
 * 첫 화면. 예전 앱의 카드 넷을 옮겼다.
 * 이용 고객 수·오늘 제공된 물품은 통계로, 최근 상품 내역은 상품으로 간다. 임박 기준일은 날짜만 보인다.
 * 카드 전체를 누를 수 있게 제목의 링크·버튼이 카드를 덮는다. 카드 안에서 따로 누를 것(방문 추이의 그래프·표로 보기)은 덮개 위에 둔다.
 *
 * 날짜 계산기(예전 앱의 '날짜 계산기' 창, ExpiryDialog.tsx)는 쓰임이 드물어 #28에서 주석으로 숨겼다(지우지 않음).
 * 쓰고 있었다면 이 파일에서 "날짜 계산기(#28로 숨김)" 주석이 붙은 곳 다섯 군데를 그대로 따라 하면 살아난다.
 *   1. 맨 위 import 두 줄: 지금 줄을 지우고 주석의 줄(useRef·useState, ExpiryDialog)을 푼다.
 *   2. 이 함수 첫머리의 expiryOpen·expiryButton 두 줄의 주석을 푼다.
 *   3. 임박 기준일 카드: title="임박 기준일"을 지우고 주석의 title(누르면 계산기를 여는 버튼)을 푼다.
 *   4. 같은 카드의 안내 문장 끝에 주석의 "누르면 다른 날로 계산할 수 있어요."를 되붙인다.
 *   5. 맨 아래 <ExpiryDialog …/>의 주석을 푼다.
 * 그리고 DashboardPage.test.tsx에서 두 곳을 고친다: it.skip("날짜 계산기를 …")을 it으로 바꾸고,
 * "임박 기준일 … 숨겨 둔다" 테스트의 마지막 줄(카드에 버튼이 없다는 검사)을 지운다.
 * 계산기 자체와 그 테스트(ExpiryDialog.test.tsx)는 숨긴 동안에도 그대로 돈다.
 */
export function DashboardPage() {
  const q = useDashboard();
  const d = q.data;
  // 날짜 계산기(#28로 숨김): 살릴 때 아래 두 줄의 주석을 푼다.
  // const [expiryOpen, setExpiryOpen] = useState(false);
  // const expiryButton = useRef<HTMLButtonElement>(null);
  const today = todayKst();

  return (
    <>
      <PageHeader title="오늘" />
      {q.isError && (
        <ErrorBox className="mb-4" title="오늘 숫자를 불러오지 못했어요" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card title={<Link to="/records" className="stretch">이용 고객 수</Link>} busy={q.isPending}>
          <Big value={d?.visitors} unit="명" />
          {d && <Versus now={d.visitors} prev={d.prevVisitors} unit="명" />}
          {/* 그래프와 '표로 보기'는 카드 덮개 위에 둬 마우스를 올리거나 펼칠 수 있게 한다. */}
          <div className="relative z-[1] mt-3">{d ? <VisitTrend data={d.visits} /> : <Skeleton className="h-36" />}</div>
        </Card>

        <Card title={<Link to="/records" className="stretch">오늘 제공된 물품</Link>} busy={q.isPending}>
          <Big value={d?.items} unit="개" prefix="총" />
          {d && <Versus now={d.items} prev={d.prevItems} unit="개" />}
          <div className="mt-3">
            {!d ? (
              <Skeleton className="h-36" />
            ) : d.topItems.length === 0 || d.items <= 0 ? (
              <Empty>기준일에 제공한 물품이 없어요. 제공을 등록하면 많이 나간 품목 3개가 보여요.</Empty>
            ) : (
              <ol aria-label="많이 나간 품목" className="space-y-2">
                {d.topItems.map((t, i) => (
                  <li key={t.name} className="flex items-center justify-between gap-3 rounded-ctl bg-chip/60 px-3 py-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span aria-hidden="true">{MEDALS[i]}</span>
                      <span className="sr-only">{i + 1}위</span>
                      <span className="truncate font-semibold">{t.name}</span>
                    </span>
                    <span className="num shrink-0 font-semibold text-pine">{formatCount(t.qty)}개</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </Card>

        <Card title={<Link to="/products" className="stretch">최근 상품 내역</Link>} busy={q.isPending}>
          {!d ? (
            <Skeleton className="h-48" />
          ) : d.recentProducts.length === 0 ? (
            <Empty>최근 추가·수정된 상품이 없어요. 상품을 등록하면 최근 6개가 여기에 보여요.</Empty>
          ) : (
            <ul aria-label="최근 추가·수정된 상품" className="space-y-2">
              {d.recentProducts.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 rounded-ctl bg-chip/60 px-3 py-2">
                  <span className="truncate font-medium">{p.name}</span>
                  <span className="num shrink-0 text-sm text-mut">{formatDay(todayKst(new Date(p.updatedAt)))}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card
          title="임박 기준일"
          // 날짜 계산기(#28로 숨김): 살릴 때 위 title을 지우고 아래 title의 주석을 푼다.
          // title={
          //   <button ref={expiryButton} type="button" className="stretch text-left" onClick={() => setExpiryOpen(true)} aria-haspopup="dialog">
          //     임박 기준일
          //   </button>
          // }
        >
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2.5">
            <dt className="text-sm text-mut">오늘</dt>
            <dd className="num text-lg font-bold">{formatDay(today)}</dd>
            <dt className="text-sm text-mut">제과류 / 음료수</dt>
            <dd className="num text-lg font-bold">{formatDay(addDays(today, SNACK_DRINK_DAYS))}</dd>
            <dt className="text-sm text-mut">식료품 / 생필품</dt>
            <dd className="num text-lg font-bold">{formatDay(addDays(today, FOOD_DAILY_DAYS))}</dd>
          </dl>
          <p className="mt-3 text-sm text-mut">
            오늘에서 {SNACK_DRINK_DAYS}일, {FOOD_DAILY_DAYS}일 뒤예요.
            {/* 날짜 계산기(#28로 숨김): 살릴 때 위 문장 끝에 " 누르면 다른 날로 계산할 수 있어요."를 되붙인다. */}
          </p>
        </Card>
      </div>
      {d && (
        <p className="mt-3 text-sm text-mut">
          기준일 {dayWithWeekday(d.refDay)}, 견준 날 {dayWithWeekday(d.prevDay)}. 주말·공휴일은 건너뛰어요.
          {d.holidaysUnknown && " 공휴일 목록을 받아오지 못해 이번에는 주말과 근로자의 날만 건너뛰었어요."}
        </p>
      )}
      {/* 날짜 계산기(#28로 숨김): 살릴 때 아래 줄의 주석을 푼다. 닫으면 연 버튼으로 초점을 돌려준다(Radix Trigger가 아니라 직접 맞춘다). */}
      {/* <ExpiryDialog open={expiryOpen} onOpenChange={setExpiryOpen} restoreFocus={() => expiryButton.current?.focus()} /> */}
    </>
  );
}

const MEDALS = ["🥇", "🥈", "🥉"];

function Card({ title, busy, children }: { title: ReactNode; busy?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      aria-busy={busy || undefined}
      className={cn(
        "relative rounded-panel border border-line bg-surface px-5 py-4",
        "transition-[border-color] duration-150 ease-out",
        "[@media(hover:hover)_and_(pointer:fine)]:hover:border-mut",
      )}
    >
      <h2 id={id} className="text-[17px] font-bold">
        {title}
      </h2>
      <div className="mt-2">{children}</div>
    </section>
  );
}

function Big({ value, unit, prefix }: { value: number | undefined; unit: string; prefix?: string }) {
  if (value === undefined) return <Skeleton className="h-9 w-28" label />;
  return (
    <p className="num text-[30px] leading-tight font-bold tracking-tight">
      {prefix && <span className="mr-1 text-lg font-semibold text-mut">{prefix}</span>}
      {formatCount(value)}
      <span className="ml-1 text-lg font-semibold text-mut">{unit}</span>
    </p>
  );
}

function Versus({ now, prev, unit }: { now: number; prev: number; unit: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="text-sm text-mut">이전 대비</span>
      <Change now={now} prev={prev} unit={unit} />
    </div>
  );
}

/** 늘면 초록 ▲, 줄면 빨강 ▼(4판 오늘 화면과 같은 색). 기록 탭의 숫자 카드는 색 없이 말로만 보인다. */
function Change({ now, prev, unit }: { now: number; prev: number; unit: string }) {
  const c = changeOf(now, prev);
  if (c.kind === "same") return <p className="mt-1 text-sm text-mut">변동 없음</p>;
  return (
    <p className={cn("num mt-1 text-sm font-semibold", c.kind === "up" ? "text-pine" : "text-red")}>
      <span aria-hidden="true">{c.kind === "up" ? "▲" : "▼"} </span>
      {formatCount(c.diff)}
      {unit} ({c.pct}%) {c.kind === "up" ? "증가" : "감소"}
    </p>
  );
}

function Skeleton({ className, label }: { className?: string; label?: boolean }) {
  return (
    <div className={cn("animate-pulse rounded bg-chip", className)}>{label && <span className="sr-only">불러오는 중…</span>}</div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-ctl bg-chip/60 px-4 py-6 text-center text-sm text-mut">{children}</p>;
}
