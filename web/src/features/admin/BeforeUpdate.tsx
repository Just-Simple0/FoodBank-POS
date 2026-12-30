import { useBeforeUpdate } from "../../api/admin";
import { Tag } from "../../components/Tag";
import { formatCount } from "../../lib/format";
import { holdsUnsaved } from "../../lib/useUnloadAsk";
import { Quiet, Skeleton, WarnBox } from "./ui";

/**
 * 업데이트를 시작하기 전 창에 보이는 것: 쓰고 있는 다른 PC, 적다 만 것이 있는지, 창구에서 기다리는 고객 수.
 * 알려 줄 뿐 막지 않는다. 받는 중이거나 받지 못해도 시작할 수 있다. 소식이 없는 PC는 「없음」이 아니라 「모름」이다.
 */
export function BeforeUpdate({ open }: { open: boolean }) {
  const { data: d, isError } = useBeforeUpdate(open);
  // 이 창에 잠가 둔 다른 직원의 화면. 서버에 물을 것 없이 안다.
  const here = open && holdsUnsaved();
  if (!d) return isError ? <Quiet>지금 쓰고 있는 PC를 확인하지 못했어요. 그래도 시작할 수 있어요.</Quiet> : <Skeleton rows={2} />;
  const unsaved = here || d.pcs.some((p) => p.unsaved);
  return (
    <div className="flex flex-col gap-3">
      {(unsaved || d.waiting > 0) && (
        <WarnBox>
          {[
            unsaved && "적다 만 것이 있는 PC가 있어요. 먼저 저장하게 해 주세요.",
            d.waiting > 0 && `창구에서 기다리는 고객이 ${formatCount(d.waiting)}명 있어요. 대기와 담은 물품은 업데이트해도 그대로예요.`,
          ]
            .filter(Boolean)
            .join(" \n")}
        </WarnBox>
      )}
      {d.pcs.length || here ? (
        <ul aria-label="지금 쓰고 있는 PC" className="flex max-h-[200px] flex-col overflow-y-auto rounded-note text-[14.5px] text-ink ring-1 ring-line">
          {here && <Row pc="이 PC" staff={null} unsaved />}
          {d.pcs.map((p, i) => (
            <Row key={i} {...p} />
          ))}
        </ul>
      ) : (
        <Quiet icon="check">지금 쓰고 있는 다른 PC가 없어요.</Quiet>
      )}
    </div>
  );
}

function Row({ pc, staff, unsaved }: { pc: string; staff: string | null; unsaved: boolean | null }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line2 px-4 py-[9px] first:border-t-0">
      <b className="min-w-0 break-words">{pc}</b>
      <span className="min-w-0 break-words text-mut">{staff ?? "잠긴 화면"}</span>
      <span className="ml-auto">
        {unsaved ? <Tag tone="yellow">적다 만 것 있음</Tag> : unsaved === null ? <Tag>적다 만 것 모름</Tag> : <span className="text-[13.5px] text-mut">적다 만 것 없음</span>}
      </span>
    </li>
  );
}
