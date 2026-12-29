/** 이 화면이 어디서 열렸는지. 막는 것은 서버가 하고(앱 안 브라우저), 여기서는 미리 알려 줄 때만 쓴다. */

/** 카카오톡 같은 앱 안에서 열린 브라우저. 저장소가 따로라 등록이 남지 않는다. 서버의 user-agent.ts와 같은 조건. */
export const inApp = (ua = navigator.userAgent): boolean => /KAKAOTALK|NAVER\(inapp|\bLine\/|FBAN|FBAV|Instagram|DaumApps|BAND\/|; wv\)/i.test(ua);
export const inKakao = (ua = navigator.userAgent): boolean => /KAKAOTALK/i.test(ua);

/** 아이패드의 브라우저 탭. 홈 화면에 추가한 앱과 저장소가 달라, 여기서 등록하면 앱에서 다시 등록해야 한다. 아이패드의 사파리는 자기를 Mac이라고 한다. */
export function inIpadTab(): boolean {
  const ipad = /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const app = (navigator as { standalone?: boolean }).standalone === true || !!window.matchMedia?.("(display-mode: standalone)").matches;
  return ipad && !app;
}
