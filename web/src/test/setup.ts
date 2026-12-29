import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";
import { releaseLocks } from "./locks";

// 시험의 오늘은 늘 2026년 12월 23일(수) 낮이다. 가짜 자료의 날짜가 고정이라, 해가 바뀌면 '올해면 연도를 뺀다', '이번 달' 같은 화면이 달라져
// 코드가 그대로여도 시험이 깨진다. 시각은 그때부터 그대로 흐르고, 다른 날을 보는 시험은 vi.useFakeTimers로 바꿔 쓴다.
const RealDate = Date;
const shift = RealDate.UTC(2026, 11, 23, 3) - RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + shift);
    else super(...(args as [number]));
  }
  static override now() {
    return RealDate.now() + shift;
  }
} as DateConstructor;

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
  releaseLocks();
  // 옆 줄 접힘·글자 크기처럼 브라우저에 기억해 두는 값도 시험마다 비운다.
  localStorage.clear();
  (await import("../app/sidebarPref")).resetSidebarMemo();
  (await import("../app/pinLocal")).resetPinLocal();
  (await import("../lib/textSize")).applyTextSize();
  (await import("../components/toast")).resetToastsForTest();
  (await import("../lib/savedRows")).resetSavedRowsForTest();
});
