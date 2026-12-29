import { useRef, useState, type ReactNode } from "react";
import {
  useMyNotices,
  type Dashboard,
  type NightlyBackup,
  type PendingRequest,
  type RequestTarget,
  type TodayCard,
  type TodayExtra,
} from "../../api/dashboard";
import { Button } from "../../components/Button";
import { useEntrance } from "../../components/Curtain";
import { Icon } from "../../components/Icon";
import { Tag, type TagTone } from "../../components/Tag";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { DUR, EASE_DRAW, play } from "../../lib/motion";
import { approvalTone, approvalTypeLabel, backupFailText, formatBytes, notificationLabel, notificationText } from "../admin/labels";
import { addDays, shortDay } from "../stats/periods";
import { Big, Bone, Card, Chip, Empty, Sub, useCompact, Versus } from "./Card";
import { FOOD_DAILY_DAYS, SNACK_DRINK_DAYS } from "./ExpiryDialog";
import { noVisits, VisitTrend } from "./VisitTrend";

/** 요청·알림 카드가 가는 곳. 관리·내 정보의 안쪽 주소가 바뀌면 여기만 고친다. */
const PLACE = { approvals: "/admin", notices: "/admin/alerts", mine: "/me/requests" } as const;

interface CardProps {
  d: Dashboard | undefined;
  manager: boolean;
}

const kstTime = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" });
const kstDay = (iso: string) => shortDay(todayKst(new Date(iso)));
/** "12. 18. 14:20" */
const kstDayTime = (iso: string) => `${kstDay(iso)} ${kstTime.format(new Date(iso))}`;
const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];
/** "2026. 12. 18. (금)" */
const fullDay = (day: string) => `${formatDay(day)} (${WEEKDAY[new Date(`${day}T00:00:00Z`).getUTCDay()]})`;

export function VisitCard({ d }: CardProps) {
  const [table, setTable] = useState(false);
  const none = d !== undefined && noVisits(d.visits);
  return (
    <Card title="이용 고객 수" to="/records" go="기록 탭으로" busy={!d}>
      {!d ? (
        <Bone className="h-12 w-44" label />
      ) : (
        <Big value={d.visitors} unit="명">
          <Versus now={d.visitors} prev={d.prevVisitors} unit="명" />
        </Big>
      )}
      <div className="flex min-h-[110px] flex-1 flex-col">
        {!d ? (
          <Bone className="flex-1" />
        ) : none ? (
          <Empty>표시할 방문 기록이 없어요.</Empty>
        ) : (
          // 그래프에 마우스를 올려 볼 수 있게 카드 덮개 위에 둔다. 여기서는 카드가 눌리지 않는다.
          <div className="relative z-[1] flex min-h-0 flex-1 flex-col">
            <VisitTrend data={d.visits} table={table} />
          </div>
        )}
      </div>
      <div className="flex min-h-8.5 items-center justify-between gap-3">
        <Sub>최근 10영업일 방문 인원</Sub>
        {d && !none && (
          <Button size="sm" icon={table ? "chart" : "bars"} className="relative z-[1]" onClick={() => setTable(!table)}>
            {table ? "그래프로 보기" : "표로 보기"}
          </Button>
        )}
      </div>
    </Card>
  );
}

/** 많이 나간 품목의 막대. 화면을 열 때 위에서부터 차례로 자란다. */
function Bar({ rate, nth }: { rate: number; nth: number }) {
  const fill = useRef<HTMLSpanElement>(null);
  useEntrance(() => void play(fill.current, [{ transform: "translateX(-100%)" }, { transform: "none" }], DUR.draw - 300, EASE_DRAW, 120 * nth));
  return (
    <span aria-hidden className="h-2.5 overflow-hidden rounded-full bg-surface2">
      <span ref={fill} className="block h-full rounded-full bg-leaf transition-[width] duration-(--dur-move) ease-move" style={{ width: `${rate * 100}%` }} />
    </span>
  );
}

