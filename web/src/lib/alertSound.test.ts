import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** 만든 음마다 [시작, 끝, 높이]. */
let notes: { start: number; stop: number; pitch: number }[] = [];
let resume: () => Promise<void> = () => Promise.resolve();

class FakeAudioContext {
  currentTime = 10;
  state = "running";
  destination = {};
  resume = () => resume();
  createOscillator() {
    const note = { start: 0, stop: 0, pitch: 0 };
    notes.push(note);
    return {
      type: "",
      frequency: { set value(v: number) { note.pitch = v; } },
      connect: <T>(to: T) => to,
      start: (t: number) => void (note.start = t),
      stop: (t: number) => void (note.stop = t),
    };
  }
  createGain() {
    return { gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: <T>(to: T) => to };
  }
}
class Suspended extends FakeAudioContext {
  override state = "suspended";
}

beforeEach(() => {
  notes = [];
  resume = () => Promise.resolve();
  // 소리 장치는 한 번 만들어 계속 쓰므로 시험마다 모듈을 새로 부른다.
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const load = () => import("./alertSound");

describe("알림음(#40)", () => {
  it("낮은 음에서 높은 음으로 두 음, 0.3초쯤", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    (await load()).alertBlocked();
    expect(notes).toHaveLength(2);
    expect(notes[1]!.pitch).toBeGreaterThan(notes[0]!.pitch);
    expect(notes[1]!.stop - notes[0]!.start).toBeCloseTo(0.3, 5);
  });

  it("이 PC에서 꺼 두면 막혀도 울리지 않고, 들어 보기는 울린다", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    localStorage.setItem("fbpos.alertSound", "off");
    const { alertBlocked, playAlertSound } = await load();
    alertBlocked();
    expect(notes).toHaveLength(0);
    playAlertSound();
    expect(notes).toHaveLength(2);
  });

  it("저장하지 못해 이 탭에만 두었던 값은 다른 탭에서 저장하면 버린다", async () => {
    vi.stubGlobal("AudioContext", FakeAudioContext);
    const { useAlertSound } = await import("./alertSound");
    const { renderHook, act } = await import("@testing-library/react");
    const { result } = renderHook(() => useAlertSound());
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("꽉 참");
    });
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    full.mockRestore();
    // 다른 탭에서 켠 것으로 저장
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: "fbpos.alertSound", newValue: null })));
    expect(result.current[0]).toBe(true);
  });

  it("소리를 만들 수 없는 브라우저에서도 오류가 나지 않는다", async () => {
    const { alertBlocked } = await load();
    vi.stubGlobal("AudioContext", undefined);
    expect(() => alertBlocked()).not.toThrow();
    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("막힘"); } });
    expect(() => alertBlocked()).not.toThrow();
  });

  it("브라우저가 막아 두었으면 풀릴 때 울리되, 너무 늦게 풀리면 지난 일은 울리지 않는다", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubGlobal("AudioContext", Suspended);
    const { alertBlocked } = await load();
    alertBlocked();
    await Promise.resolve();
    expect(notes).toHaveLength(2);

    let unlock!: () => void;
    resume = () => new Promise((r) => (unlock = r));
    alertBlocked();
    vi.setSystemTime(Date.now() + 5_000);
    unlock();
    await Promise.resolve();
    await Promise.resolve();
    expect(notes).toHaveLength(2);

    resume = () => Promise.reject(new Error("막힘"));
    expect(() => alertBlocked()).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toHaveLength(2);
  });
});
