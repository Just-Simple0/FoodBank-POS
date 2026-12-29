import { createContext, useContext } from "react";

/**
 * 업데이트하면 서버만 새로 켜지고, 다른 PC에 열려 있던 화면은 새로 고칠 때까지 옛 코드로 돈다.
 * 서버는 지금 내보내는 화면의 빌드 파일들(/assets/이름-해시)을 내 상태(/api/me)에 함께 준다. 이 창이 열 때 받은 문서에 없는 것이 있으면 옛 화면이다.
 * 처음 받은 답과 견주지 않는다: 화면을 연 뒤 첫 답이 오기 전에 업데이트되면 옛 화면이 새것으로 보인다.
 */
export function isOldScreen(assets: string[] | undefined): boolean {
  if (!assets?.length) return false;
  const mine = new Set([...document.querySelectorAll("script[src], link[href]")].map((e) => e.getAttribute("src") ?? e.getAttribute("href")));
  return assets.some((a) => !mine.has(a));
}

export const OldScreenContext = createContext(false);
export const useOldScreen = () => useContext(OldScreenContext);
