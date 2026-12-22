// PostCSS는 Vite가 이미 쓰는 것이다. 타입만 빌려 쓰고 새 의존성으로 들이지 않는다.
import type { AtRule, Helpers, Plugin, Root } from "postcss";
import { LARGE, LARGE_SCALE, ROOT_PX, TEXT_SIZE_ATTR } from "../src/lib/textSizeScale.ts";

/**
 * 글자 '크게'(#41)를 위한 CSS 변환. Vite가 원래 거치는 PostCSS 단계에 끼우므로 개발 서버와 빌드가 같다.
 *
 * 1. px → rem: 화면 코드는 시안의 px를 그대로 적고, 뿌리 글자 크기를 바꾸면 모두 함께 커진다.
 *    가는 선·초점 테두리·그림자·1px은 그대로 둔다(굵어지거나 흐려지기만 한다).
 * 2. 창 폭 기준: 여기의 rem은 브라우저의 기본 글꼴 크기다. px를 rem으로 바꿔, 브라우저 글꼴을 키운 PC에서도 커진 칸에 맞춰 바뀌게 한다.
 *    그래도 앱이 바꾼 뿌리 글자 크기는 따르지 않는다. 그대로 두면 칸만 커져 넘치므로,
 *    '크게'일 때는 기준도 같은 배율로 넓힌 규칙을 하나 더 둔다. 그래서 1920px 창의 '크게'는 1707px 창의 '보통'과 같은 배치다.
 */

/** 글·주소 안의 px는 건너뛰고, 숫자에 붙은 px만 고른다(이름 속의 px는 아님). */
const PX = /"[^"]*"|'[^']*'|url\([^)]*\)|(?<![\w.-])(-?(?:\d+\.?\d*|\.\d+)(?:e\+?\d+)?)px\b/gi;
/** 폭이 커져도 굵어지지 않을 것: 초점 테두리, 그림자, 밑줄, 번짐. */
const KEEP = /^(outline(-width|-offset)?|box-shadow|text-shadow|filter|backdrop-filter|stroke-width|text-underline-offset|text-decoration-thickness|--shadow-.+|--tw-(ring|shadow|inset|drop|blur|backdrop).*)$/;
const BORDER = /^border(-(top|right|bottom|left|inline|block)(-(start|end))?)?(-width)?$/;
/** 테두리는 이 굵기까지 선이고, 그보다 굵으면 모양(화살표·점)이라 함께 키운다. */
const LINE_MAX = 3;
/** 끝없이 둥글게(calc(infinity * 1px)) 같은 값은 길이가 아니다. */
const HUGE = 9999;

export function pxToRem(value: string, keepUpTo = 1): string {
  return value.replace(PX, (all, digits: string | undefined) => {
    if (digits === undefined) return all;
    const px = Number(digits);
    if (Math.abs(px) <= keepUpTo || Math.abs(px) >= HUGE) return all;
    return `${+(px / ROOT_PX).toFixed(6)}rem`;
  });
}

export function convertDeclaration(prop: string, value: string): string {
  if (KEEP.test(prop)) return value;
  return pxToRem(value, BORDER.test(prop) ? LINE_MAX : 1);
}

const WIDTH = /\bwidth\b/i;
const LENGTH = /(\d+\.?\d*|\.\d+)(px|rem|em)\b/gi;

/** 창 폭 기준을 '크게' 배율만큼 넓힌다. 폭을 보지 않는 조건(인쇄, 움직임 줄이기)은 null. */
export function widenMedia(params: string): string | null {
  if (!WIDTH.test(params)) return null;
  return params.replace(LENGTH, (_, n: string, unit: string) => `${+(Number(n) * LARGE_SCALE).toFixed(6)}${unit}`);
}

/** 우선순위를 바꾸지 않게 :where로만 가른다. */
const ON = `[${TEXT_SIZE_ATTR}="${LARGE}"]`;
const guards = { large: ON, normal: `:not(${ON})` };

/** 선택자 앞에 '뿌리가 이 크기일 때'를 붙인다. 뿌리를 고르는 선택자는 뿌리 자신에게 붙인다. */
export function guardSelector(selector: string, size: keyof typeof guards): string {
  const root = /^(:root|html)(?![\w-])/.exec(selector);
  if (root) return `${root[0]}:where(${guards[size]})${selector.slice(root[0].length)}`;
  return `:where(:root${guards[size]}) ${selector}`;
}

function guard(node: AtRule, size: keyof typeof guards, { Rule }: Helpers) {
  const inRule = (() => {
    for (let p = node.parent; p; p = p.parent as typeof p) if (p.type === "rule") return true;
    return false;
  })();
  if (inRule) {
    // 규칙 안에 든 미디어 쿼리(CSS 중첩).
    const wrap = new Rule({ selector: guardSelector("&", size) });
    wrap.append(node.nodes ?? []);
    node.append(wrap);
    return;
  }
  const visit = (parent: AtRule) => {
    for (const child of parent.nodes ?? []) {
      if (child.type === "rule") child.selectors = child.selectors.map((s) => guardSelector(s, size));
      else if (child.type === "atrule" && !/keyframes$/i.test(child.name)) visit(child);
    }
  };
  visit(node);
}

const isWidthMedia = (node: AtRule) => node.name === "media" && WIDTH.test(node.params);

function splitMedia(node: AtRule, helpers: Helpers) {
  const large = node.clone();
  const widen = (at: AtRule) => {
    if (at.name === "media") at.params = widenMedia(at.params) ?? at.params;
  };
  widen(large);
  large.walkAtRules(widen);
  node.after(large);
  guard(node, "normal", helpers);
  guard(large, "large", helpers);
}

const inside = (node: { parent?: unknown }, test: (at: AtRule) => boolean) => {
  for (let p = node.parent as AtRule | undefined; p; p = p.parent as AtRule | undefined) if (p.type === "atrule" && test(p)) return true;
  return false;
};

export function textSizeCss(): Plugin {
  return {
    postcssPlugin: "text-size-css",
    Once(root: Root, helpers: Helpers) {
      root.walkDecls((decl) => {
        // @property의 처음 값은 rem을 받지 않는다. 종이 크기는 화면 글자 크기와 상관없다.
        if (inside(decl, (at) => at.name === "property" || (at.name === "media" && /\bprint\b/.test(at.params)))) return;
        const next = convertDeclaration(decl.prop, decl.value);
        if (next !== decl.value) decl.value = next;
      });
      // 상자 폭 기준(@container)의 rem은 지금 뿌리 글자 크기를 따르므로 단위만 바꾸면 된다.
      root.walkAtRules("container", (at) => {
        at.params = pxToRem(at.params);
      });
      const media: AtRule[] = [];
      root.walkAtRules("media", (at) => {
        if (isWidthMedia(at)) at.params = pxToRem(at.params);
        if (isWidthMedia(at) && !inside(at, isWidthMedia)) media.push(at);
      });
      for (const at of media) splitMedia(at, helpers);
    },
  };
}
