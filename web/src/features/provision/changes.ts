import { formatPoints, toTenths } from "../../lib/points";
import type { Seen } from "./counterSync";

/** 기록을 누를 때 보던 것(seen)과 지금이 어떻게 다른지, 한 줄에 하나씩. */
export function changeTexts(seen: Seen, now: Seen): string[] {
  const was = new Map(seen.lines.map((l) => [l.key, l]));
  const is = new Map(now.lines.map((l) => [l.key, l]));
  const out: string[] = [];
  for (const l of seen.lines) {
    const n = is.get(l.key);
    if (!n) out.push(`${l.name} 빠짐`);
    else {
      if (n.quantity !== l.quantity) out.push(`${n.name} ${l.quantity}개 → ${n.quantity}개`);
      if (toTenths(n.price) !== toTenths(l.price)) out.push(`${n.name} ${formatPoints(l.price)}점 → ${formatPoints(n.price)}점`);
    }
  }
  for (const l of now.lines) if (!was.has(l.key)) out.push(`${l.name} ${l.quantity}개 더해짐`);
  if (seen.lifelove !== now.lifelove) out.push(now.lifelove ? "생명사랑 표시함" : "생명사랑 표시 뺌");
  if (seen.note !== now.note) out.push(now.note ? `비고: ${now.note}` : "비고 지움");
  return out;
}
