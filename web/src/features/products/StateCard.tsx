import type { ReactNode } from "react";

/** 표 자리를 그대로 채우는 상태 카드(찾은 것 없음, 불러오지 못함 등). */
export function StateCard({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto rounded-panel bg-surface p-6 shadow-card">{children}</div>;
}
