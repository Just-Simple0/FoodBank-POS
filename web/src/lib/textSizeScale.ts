/**
 * 글자 '크게'의 배율과 표시(#41). 화면 코드(lib/textSize.ts)와 빌드할 때의 CSS 변환(vite-plugins/textSizeCss.ts)이 함께 쓴다.
 * 빌드 설정에서도 불러오므로 React 같은 것을 들이지 않는다.
 */
export const LARGE_SCALE = 1.125;
/** 뿌리(html)에 붙이는 표시. 창 폭 기준(미디어 쿼리)을 배율만큼 옮기는 데 쓴다. */
export const TEXT_SIZE_ATTR = "data-text-size";
export const LARGE = "large";
/** px를 rem으로 바꿀 때의 1rem. */
export const ROOT_PX = 16;
