/** 분류 색의 수(web/src/styles.css의 --cat-1~9). */
const COLORS = 9;

/**
 * 분류마다 색을 쓸 자리. 이미 자리가 있는 분류는 그대로 두고, 빠진 분류의 자리는 비워(""), 새 분류가 앞의 빈 자리부터 쓴다.
 * 그래서 물품을 빼도 남은 분류의 색이 바뀌지 않는다(열째부터의 분류만은 빈 색이 생기면 그 색으로 바뀐다). 달라진 것이 없으면 받은 것을 그대로 돌려준다.
 * 화면도 답을 기다리지 않고 같은 셈을 한다(web/src/lib/category.ts). 둘은 늘 같아야 한다(category-slots.test.ts).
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
