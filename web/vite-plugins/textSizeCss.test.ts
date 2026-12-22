import { preprocessCSS, resolveConfig } from "vite";
import { describe, expect, it } from "vitest";
import { convertDeclaration, guardSelector, pxToRem, textSizeCss, widenMedia } from "./textSizeCss.ts";

/** Vite가 실제로 거치는 단계 그대로 바꿔 본다. */
async function run(css: string) {
  const config = await resolveConfig({ configFile: false, logLevel: "silent", css: { postcss: { plugins: [textSizeCss()] } } }, "serve");
  return (await preprocessCSS(css, "/test.css", config)).code.replace(/\s+/g, " ").replace(/\} @/g, "}@").trim();
}

describe("px → rem", () => {
  it("글자·칸·간격의 px를 16px = 1rem으로 바꾼다", () => {
    expect(pxToRem("13.5px")).toBe("0.84375rem");
    expect(pxToRem("-22px")).toBe("-1.375rem");
    expect(pxToRem("minmax(0,1fr) 600px")).toBe("minmax(0,1fr) 37.5rem");
    expect(pxToRem("max(560px, calc(100dvh - 36px))")).toBe("max(35rem, calc(100dvh - 2.25rem))");
    expect(pxToRem(".5rem 100% 2em")).toBe(".5rem 100% 2em");
  });

  it("0과 1px, 끝없이 둥글게, 글·주소·이름 속의 px는 그대로", () => {
    for (const v of ["0px", "1px", "-1px", "calc(infinity * 1px)", "3.40282e38px", '"12px"', 'url("a-12px.png")', "url(b/12px.png)", "var(--gap-12px)"]) expect(pxToRem(v)).toBe(v);
  });

  it("선 · 초점 테두리 · 그림자는 그대로 두고, 굵은 테두리(모양)와 둥글기는 바꾼다", () => {
    for (const [prop, value] of [
      ["border", "1.5px solid red"],
      ["border-left-width", "2.5px"],
      ["outline", "2.5px solid red"],
      ["outline-offset", "2px"],
      ["box-shadow", "0 0 0 5px red"],
      ["--tw-shadow", "inset 3px 0 0 red"],
      ["--shadow-x", "0 14px 34px red"],
    ] as const)
      expect(convertDeclaration(prop, value)).toBe(value);
    expect(convertDeclaration("border-right-width", "10px")).toBe("0.625rem");
    expect(convertDeclaration("border-radius", "2px")).toBe("0.125rem");
    expect(convertDeclaration("border-spacing", "2px")).toBe("0.125rem");
    expect(convertDeclaration("--radius-panel", "16px")).toBe("1rem");
  });
});

describe("창 폭 기준", () => {
  it("폭 기준만 배율만큼 넓히고, 폭을 보지 않는 조건은 건드리지 않는다", () => {
    expect(widenMedia("(max-width: 1199px)")).toBe("(max-width: 1348.875px)");
    expect(widenMedia("not all and (width >= 80rem)")).toBe("not all and (width >= 90rem)");
    expect(widenMedia("print")).toBeNull();
    expect(widenMedia("(prefers-reduced-motion: reduce)")).toBeNull();
  });

  it("우선순위를 올리지 않게 :where로 가르고, 뿌리 선택자는 뿌리 자신에 붙인다", () => {
    expect(guardSelector(".a", "large")).toBe(':where(:root[data-text-size="large"]) .a');
    expect(guardSelector(":root:has(.door)", "normal")).toBe(':root:where(:not([data-text-size="large"])):has(.door)');
    expect(guardSelector(".html", "large")).toBe(':where(:root[data-text-size="large"]) .html');
  });

  it("보통과 크게의 규칙을 나란히 만들고, 기준은 브라우저의 기본 글꼴 크기를 따르게 rem으로 적는다", async () => {
    expect(await run("@media (min-width: 1200px) { .a, .b { width: 600px } }")).toBe(
      '@media (min-width: 75rem) { :where(:root:not([data-text-size="large"])) .a, :where(:root:not([data-text-size="large"])) .b { width: 37.5rem } }' +
        '@media (min-width: 84.375rem) { :where(:root[data-text-size="large"]) .a, :where(:root[data-text-size="large"]) .b { width: 37.5rem } }',
    );
  });

  it("겹친 창 폭 기준은 한 번만 가르고 안쪽 기준도 함께 넓힌다", async () => {
    const out = await run("@media (min-width: 800px) { @media (max-width: 1600px) { .a { gap: 8px } } }");
    expect(out.match(/\.a/g)).toHaveLength(2);
    expect(out).toContain("(min-width: 56.25rem)");
    expect(out).toContain("(max-width: 112.5rem)");
  });

  it("규칙 안에 든 창 폭 기준도 가른다", async () => {
    const out = await run(".a { color: red; @media (max-width: 800px) { height: 32px } }");
    expect(out).toContain('@media (max-width: 50rem) { :where(:root:not([data-text-size="large"])) & { height: 2rem } }');
    expect(out).toContain('@media (max-width: 56.25rem) { :where(:root[data-text-size="large"]) & { height: 2rem } }');
  });
});

describe("그 밖의 규칙", () => {
  it("상자 폭 기준은 rem으로 바꾸고(뿌리 글자 크기를 따른다), 인쇄와 @property는 그대로 둔다", async () => {
    expect(await run("@container (min-width: 1180px) { .a { width: 300px } }")).toBe("@container (min-width: 73.75rem) { .a { width: 18.75rem } }");
    const print = "@media print { .a { width: 300px } }";
    expect(await run(print)).toBe(print);
    const property = '@property --x { syntax: "<length>"; inherits: false; initial-value: 8px }';
    expect(await run(property)).toBe(property);
  });
});
