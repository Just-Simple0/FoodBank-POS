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

/** 저장할 분류 이름: 앞뒤 공백을 떼고 가운데 공백은 하나로(서버의 tidyName과 같음). */
export const tidyCategory = (s: string) => s.trim().replace(/\s+/g, " ");

/** 앞뒤나 가운데에 빈칸이 더 든 이름('라면 ')은 화면에서 '라면'과 똑같이 보인다. 그런 이름만 빈칸을 ␣로 드러낸다. */
export const markSpaces = (s: string) => (s === tidyCategory(s) ? s : s.replace(/\s/g, "␣"));
/** 화면 읽기용: 그런 이름의 빈칸을 자리마다 '빈칸'으로 읽어 준다('라면 ' → '라면 빈칸'). */
export const saySpaces = (s: string) => (s === tidyCategory(s) ? s : s.replace(/\s/g, " 빈칸 ").replace(/ +/g, " ").trim());

/** 견줄 때의 글자. 띄어쓰기와 대소문자는 보지 않는다. */
const plain = (s: string) => s.replace(/\s+/g, "").toLowerCase();

/** 비슷한 분류: 한쪽 이름이 다른 쪽에 들어 있다('통' → '통조림', '라 면' → '라면류'). */
export function alikeCategories(name: string, all: readonly string[]): string[] {
  const n = plain(name);
  if (!n) return [];
  return all.filter((c) => {
    const k = plain(c);
    return c !== name && k !== "" && (k.includes(n) || n.includes(k));
  });
}

/**
 * 정리할 만한 비슷한 분류 묶음. 가장 짧은 이름에 그 이름이 든 분류를 모은다('과일'과 '통조림'이 '과일통조림'으로 이어져 한 묶음이 되지 않게).
 * used(상품이 있는지)가 하나도 없는 묶음은 만들지 않고, 그 이름들은 상품이 있는 다른 묶음에 들 수 있게 남긴다.
 * 한 글자 이름('면')은 너무 많은 것에 들어 있어, 띄어쓰기·대소문자만 다른 것과만 묶는다.
 */
export function alikeGroups(all: readonly string[], used: (name: string) => boolean = () => true): string[][] {
  const left = all.filter((c) => plain(c) !== "").sort((a, b) => plain(a).length - plain(b).length || a.length - b.length);
  const groups: string[][] = [];
  while (left.length > 0) {
    const root = left.shift()!;
    const mine = alikeCategories(root, left).filter((c) => plain(root).length > 1 || plain(c) === plain(root));
    if (mine.length === 0 || ![root, ...mine].some(used)) continue;
    groups.push([root, ...mine]);
    for (const c of mine) left.splice(left.indexOf(c), 1);
  }
  return groups;
}
