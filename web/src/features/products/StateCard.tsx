import type { ReactNode } from "react";
import { RefreshBar } from "../../components/DataTable";

/** 표 자리를 그대로 채우는 상태 카드(찾은 것 없음, 불러오지 못함 등). busy는 다시 찾는 중(앞 결과의 글이 그대로 보인다). */
export function StateCard({ children, busy }: { children: ReactNode; busy?: boolean }) {
  return (
    <div aria-busy={busy || undefined} className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto rounded-panel bg-surface p-6 shadow-card">
      {busy && <RefreshBar className="absolute" />}
      {children}
    </div>
  );
}
