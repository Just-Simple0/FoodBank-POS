import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// 화면을 치우면 떠 있던 알림도 사라지므로, 기억해 둔 알림 목록도 비운다(앞 시험의 오류가 다음 시험의 알림을 막지 않게).
// 시험 파일이 sonner를 흉내 낼 수 있게, 알림 모듈은 그 시험이 불러온 것을 늦게 불러 쓴다.
afterEach(async () => {
  cleanup();
  // 옆 줄 접힘처럼 브라우저에 기억해 두는 값도 시험마다 비운다.
  localStorage.clear();
  (await import("../app/sidebarPref")).resetSidebarMemo();
  (await import("../components/toast")).resetToastsForTest();
});
