import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BackupLine } from "./BackupLine";

afterEach(() => {
  vi.useRealTimers();
});

it("화면을 연 채 자정(한국 시간)을 넘기면 「오늘」이 「어제」로 바뀐다", () => {
  vi.useFakeTimers({ now: new Date("2026-12-18T14:59:50Z") });
  render(<BackupLine b={{ at: "17:10", state: "ok", last: { at: "2026-12-18T08:12:00Z", size: null }, fail: null, missed: null }} />);
  const line = screen.getByRole("status");
  expect(line).toHaveTextContent("마지막 자동 백업 · 오늘 17:12");
  act(() => vi.advanceTimersByTime(40_000));
  expect(line).not.toHaveTextContent("오늘");
  expect(line).toHaveTextContent("마지막 자동 백업 · 어제 17:12");
});
