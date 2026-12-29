import { createContext, useContext } from "react";

/**
 * 업데이트하면 서버만 새로 켜지고, 다른 PC에 열려 있던 화면은 새로 고칠 때까지 옛 코드로 돈다.
 * 서버는 지금 내보내는 화면의 빌드를 내 상태(/api/me)에 함께 준다. 이 창이 처음 받은 것과 달라졌으면 옛 화면이다.
 */
let loaded: string | null = null;

export function isOldScreen(build: string | null | undefined): boolean {
  if (!build) return false;
  loaded ??= build;
  return build !== loaded;
}

/** 시험에서만. */
export function resetOldScreen() {
  loaded = null;
}

export const OldScreenContext = createContext(false);
export const useOldScreen = () => useContext(OldScreenContext);
