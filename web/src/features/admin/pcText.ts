import type { Pc } from "../../api/admin";
import { PC_KIND_LABEL, type PcKind } from "../../api/me";
import { formatCount, formatDay, todayKst } from "../../lib/format";

/** PC 화면의 글자들. */

const RANK = { main: 0, shared: 1, managers: 2 } as const;

/** 메인 PC, 여러 직원이 쓰는 PC, 책임자만 쓰는 PC 순서로, 그 안에서는 이름 순서. */
export const byKind = (a: Pick<Pc, "kind" | "name">, b: Pick<Pc, "kind" | "name">) => RANK[a.kind] - RANK[b.kind] || a.name.localeCompare(b.name, "ko", { numeric: true });

/** 표의 종류 칸: "메인 PC", "여러 직원", "책임자만 · 한책임 외 1명". */
export function usersOf(p: { kind: PcKind; managers: readonly { name: string }[] }): string {
  if (p.kind !== "managers") return p.kind === "main" ? PC_KIND_LABEL.main : "여러 직원";
  const [first, ...rest] = p.managers;
  return first ? `책임자만 · ${first.name}${rest.length ? ` 외 ${formatCount(rest.length)}명` : ""}` : "책임자만";
}

/** "여러 직원이 쓰는 PC · Windows · 크롬". 브라우저를 모르는 메인 PC는 종류만. */
export const pcSummary = (p: Pc) => [PC_KIND_LABEL[p.kind], p.os, p.browser].filter(Boolean).join(" · ");

/** "2026. 12. 3. · 한책임". 메인 PC는 등록하지 않아 null. */
export const registeredText = (p: Pc) => p.registeredAt && [formatDay(todayKst(new Date(p.registeredAt))), p.registeredByName].filter(Boolean).join(" · ");

/** 메인 PC와 지금 쓰는 PC는 중지하거나 삭제할 수 없다(서버도 막는다). 할 수 있으면 null. */
export const whyFixed = (p: Pc) =>
  p.kind === "main" ? "메인 PC는 중지하거나 삭제할 수 없어요." : p.current ? "지금 쓰는 PC라 중지하거나 삭제할 수 없어요." : null;

const JUST_MS = 10 * 60_000;
export const neverUsedText = (p: Pc, now = Date.now()) => (p.registeredAt && now - Date.parse(p.registeredAt) < JUST_MS ? "방금 등록" : "아직 안 썼어요");

export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
