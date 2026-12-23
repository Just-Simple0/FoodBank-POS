import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// 화면 시험은 앱을 통째로 띄우고 첫 자료를 기다린다. 기본 1초는 느린 PC(Windows 자동 검사)에서 띄우는 데만 다 쓰이기도 해 넉넉히 둔다.
// 찾는 것이 나오면 바로 넘어가므로 통과하는 시험은 느려지지 않는다.
configure({ asyncUtilTimeout: 5_000 });

// 사무실 PC는 모두 FHD. 시험 창(jsdom 기본 폭 1024)도 넓은 창처럼 보이게, 화면 폭 조건은 모두 맞지 않는 것으로 둔다.
// 좁은 창을 보는 시험은 vi.stubGlobal("matchMedia", …)로 바꿔 쓴다.
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }),
});

// 화면을 치우면 떠 있던 알림도 사라지므로, 기억해 둔 알림 목록도 비운다(앞 시험의 오류가 다음 시험의 알림을 막지 않게).
// 시험 파일이 sonner를 흉내 낼 수 있게, 알림 모듈은 그 시험이 불러온 것을 늦게 불러 쓴다.
afterEach(async () => {
  cleanup();
  // 옆 줄 접힘·글자 크기처럼 브라우저에 기억해 두는 값도 시험마다 비운다.
  localStorage.clear();
  (await import("../app/sidebarPref")).resetSidebarMemo();
  (await import("../lib/textSize")).applyTextSize();
  (await import("../components/toast")).resetToastsForTest();
  (await import("../lib/savedRows")).resetSavedRowsForTest();
});
