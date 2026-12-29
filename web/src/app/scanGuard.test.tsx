import { fireEvent, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useScanGuard } from "./scanGuard";

it("이어 치는 사이에 단추를 누르거나 Enter로 보냈으면 앞의 숫자는 세지 않는다", () => {
  const onScan = vi.fn();
  renderHook(() => useScanGuard(onScan));
  const input = document.body.appendChild(document.createElement("input"));
  // 한 번에 몰아 보내 사이 시간이 거의 없다.
  const type = (digits: string) => [...digits].map((key) => fireEvent.keyDown(input, { key }));
  type("123456");
  fireEvent.pointerDown(document.body);
  expect(type("482913").every(Boolean)).toBe(true);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  expect(type("482913").every(Boolean)).toBe(true);
  expect(onScan).not.toHaveBeenCalled();
  // 끊기지 않고 들어온 바코드는 그대로 버린다. 뒤의 Enter도.
  fireEvent.pointerDown(document.body);
  type("8801234567893");
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
  expect(onScan).toHaveBeenCalledTimes(1);
  input.remove();
});
