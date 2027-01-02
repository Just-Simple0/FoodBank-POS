import type { ReactNode } from "react";
import { Button } from "../../components/Button";
import { CategoryTag } from "../../components/CategoryTag";
import { EmptyState } from "../../components/EmptyState";
import { categoryColor } from "../../lib/category";
import { formatCount } from "../../lib/format";
import { formatPoints, fromTenths, toTenths } from "../../lib/points";
import type { Over } from "./counterSync";

/** 내가 열어 둔 고객을 다른 자리에서 끝냈을 때 가운데에 알린다: 누가 무엇을 했는지, 내가 담던 것은 어떻게 됐는지, 다음에 할 일. */
export function OverPanel({ over, meId, next, onPutBack, onExchange, onClose }: { over: Over; meId: number; next: ReactNode; onPutBack: () => void; onExchange: () => void; onClose: () => void }) {
  const { reason, by, visitor, total, count, left, kept } = over;
  const name = visitor.info?.customer.name ?? "이 고객";
  // 같은 직원이 다른 PC에서 끝낸 것이면 이름을 적어도 누구인지 헷갈린다.
  const who = by && by.id !== meId ? `${by.name}님이` : "다른 자리에서";

  if (reason === "removed") {
    const lines = visitor.lines.filter((l) => l.productId !== null).length;
    return (
      <EmptyState
        title={`${who} ${name}님을 대기에서 뺐어요`}
        action={
          <Button icon="undo" onClick={onPutBack} className="mt-1.5">
            {lines ? "담은 것까지 다시 넣기" : "다시 넣기"}
          </Button>
        }
      >
        {lines ? `담아 둔 물품 ${lines}가지도 함께 빠졌어요. 기록은 남지 않았어요.\n잘못 뺀 거면 담은 것까지 다시 넣을 수 있어요.` : "기록은 남지 않았어요. 잘못 뺀 거면 다시 넣을 수 있어요."}
      </EmptyState>
    );
  }
  if (reason !== "recorded") {
    return (
      <EmptyState title={reason === "day" ? "날이 바뀌어 대기가 비워졌어요" : `${name}님이 대기에 없어요`}>
        {reason === "day" ? "어제 담던 것은 기록되지 않았어요. 드릴 고객은 다시 넣어 주세요." : "고객이 지워졌을 수 있어요. 고객 탭에서 확인해 주세요."}
      </EmptyState>
    );
  }
  const done = total !== null && count !== null ? `${formatCount(count)}개 ${formatPoints(total)}점으로 기록됐` : "기록됐";
  const keptText = kept.length > 0 && `빼려던 ${kept.join(", ")}도 기록에 들어 있어요. 안 드렸으면 물품 교환에서 고쳐 주세요.`;
  if (left.length === 0) {
    return (
      <EmptyState title={`${who} ${name}님 제공을 기록했어요`} action={keptText ? <Button onClick={onExchange}>물품 교환에서 고치기</Button> : undefined}>
        <p>{keptText ? `${done}어요.\n${keptText}` : `${done}고, 더 할 일은 없어요.`}</p>
        {!keptText && <div className="mt-3">{next}</div>}
      </EmptyState>
    );
  }
  return (
    <EmptyState title={`${who} ${name}님 제공을 기록했어요`} className="[&>div]:max-w-[460px]">
      <p>{`${done}어요.`}</p>
      <div className="mt-2 flex w-[440px] max-w-full flex-col gap-2 rounded-note bg-warnbg2 px-4 py-3.5 text-left text-[14px] text-warn2">
        <p className="font-bold">내가 담은 것 중 이 기록에 안 들어간 물품</p>
        <ul className="flex max-h-[240px] flex-col gap-2 overflow-y-auto">
          {left.map((l) => (
            <li key={l.key} className="flex items-center gap-[9px] rounded-ctl-sm bg-surface px-3 py-2 text-ink">
              <b className="min-w-0 truncate font-semibold">{l.name}</b>
              <CategoryTag name={l.category} color={categoryColor(l.category, visitor.categories)} />
              <span className="num ml-auto whitespace-nowrap">
                {l.quantity}개 · <b className="font-bold">{formatPoints(fromTenths(toTenths(l.price) * l.quantity))}점</b>
              </span>
            </li>
          ))}
        </ul>
        <p className="keep-lines text-[13.5px]">{`기록된 뒤에 담겨서 빠졌어요.\n이미 드렸으면 물품 교환에서 더해 주세요.${keptText ? `\n${keptText}` : ""}`}</p>
      </div>
      <div className="mt-2.5 flex justify-center gap-2">
        <Button onClick={onClose}>안 드렸어요</Button>
        <Button variant="primary" onClick={onExchange}>
          물품 교환에서 더하기
        </Button>
      </div>
    </EmptyState>
  );
}