function GiveCard({ d }: CardProps) {
  const compact = useCompact();
  const top = d?.topItems[0]?.qty ?? 0;
  return (
    <Card title="오늘 제공된 물품" to="/records" go="기록 탭으로" busy={!d}>
      {!d ? (
        <>
          <Bone className="h-12 w-40" label />
          <Bones n={3} className="h-7" />
        </>
      ) : (
        <>
          <Big value={d.items} unit="개">
            <Versus now={d.items} prev={d.prevItems} unit="개" />
          </Big>
          {d.topItems.length === 0 || d.items <= 0 ? (
            <Empty>기준일에 제공한 물품이 없어요. 제공을 등록하면 많이 나간 품목 3개가 보여요.</Empty>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col justify-center">
              <Sub>많이 나간 품목</Sub>
              <ol aria-label="많이 나간 품목" className={cn("mt-3.5 flex flex-col", compact ? "gap-3.5" : "gap-5")}>
                {d.topItems.map((t, i) => (
                  <li key={t.name} className="grid grid-cols-[28px_minmax(0,120px)_minmax(0,1fr)_auto] items-center gap-3 text-[16.5px]">
                    <span className={cn("num flex size-7 items-center justify-center rounded-lg text-[14px] font-extrabold", i === 0 ? "bg-forest text-on" : "bg-chip text-forest")}>
                      {i + 1}
                      <span className="sr-only">위</span>
                    </span>
                    <b className="truncate" title={t.name}>
                      {t.name}
                    </b>
                    <Bar rate={t.qty / top} nth={i} />
                    <span className="num text-right font-bold">{formatCount(t.qty)}개</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function RecentCard({ d }: CardProps) {
  const compact = useCompact();
  return (
    <Card title="최근 상품 내역" to="/products" go="상품 탭으로" busy={!d}>
      {!d ? (
        <Bones n={6} className="h-5.5" label />
      ) : d.recentProducts.length === 0 ? (
        <Empty>최근 추가하거나 고친 상품이 없어요. 상품을 등록하면 최근 6개가 여기에 보여요.</Empty>
      ) : (
        <>
          <Sub>최근 추가하거나 고친 상품</Sub>
          <ul aria-label="최근 추가하거나 고친 상품" className="grid grid-cols-2 gap-x-7">
            {d.recentProducts.map((p) => (
              <li key={p.id} className={cn("flex min-w-0 items-center justify-between gap-2 border-b border-line2 text-[16px]", compact ? "h-11" : "h-[52px]")}>
                <span className="truncate font-semibold" title={p.name}>
                  {p.name}
                </span>
                <span className="num shrink-0 text-[13.5px] text-mut">{kstDay(p.updatedAt)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/** 오늘에서 20일·30일 뒤. 서버 없이 계산해 바로 보인다. */
function ExpiryCard() {
  const compact = useCompact();
  const today = todayKst();
  const rows: { label: string; plus: number }[] = [
    { label: "오늘", plus: 0 },
    { label: "제과류 · 음료수", plus: SNACK_DRINK_DAYS },
    { label: "식료품 · 생필품", plus: FOOD_DAILY_DAYS },
  ];
  return (
    // 날짜 계산기(#28로 숨김): 살리는 법은 DashboardPage.tsx 맨 위 설명에.
    <Card title="임박 기준일">
      <dl className={cn("mt-0.5 flex flex-col", compact ? "gap-2" : "gap-2.5")}>
        {rows.map((r) => (
          <div key={r.label} className={cn("flex flex-wrap items-center justify-between gap-x-3 rounded-note bg-surface2 px-4", compact ? "py-2" : "py-2.5")}>
            <dt className="text-[15px] text-ink2">
              {r.label}
              {r.plus > 0 && <small className="num ml-1.5 text-[12.5px] text-mut">+{r.plus}일</small>}
            </dt>
            <dd className={cn("num text-[17px] font-bold", r.plus > 0 && "text-carrotink")}>{fullDay(addDays(today, r.plus))}</dd>
          </div>
        ))}
      </dl>
      <Sub>
        오늘에서 {SNACK_DRINK_DAYS}일, {FOOD_DAILY_DAYS}일 뒤예요.
      </Sub>
    </Card>
  );
}

/** 요청 한 줄에 적을 대상. 이름이 없으면 왜 없는지. */
function targetText(r: RequestTarget & { type: string }): string {
  if (r.target) return r.target;
  if (r.rowCount !== null) return `${formatCount(r.rowCount)}줄`;
  if (r.targetHidden) return "지금 볼 수 없는 고객";
  return r.type === "customer_update" || r.type === "customer_delete" ? "지워진 고객" : "-";
}

function RequestLine({ r, compact }: { r: PendingRequest; compact: boolean }) {
  const who = [r.requestedBy, targetText(r) + (r.more > 0 ? ` 외 ${formatCount(r.more)}명` : "")].filter(Boolean).join(" · ");
  return (
    <li className={cn("grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-2.5 border-b border-line2", compact ? "h-10" : "h-[46px]")}>
      <span className="num min-w-[92px] text-[13.5px] whitespace-nowrap text-mut">{kstDayTime(r.requestedAt)}</span>
      <Tag tone={approvalTone(r.type)}>{approvalTypeLabel(r.type)}</Tag>
      <b className="truncate text-right text-[15px] font-semibold" title={who}>
        {who}
      </b>
    </li>
  );
}

/** 책임자는 처리할 승인 요청, 담당자는 기다리는 내 요청(#48). */
function RequestCard({ d, manager }: CardProps) {
  const compact = useCompact();
  const r = d?.requests;
  return (
    <Card
      title={manager ? "승인 요청" : "내 요청"}
      to={manager ? PLACE.approvals : PLACE.mine}
      go={manager ? "관리 탭으로" : "내 정보로"}
      busy={!r}
    >
      {!r ? (
        <>
          <Bone className="h-12 w-30" label />
          <Bones n={3} className="h-6.5" />
        </>
      ) : r.count === 0 ? (
        <Empty>기다리는 승인 요청이 없어요.</Empty>
      ) : (
        <>
          <Big value={r.count} unit="건">
            <Chip tone="yellow">{manager ? "처리할 요청" : "책임자 확인 기다림"}</Chip>
          </Big>
          <Sub>오래 기다린 요청</Sub>
          <ul aria-label="오래 기다린 요청" className="-mt-1 flex flex-col">
            {r.oldest.map((x) => (
              <RequestLine key={x.id} r={x} compact={compact} />
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

const NOTICE_TONE: Record<string, TagTone> = {
  pin_locked: "red",
  backup_failed: "red",
  update_failed: "red",
  db_restored: "red",
  local_port_taken: "red",
  pending_approval: "yellow",
};

/** 두 줄까지. oneLine이면 한 줄씩만(전체 글은 풍선 도움말로). */
function NoticeLines({ rows, oneLine = false }: { rows: { id: number; tone: TagTone; tag: string; text: string; at: string }[]; oneLine?: boolean }) {
  return (
    <ul aria-label="최근 알림" className="flex flex-col gap-2">
      {rows.map((n) => (
        <li key={n.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 text-[14.5px] leading-[1.45]">
          <Tag tone={n.tone}>{n.tag}</Tag>
          <span className={oneLine ? "truncate" : "line-clamp-2"} title={n.text}>
            {n.text}
          </span>
          <span className="num text-[13px] text-mut">{kstDay(n.at)}</span>
        </li>
      ))}
    </ul>
  );
}

/** 책임자: 확인 안 한 알림과 지난밤 자동 백업(#48). */
function ManagerNoticeCard({ d }: { d: Dashboard | undefined }) {
  const n = d?.notices;
  // 켠 카드가 있어 자리가 낮으면 아래 백업 줄이 밀리지 않게 한 줄씩만.
  const compact = useCompact();
  return (
    <Card title="알림" to={PLACE.notices} go="알림 탭으로" busy={!n}>
      {!n ? (
        <NoticeBones />
      ) : (
        <>
          <NoticeBody count={n.count}>
            <NoticeLines
              oneLine={compact}
              rows={n.recent.map((x) => ({
                id: x.id,
                tone: NOTICE_TONE[x.kind] ?? "neutral",
                tag: notificationLabel(x.kind),
                text: notificationText(x).text,
                at: x.createdAt,
              }))}
            />
          </NoticeBody>
          <BackupLine b={d.backup ?? null} />
        </>
      )}
    </Card>
  );
}

/** 담당자: 내가 보낸 요청이 승인·거부된 소식(#47). 내 정보에서 그 요청을 열면 여기서 빠진다. */
function MyNoticeCard() {
  const q = useMyNotices();
  // 새로 읽지 못했으면 앞서 0건이던 것으로 "없어요"라고 하지 않는다. 있던 소식은 그대로 둔다.
  const n = q.isError && q.data?.count === 0 ? undefined : q.data;
  return (
    <Card title="알림" to={PLACE.mine} go="내 요청으로" busy={q.isPending}>
      {n ? (
        <NoticeBody count={n.count}>
          <NoticeLines
            rows={n.recent.map((x) => {
              const what = `${approvalTypeLabel(x.type)}${x.target ? `(${x.target})` : ""} 요청이`;
              return x.result === "approved"
                ? { id: x.id, tone: "green", tag: "승인", text: `${what} 승인됐어요.`, at: x.createdAt }
                : { id: x.id, tone: "red", tag: "거부", text: `${what} 거부됐어요.${x.hasNote ? " 사유를 확인하세요." : ""}`, at: x.createdAt };
            })}
          />
        </NoticeBody>
      ) : q.isError ? (
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2.5 text-[14.5px] text-red">
          알림을 불러오지 못했어요.
          <Button size="sm" icon="refresh" pending={q.isFetching} onClick={() => void q.refetch()} className="relative z-[1]">
            다시 불러오기
          </Button>
        </div>
      ) : (
        <NoticeBones />
      )}
    </Card>
  );
}

function NoticeBody({ count, children }: { count: number; children: ReactNode }) {
  if (count === 0) return <Empty>확인할 알림이 없어요.</Empty>;
  return (
    <>
      <Big value={count} unit="건" size="sm">
        <Chip>확인 안 함</Chip>
      </Big>
      {children}
    </>
  );
}

function NoticeBones() {
  return (
    <>
      <Bone className="h-10 w-30" label />
      <Bones n={2} className="h-6" />
    </>
  );
}

function BackupLine({ b }: { b: NightlyBackup | null }) {
  let bad = false;
  let warn = false;
  let text: string;
  if (!b) {
    text = "자동 백업 기록이 아직 없어요.";
  } else if (!b.lastNight) {
    // 메인 PC가 밤새 꺼져 있었거나 자동 백업이 멈췄다. 며칠 전 결과를 지난밤 것처럼 보이지 않게.
    warn = true;
    text = `지난밤 자동 백업 기록이 없어요. 마지막 자동 백업은 ${kstDayTime(b.at)}이에요.`;
  } else if (b.ok) {
    const size = b.size === null ? "" : ` · ${formatBytes(b.size).replace(/(KB|MB)$/, " $1")}`;
    text = `지난밤 자동 백업 됐어요 · ${kstDayTime(b.at)}${size}`;
  } else {
    bad = true;
    text = `지난밤 자동 백업이 실패했어요. ${backupFailText(b.reason ?? "").replace(/\. /, ".\n")}`;
  }
  return (
    <p className={cn("num mt-auto flex items-start gap-2 rounded-ctl px-3 py-2.5 text-[13.5px] leading-[1.45]", bad ? "bg-redbg text-red" : warn ? "bg-warnbg2 text-warn" : b ? "bg-mint2 text-pine" : "bg-surface2 text-mut")}>
      <Icon name={bad || warn ? "alert" : b ? "check" : "info"} size={16} className="mt-px" />
      <span className="keep-lines min-w-0">{text}</span>
    </p>
  );
}

function Bones({ n, className, label = false }: { n: number; className: string; label?: boolean }) {
  return Array.from({ length: n }, (_, i) => <Bone key={i} className={className} label={label && i === 0} />);
}

// ── 더 볼 카드(#49) ──

function ExtraBones() {
  return (
    <>
      <Bone className="h-9 w-28" label />
      <Bone className="h-4.5 w-3/4" />
    </>
  );
}

function MonthCard({ d }: CardProps) {
  const m = d?.extras.month;
  // 기록 탭의 월간 카드와 같은 계산.
  const rate = m && m.supportCustomers > 0 ? Math.round((m.visitors / m.supportCustomers) * 100) : 0;
  return (
    <Card title="이번 달 방문" to="/records" go="기록 탭으로" small busy={!m}>
      {!m ? (
        <ExtraBones />
      ) : (
        <>
          <Big value={m.visitors} unit="명" size="xs">
            <Chip>방문률 {rate}%</Chip>
          </Big>
          <Sub>
            {Number(m.month.slice(5))}월에 온 고객 · 지원 고객 {formatCount(m.supportCustomers)}명 가운데
          </Sub>
        </>
      )}
    </Card>
  );
}

function IdleCard({ d }: CardProps) {
  const m = d?.extras.idle;
  const rest = m ? m.count - m.names.length : 0;
  const names = m && m.names.length > 0 ? m.names.join(" · ") + (rest > 0 ? ` 외 ${formatCount(rest)}명` : "") : "";
  return (
    <Card title="오래 안 온 지원 고객" small busy={!m}>
      {!m ? (
        <ExtraBones />
      ) : (
        <>
          <div className="flex min-w-0 items-baseline gap-3">
            {/* 좁으면 이름이 줄고 숫자는 그대로. */}
            <div className="shrink-0">
              <Big value={m.count} unit="명" size="xs" />
            </div>
            {names && (
              <span className="min-w-0 truncate text-[14.5px] font-semibold text-ink2" title={names}>
                {names}
              </span>
            )}
          </div>
          <Sub>지원 중인데 3개월 넘게 오지 않은 고객</Sub>
        </>
      )}
    </Card>
  );
}

function LifeCard({ d }: CardProps) {
  const m = d?.extras.life;
  const q = m ? Number(m.quarter.slice(-1)) : 1;
  return (
    <Card title="이번 분기 생명사랑" to="/records/life" go="기록 탭으로" small busy={!m}>
      {!m ? (
        <ExtraBones />
      ) : (
        <>
          <Big value={m.customers} unit="명" size="xs">
            <Chip>{q}분기</Chip>
          </Big>
          <Sub>{q * 3 - 2}월 1일부터 생명사랑을 받은 고객</Sub>
        </>
      )}
    </Card>
  );
}

const CARDS: Record<TodayCard | TodayExtra, (p: CardProps) => ReactNode> = {
  visit: VisitCard,
  give: GiveCard,
  req: RequestCard,
  recent: RecentCard,
  exp: ExpiryCard,
  noti: ({ d, manager }) => (manager ? <ManagerNoticeCard d={d} /> : <MyNoticeCard />),
  month: MonthCard,
  idle: IdleCard,
  life: LifeCard,
};

export function TodayCardBody({ k, ...p }: CardProps & { k: TodayCard | TodayExtra }) {
  const C = CARDS[k];
  return <C {...p} />;
}
