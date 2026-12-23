import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * 색은 styles.css 맨 위 색 묶음(토큰)의 이름으로만 쓴다(#42). 다크 모드는 같은 이름에 값만 다른 묶음을 더해 끝낸다.
 * 화면 코드에 색 값을 바로 적으면 그 자리만 다크 모드에서 바뀌지 않으므로 여기서 막는다.
 */
const read = (path: string) => readFileSync(path, "utf8");
const files = readdirSync("src", { recursive: true, encoding: "utf8" })
  .map((f) => `src/${f.replaceAll("\\", "/")}`)
  .filter((f) => /\.(ts|tsx|css)$/.test(f) && !/\.test\.tsx?$/.test(f));

const css = read("src/styles.css");
const tokenBlock = /:root \{[^}]*\}/.exec(css)![0];

/** 줄 번호는 그대로 두고 주석만 지운다. 이슈 번호(#42)와 설명 속 색 이름을 세지 않게. */
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, (c) => c.replace(/[^\n]/g, " "));

/** CSS가 이름으로 아는 색 모두. */
const NAMES = [
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral",
  "cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgr[ae]y darkgreen darkkhaki darkmagenta darkolivegreen darkorange darkorchid",
  "darkred darksalmon darkseagreen darkslateblue darkslategr[ae]y darkturquoise darkviolet deeppink deepskyblue dimgr[ae]y dodgerblue firebrick",
  "floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gr[ae]y green greenyellow honeydew hotpink indianred indigo ivory khaki lavender",
  "lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgr[ae]y lightgreen lightpink lightsalmon lightseagreen",
  "lightskyblue lightslategr[ae]y lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple",
  "mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace",
  "olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple",
  "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategr[ae]y snow springgreen",
  "steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen",
]
  .join(" ")
  .replaceAll(" ", "|");
const PALETTE = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const LITERAL = [
  // #fff, #ffffffcc. 글자 코드(&#39;), 화면 안 링크(href="#add", to="/x#add"), 그림 조각(url(#fade)), CSS의 id 고르기(#add {)는 아니다.
  /(?<!&|url\(["']?|\b(?:to=\{?|(?:href|hash)\s*[=:]\s*\{?)["'`][^"'`\s]*)#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b(?!-)(?![^;"'`]*\{\s*$)/i,
  // rgb(0 0 0), oklch(…)
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*[\d.]/i,
  // color: "red", fill="white", background: black;
  new RegExp(`\\b(?:color|background|fill|stroke|border|outline|boxShadow|box-shadow)[\\w-]*\\s*[:=]\\s*\\{?\\s*["'\`]?(?:[^"'\`;}]*[\\s(,])?(?:${NAMES})(?![\\w-])`, "i"),
  // bg-white, text-red-500, bg-[red]
  new RegExp(`(?<![\\w-])(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke|shadow|from|via|to|divide|placeholder|caret|accent|decoration)-(?:white|black|(?:${PALETTE})-\\d{2,3}|\\[(?:${NAMES})\\])(?![\\w-])`),
];

/** 색을 바로 적은 줄. "파일:줄 내용". */
function literals(path: string, text: string): string[] {
  return withoutComments(text)
    .split("\n")
    .flatMap((line, i) => (LITERAL.some((r) => r.test(line)) ? [`${path}:${i + 1} ${line.trim()}`] : []));
}

describe("색 묶음(토큰)", () => {
  it("화면 코드에 색 값을 바로 적지 않는다", () => {
    const found = files.flatMap((f) => {
      const text = read(f);
      return literals(f, f === "src/styles.css" ? text.replace(tokenBlock, (b) => b.replace(/[^\n]/g, " ")) : text);
    });
    expect(found).toEqual([]);
  });

  it("쓰는 색 이름은 모두 색 묶음이나 스타일에 있다", () => {
    const all = files.map((f) => [f, withoutComments(read(f))] as const);
    const defined = new Set(all.flatMap(([, t]) => [...t.matchAll(/(--[\w-]+)["'\]]*\s*:|["'`](--[\w-]+)["'`]/g)].map((m) => m[1] ?? m[2])));
    // 값이 없을 때를 적어 둔 것(var(--room, 100dvh))은 없어도 된다. Tailwind와 radix가 그때그때 넣는 것(--tw-, --radix-)은 뺀다.
    const missing = all.flatMap(([f, t]) => [...t.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]!).filter((n) => !defined.has(n) && !/^--(?:tw|radix)-/.test(n)).map((n) => `${f} ${n}`));
    expect(missing).toEqual([]);
  });

  it("브라우저 틀의 색(index.html)은 앱 바탕과 같다", () => {
    const bg = /--bg: (#\w+);/.exec(tokenBlock)![1];
    expect(read("index.html")).toContain(`<meta name="theme-color" content="${bg}" />`);
  });

  it("바로 적은 색은 잡고, 토큰과 비슷한 글은 잡지 않는다", () => {
    const bad = [
      `<p style={{ color: "#fff" }}>`,
      `className="bg-[#12ab34]"`,
      `box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);`,
      `fill="white"`,
      `{ fill: "#abc" },`,
      `const tint = "#fade12";`,
      `{ from: "#000", to: "#fff" }`,
      `--x: linear-gradient(#fff,`,
      `background: black;`,
      `fill="crimson"`,
      `background: linear-gradient(red, blue);`,
      `color: color-mix(in srgb, var(--pine) 50%, tan);`,
      `border: 1px solid red;`,
      `className="text-white"`,
      `className="hover:bg-red-500"`,
      `color: oklch(0.7 0.1 140);`,
    ];
    const good = [
      `className="bg-surface text-red border-line2"`,
      `<Tag tone="red">`,
      `stroke="var(--pine)"`,
      `fill="currentColor"`,
      `color: var(--red);`,
      `// 창구 점수 상자(#42)`,
      `<a href="#main">`,
      `<a href="#add">`,
      `<Link to="/records#face">`,
      `fill="url(#fade)"`,
      `#add {`,
      `#add:hover {`,
      `&#039;`,
      `backgroundColor: "transparent"`,
    ];
    expect(bad.filter((l) => literals("", l).length === 0)).toEqual([]);
    expect(good.filter((l) => literals("", l).length > 0)).toEqual([]);
  });
});
