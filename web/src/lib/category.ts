/** 분류 색의 수(styles.css의 --cat-1~9). */
const COLORS = 9;

/**
 * 분류마다 색을 쓸 자리. 이미 자리가 있는 분류는 그대로 두고, 빠진 분류의 자리는 비워(""), 새 분류가 앞의 빈 자리부터 쓴다.
 * 그래서 물품을 빼도 남은 분류의 색이 바뀌지 않는다(열째부터의 분류만은 빈 색이 생기면 그 색으로 바뀐다). 달라진 것이 없으면 받은 것을 그대로 돌려준다.
 * 창구에서는 서버가 같은 셈으로 적어 둔다(server/src/category-slots.ts). 둘은 늘 같아야 한다.
 */
export function categorySlots(before: readonly string[], names: readonly string[]): readonly string[] {
  const held = new Set(names.map((n) => n.trim()).filter(Boolean));
  const slots = before.map((c) => (held.has(c) ? c : ""));
  const put = (c: string) => {
    const free = slots.indexOf("");
    if (free < 0) slots.push(c);
    else slots[free] = c;
  };
  // 아홉을 넘겨 옅은 색을 쓰던 분류는 빈 색이 생기면 그리로 옮긴다. 그래서 담긴 분류가 아홉까지면 모두 제 색을 쓴다.
  for (let i = COLORS; i < slots.length; i++) {
    const c = slots[i]!;
    if (!c || !slots.slice(0, COLORS).includes("")) continue;
    slots[i] = "";
    put(c);
  }
  for (const c of held) if (!slots.includes(c)) put(c);
  while (slots.at(-1) === "") slots.pop();
  return slots.length === before.length && slots.every((c, i) => c === before[i]) ? before : slots;
}

/**
 * 분류 색(CSS 값). 이름과 상관없이 담은 차례대로 얻은 자리(slots)의 색이라, 함께 담은 분류끼리 겹치지 않는다. 열째부터는 처음 색을 옅게 해서 다시 쓴다.
 * 색은 거들 뿐이라 늘 분류 이름을 글자로 함께 적는다.
 */
export function categoryColor(name: string, slots: readonly string[]): string {
  const n = name.trim();
  const i = n ? slots.indexOf(n) : -1;
  if (i < 0) return "var(--cat-none)";
  const color = `var(--cat-${(i % COLORS) + 1})`;
  return Math.floor(i / COLORS) % 2 ? `color-mix(in srgb, ${color} 50%, var(--surface))` : color;
}
