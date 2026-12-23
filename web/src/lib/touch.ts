import { useEffect } from "react";

/** 손가락으로 쓰는 기기(태블릿). 마우스를 붙인 태블릿과 터치 되는 노트북은 아니다. styles.css의 touch 변형과 같은 조건. */
export const TOUCH = "(hover: none) and (pointer: coarse)";

const isField = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el.matches('input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"]), textarea');

/** 화면 키보드로 볼 만큼 줄어든 높이. 주소 줄이 나타나고 사라지는 것(100px 안쪽)은 세지 않는다. */
const KEYBOARD_MIN = 120;

/**
 * 태블릿에서 화면 키보드가 올라오면: 보이는 높이를 --room에 적고(찾기 목록·오른쪽 판이 그 안에 들도록), 가려진 만큼 아래를 넓혀
 * 기록 단추까지 넘겨 볼 수 있게 하고, 치던 칸을 위로 올린다. 내려가면 모두 되돌린다.
 */
export function useKeyboardRoom() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv || !window.matchMedia?.(TOUCH).matches) return;
    const root = document.documentElement;
    /** 키보드가 없을 때의 높이. 기기를 돌리면(폭이 바뀌면) 새로 잰다. */
    let full = { width: vv.width, height: vv.height };
    let up = false;
    const clear = () => {
      root.style.removeProperty("--room");
      root.style.removeProperty("--keyboard");
    };
    const fit = () => {
      // 두 손가락으로 키운 것은 키보드가 아니다.
      if (vv.scale > 1.01) return;
      if (Math.abs(vv.width - full.width) > 1) full = { width: vv.width, height: isField(document.activeElement) ? window.innerHeight : vv.height };
      else full.height = Math.max(full.height, vv.height);
      const now = full.height - vv.height > KEYBOARD_MIN;
      if (now) {
        root.style.setProperty("--room", `${Math.round(vv.height)}px`);
        // 안드로이드는 화면 자체가 줄고(index.html의 interactive-widget), 아이패드는 그대로라 가려진 만큼 직접 넓힌다.
        root.style.setProperty("--keyboard", `${Math.max(0, Math.round(window.innerHeight - vv.height))}px`);
        if (!up) raise();
      } else if (up) clear();
      up = now;
    };
    /** 치는 칸을 보이는 자리의 위쪽으로. 아래에 뜨는 찾기 목록까지 보이게. */
    const raise = () => {
      if (isField(document.activeElement)) document.activeElement.scrollIntoView({ block: "start" });
    };
    // 키보드를 내리지 않고 다른 칸으로 옮겼을 때(대기 고객을 눌러 상품 칸으로 등).
    const moved = () => {
      if (up) requestAnimationFrame(raise);
    };
    vv.addEventListener("resize", fit);
    document.addEventListener("focusin", moved);
    return () => {
      vv.removeEventListener("resize", fit);
      document.removeEventListener("focusin", moved);
      clear();
    };
  }, []);
}
