import { useCallback, useSyncExternalStore } from "react";

/**
 * 창구에서 일이 막혔을 때의 짧은 알림음(#40). 소리 파일 없이 브라우저가 만들어 오프라인에서도 울린다.
 * 켜고 끄기는 PC(브라우저)마다 기억하고 서버에 보내지 않는다. 처음에는 켜져 있다.
 */
const KEY = "fbpos.alertSound";
const listeners = new Set<() => void>();
/** 저장이 막힌 브라우저에서 이번 화면 동안만 쓰는 값. */
let unsaved: boolean | null = null;

function isOn(): boolean {
  if (unsaved !== null) return unsaved;
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

function setOn(on: boolean) {
  unsaved = null;
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, "off");
  } catch {
    unsaved = on;
  }
  for (const l of listeners) l();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

// 다른 탭에서 바꾼 것도 바로 따른다. 저장하지 못해 이 탭에만 두었던 값은 버려 두 탭이 어긋나지 않게 한다.
// 창구처럼 스위치가 없는 화면에서도 버려야 하므로 화면이 아니라 여기서 듣는다.
window.addEventListener("storage", (e) => {
  if (e.key !== KEY && e.key !== null) return;
  unsaved = null;
  for (const l of listeners) l();
});

export function useAlertSound(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, isOn, () => true);
  return [on, useCallback((next: boolean) => setOn(next), [])];
}

/** 두 음: 낮은 음 → 높은 음. 모두 합쳐 약 0.3초. [시작(초), 길이(초), 높이(Hz)] */
const NOTES = [
  [0, 0.13, 660],
  [0.15, 0.15, 880],
] as const;
const VOLUME = 0.22;
/** 브라우저가 소리를 막고 있다가 늦게 풀리면, 이보다 오래된 일은 울리지 않는다(뒤늦게 울려 헷갈리지 않게). */
const STALE_MS = 500;

let context: AudioContext | null = null;

function ring(ctx: AudioContext) {
  for (const [at, length, pitch] of NOTES) {
    const start = ctx.currentTime + at;
    const tone = ctx.createOscillator();
    const gain = ctx.createGain();
    tone.type = "triangle";
    tone.frequency.value = pitch;
    // 뚝 끊기는 소리가 나지 않게 짧게 커졌다가 서서히 줄인다.
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(VOLUME, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
    tone.connect(gain).connect(ctx.destination);
    tone.start(start);
    tone.stop(start + length);
  }
}

/** 알림음을 한 번 울린다(「들어 보기」). 브라우저가 소리를 막거나 만들지 못하면 조용히 넘어간다. */
export function playAlertSound(): void {
  try {
    const ctx = (context ??= new AudioContext());
    if (ctx.state === "running") return ring(ctx);
    const asked = Date.now();
    ctx.resume().then(
      () => {
        if (Date.now() - asked <= STALE_MS) ring(ctx);
      },
      () => undefined,
    );
  } catch {
    // 소리는 거드는 것이고 화면 글이 늘 함께 나온다.
  }
}

/** 창구에서 막힌 순간에 부른다. 이 PC에서 꺼 두었으면 울리지 않는다. */
export function alertBlocked(): void {
  if (isOn()) playAlertSound();
}
