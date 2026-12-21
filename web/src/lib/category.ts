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
