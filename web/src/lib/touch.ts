/**
 * 손가락으로 쓰는 기기(태블릿). 주로 쓰는 것이 마우스인 터치 노트북은 아니다. styles.css의 touch 변형과 같은 조건.
 * hover는 보지 않는다: 펜이 있는 갤럭시 탭은 올려 볼 수 있다고 알린다.
 */
export const TOUCH = "(pointer: coarse)";
/** 지금 손가락으로 쓰는 기기인지. 누를 때 뜨는 안내 글을 고르는 데 쓴다. */
export const isTouch = () => !!window.matchMedia?.(TOUCH).matches;

const isField = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el.matches('input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"]), textarea');

/** 화면 키보드로 볼 만큼 줄어든 높이. 주소 줄이 나타나고 사라지는 것(100px 안쪽)은 세지 않는다. */
const KEYBOARD_MIN = 120;

/**
 * 태블릿에서 화면 키보드가 올라오면 치던 칸을 보이는 자리의 위로 올리고, 화면이 쓸 값 네 가지를 적는다. 내려가면 모두 되돌린다.
 * --room      보이는 높이. 찾기 목록과 오른쪽 판이 그 안에 들게 한다.
 * --below     키보드가 차지한 높이. 본문 아래를 그만큼 넓혀 기록 단추까지 넘겨 볼 수 있게 한다.
 * --keyboard  고정된 것(fixed)의 아래쪽이 가려진 높이. 안드로이드는 화면 자체가 줄어(index.html의 interactive-widget) 0이다.
 * --pan       아이패드가 화면을 밀어 올려 고정된 것의 위쪽이 잘린 높이.
 * 앱이 열릴 때 한 번 켠다(main.tsx). 화면마다 새로 켜면, 키보드를 띄운 채 다음 화면으로 넘어갔을 때(PIN → 창구) 안드로이드에서는 온 높이를 알 수 없다.
 */
export function startKeyboardRoom(): () => void {
  const vv = window.visualViewport;
  const touch = window.matchMedia?.(TOUCH);
  if (!vv || !touch) return () => {};
  const root = document.documentElement;
  const NAMES = ["--room", "--below", "--keyboard", "--pan"] as const;
  let up = false;
  /** 키보드가 없을 때의 크기와, 그때의 기기 화면 높이(돌렸는지 아는 데 쓴다). */
  let full = { width: 0, height: 0, screen: 0 };

  const clear = () => {
    NAMES.forEach((n) => root.style.removeProperty(n));
    up = false;
  };
  /** 치는 칸을 보이는 자리의 위쪽으로. 아래에 뜨는 찾기 목록까지 보이게. */
  const raise = () => {
    if (isField(document.activeElement)) document.activeElement.scrollIntoView({ block: "start" });
  };
  const fit = () => {
    // 두 손가락으로 키워 보고 있으면 그만큼 좁게 재어지므로 되돌려 센다.
    const width = vv.width * vv.scale;
    const height = vv.height * vv.scale;
    const typing = isField(document.activeElement);
    const turnedOrResized = Math.abs(width - full.width) > 1;
    const screen = window.screen.height;
    if (typing && turnedOrResized) {
      // 키보드를 띄운 채 돌리면 안드로이드는 innerHeight도 키보드만큼 줄어 있다. 돌린 화면의 높이에서 주소 줄 같은 테두리를 빼고 잰다.
      const turned = up && screen !== full.screen ? screen - (full.screen - full.height) : 0;
      full = { width, height: Math.max(height, window.innerHeight, turned), screen };
    } else if (turnedOrResized || (!typing && !up)) {
      // 키보드는 글자 칸에 있을 때만 올라온다. 그 밖에는 지금이 온 높이다(기기를 돌리는 중에 잘못 잰 것도 여기서 바로잡힌다).
      full = { width, height, screen };
    } else {
      // 칸을 막 떠나 키보드가 내려가는 중이면 중간 높이를 온 높이로 삼지 않는다.
      full.height = Math.max(full.height, height);
    }
    const covered = full.height - height;
    if (covered <= KEYBOARD_MIN) {
      if (up) clear();
      return;
    }
    const pan = vv.scale > 1.01 ? 0 : vv.offsetTop;
    const values = [height, covered, Math.max(0, window.innerHeight - height - pan), pan];
    NAMES.forEach((n, i) => root.style.setProperty(n, `${Math.round(values[i]!)}px`));
    if (!up) raise();
    up = true;
  };
  // 키보드를 내리지 않고 다른 칸으로 옮겼을 때(대기 고객을 눌러 상품 칸으로 등).
  const moved = () => {
    if (up) requestAnimationFrame(raise);
  };

  const stop = () => {
    vv.removeEventListener("resize", fit);
    vv.removeEventListener("scroll", fit);
    document.removeEventListener("focusin", moved);
    clear();
  };
  // 태블릿에 마우스가 달린 자판을 붙였다 떼면 바뀐다.
  const start = () => {
    stop();
    if (!touch.matches) return;
    full = { width: 0, height: 0, screen: 0 };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    document.addEventListener("focusin", moved);
  };
  start();
  touch.addEventListener?.("change", start);
  return () => {
    touch.removeEventListener?.("change", start);
    stop();
  };
}
