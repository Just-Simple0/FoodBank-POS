import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNarrowWindow } from "../app/sidebarPref";
import { applyTextSize, maxWidthQuery, rem, startTextSize, useTextScale, useTextSize } from "./textSize";

const root = document.documentElement;
const KEY = "fbpos.textSize";

beforeEach(() => {
  localStorage.clear();
  applyTextSize();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  applyTextSize();
});

describe("글자 크기(#41)", () => {
  it("처음에는 보통이고 뿌리 글자 크기를 건드리지 않는다", () => {
    const { result } = renderHook(() => useTextSize());
    expect(result.current[0]).toBe("normal");
    expect(root.style.fontSize).toBe("");
    expect(root).not.toHaveAttribute("data-text-size");
  });

  it("크게로 바꾸면 뿌리 글자 크기가 12.5% 커지고 저장되며, 보통으로 돌리면 지운다", () => {
    const { result } = renderHook(() => ({ size: useTextSize(), scale: useTextScale() }));
    act(() => result.current.size[1]("large"));
    expect(result.current.size[0]).toBe("large");
    expect(result.current.scale).toBe(1.125);
    expect(root.style.fontSize).toBe("112.5%");
    expect(root).toHaveAttribute("data-text-size", "large");
    expect(localStorage.getItem(KEY)).toBe("large");

    act(() => result.current.size[1]("normal"));
    expect(result.current.scale).toBe(1);
    expect(root.style.fontSize).toBe("");
    expect(root).not.toHaveAttribute("data-text-size");
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("앱을 열 때 기억한 크기를 바로 적용하고, 다른 탭에서 바꾼 것도 따라간다", () => {
    localStorage.setItem(KEY, "large");
    const stop = startTextSize();
    expect(root.style.fontSize).toBe("112.5%");
    localStorage.removeItem(KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(root.style.fontSize).toBe("");
    // 다른 설정이 바뀐 것은 상관없다.
    localStorage.setItem(KEY, "large");
    window.dispatchEvent(new StorageEvent("storage", { key: "fbpos.sidebar" }));
    expect(root.style.fontSize).toBe("");
    stop();
  });

  it("모르는 값이 저장돼 있으면 보통으로 연다", () => {
    localStorage.setItem(KEY, "huge");
    applyTextSize();
    expect(root.style.fontSize).toBe("");
  });

  it("저장이 막힌 브라우저에서도 이번 화면에서는 바뀐다", () => {
    const { result } = renderHook(() => useTextSize());
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("막힘");
    });
    act(() => result.current[1]("large"));
    expect(result.current[0]).toBe("large");
    expect(root.style.fontSize).toBe("112.5%");
    vi.restoreAllMocks();
    act(() => result.current[1]("normal"));
    expect(root.style.fontSize).toBe("");
  });

  it("저장하지 못해 들고 있던 값은 다른 탭이 저장하거나 지우면 버린다", () => {
    const stop = startTextSize();
    const { result } = renderHook(() => useTextSize());
    const fail = () => {
      throw new Error("막힘");
    };
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(fail);
    act(() => result.current[1]("large"));
    vi.restoreAllMocks();
    expect(result.current[0]).toBe("large");
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: null })));
    expect(result.current[0]).toBe("normal");
    stop();
  });

  it("코드에서 보는 창 폭 기준도 크게일 때 함께 넓어진다", () => {
    expect(rem(18)).toBe("1.125rem");
    expect(maxWidthQuery(1199)).toBe("(max-width: 74.9375rem)");
    let browserFont = 16;
    // 폭 1300px 창: 보통이면 넓은 창, 크게면 좁은 창(옆 줄을 접는다).
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: 1300 <= Number(/max-width: ([\d.]+)rem/.exec(q)?.[1] ?? 0) * browserFont,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { result, unmount } = renderHook(() => ({ narrow: useNarrowWindow(), size: useTextSize() }));
    expect(result.current.narrow).toBe(false);
    act(() => result.current.size[1]("large"));
    expect(maxWidthQuery(1199)).toBe("(max-width: 84.304688rem)");
    expect(result.current.narrow).toBe(true);
    act(() => result.current.size[1]("normal"));
    expect(result.current.narrow).toBe(false);
    unmount();
    // 브라우저의 기본 글꼴을 24px로 키운 PC: 칸이 커졌으니 보통이어도 좁은 창이다.
    browserFont = 24;
    expect(renderHook(() => useNarrowWindow()).result.current).toBe(true);
  });
});
