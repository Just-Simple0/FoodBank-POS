import { violationText, type Violation } from "../../lib/points";

export interface ServerWarnings {
  violations: Violation[];
  lifeloveRepeat: { quarter: string } | null;
}

/** 서버가 확인을 요청한 내용. */
export function Warnings({ w }: { w: ServerWarnings }) {
  return (
    <span className="block">
      {w.violations.length > 0 && (
        <span className="block">
          분류 한도를 넘었어요.
          <span className="mt-1.5 block">
            {w.violations.map((v) => (
              <span key={`${v.category}:${v.mode === "price" ? v.price : ""}`} className="block font-semibold text-ink">
                {violationText(v)}
              </span>
            ))}
          </span>
        </span>
      )}
      {w.lifeloveRepeat && (
        <span className="mt-2 block first:mt-0">
          이번 분기({w.lifeloveRepeat.quarter})에 이미 생명사랑을 받은 고객이에요.
        </span>
      )}
    </span>
  );
}
