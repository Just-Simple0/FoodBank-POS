/** 분류 색의 수(styles.css의 --cat-1~9). */
const COLORS = 9;

/**
 * 분류마다 색을 쓸 자리. 이미 자리가 있는 분류는 그대로 두고, 빠진 분류의 자리는 비워(""), 새 분류가 앞의 빈 자리부터 쓴다.
 * 물품을 빼도 남은 분류의 색이 바뀌지 않는 것이 먼저다. 그래서 열 분류가 넘게 담았던 고객은 그 뒤 몇 개만 남아도 같은 색이 둘일 수 있다(점수 상자는 색이 같아도 분류 사이에 금을 긋는다). 달라진 것이 없으면 받은 것을 그대로 돌려준다.
 * 창구에서는 서버가 같은 셈으로 적어 둔다(server/src/category-slots.ts). 둘은 늘 같아야 한다.
 */
export function categorySlots(before: readonly string[], names: readonly string[]): readonly string[] {
  const held = new Set(names.map((n) => n.trim()).filter(Boolean));
  const slots = before.map((c) => (held.has(c) ? c : ""));
  for (const c of held) {
    if (slots.includes(c)) continue;
    // 열 분류가 넘게 담았다 빼면 빈 자리의 색을 뒤의 분류가 쓰고 있을 수 있다. 아무도 쓰지 않는 색의 자리부터 준다.
    const used = new Set(slots.flatMap((s, i) => (s ? [i % COLORS] : [])));
    let at = 0;
    while (slots[at] || (used.size < COLORS && used.has(at % COLORS))) at++;
    while (slots.length < at) slots.push("");
    slots[at] = c;
  }
  while (slots.at(-1) === "") slots.pop();
  return slots.length === before.length && slots.every((c, i) => c === before[i]) ? before : slots;
}

/**
 * 분류 색(CSS 값). 이름과 상관없이 담은 차례대로 얻은 자리(slots)의 색이라, 함께 담은 분류끼리 아홉까지 겹치지 않는다. 열째부터는 처음 색으로 돌아간다.
 * 색은 거들 뿐이라 늘 분류 이름을 글자로 함께 적는다.
 */
export function categoryColor(name: string, slots: readonly string[]): string {
  const n = name.trim();
  const i = n ? slots.indexOf(n) : -1;
  return i < 0 ? "var(--cat-none)" : `var(--cat-${(i % COLORS) + 1})`;
}
