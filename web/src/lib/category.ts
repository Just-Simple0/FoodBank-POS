/** 분류 색 이름(styles.css의 --cat-*). 분류는 담당자가 자유롭게 정하는 이름이라, 아는 낱말이 들어 있으면 그 색을, 아니면 이름으로 늘 같은 색을 고른다. */
const KNOWN: readonly [RegExp, string][] = [
  [/곡|쌀|잡곡/, "grain"],
  [/음료|주스|우유/, "drink"],
  [/통조림|캔/, "can"],
  [/면|국수/, "noodle"],
  [/신선|채소|과일|반찬/, "fresh"],
  [/생필|생활|세제|위생/, "daily"],
];
const ALL = ["grain", "drink", "can", "noodle", "fresh", "daily"] as const;

/** 분류 이름 → CSS 색 값(var(--cat-…)). 빈 이름은 '분류 없음' 색. 색은 거들 뿐이라 늘 분류 이름을 글자로 함께 적는다. */
export function categoryColor(name: string): string {
  const n = name.trim();
  if (!n) return "var(--cat-none)";
  const known = KNOWN.find(([re]) => re.test(n));
  if (known) return `var(--cat-${known[1]})`;
  let h = 0;
  for (const ch of n) h = (h * 31 + ch.codePointAt(0)!) % 9973;
  return `var(--cat-${ALL[h % ALL.length]})`;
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
