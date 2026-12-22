import { useEffect, useRef } from "react";

/** 기록한 바로 뒤 같은 손놀림을 받지 않는 시간. */
export const RECORD_PAUSE_MS = 1200;

/** 단축키에 딸린 키. 이것만 다시 누른 것은 새로 한 일이 아니다. */
const SAME_REFLEX = new Set(["Enter", "Control", "Meta", "Shift", "Alt"]);

/**
 * 기록하면 다음 고객으로 저절로 넘어가므로, 무심코 한 번 더 누른 Ctrl+Enter나 두 번 누르기가 다음 고객까지 기록한다.
 * 기록한 뒤 잠깐은 그 손놀림을 흘려보낸다. 그사이 다른 키를 치거나(바코드를 찍거나) 어디든 누르면 새로 일을 시작한 것이라 바로 받는다.
 */
export function useRecordPause() {
  const recordedAt = useRef(-Infinity);
  const moved = useRef(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!SAME_REFLEX.has(e.key)) moved.current = true;
    };
    const onPointer = () => {
      moved.current = true;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  const justNow = () => Date.now() - recordedAt.current < RECORD_PAUSE_MS;
  return useRef({
    /** 방금 기록했다. */
    start() {
      recordedAt.current = Date.now();
      moved.current = false;
    },
    /** 이 Ctrl+Enter를 흘려보낼지. */
    ignoresKey: () => justNow() && !moved.current,
    /** 이 누르기를 흘려보낼지. 두 번 누르기의 둘째만(clicks는 이어 누른 수). */
    ignoresClick: (clicks: number) => clicks > 1 && justNow(),
  }).current;
}
export type RecordPause = ReturnType<typeof useRecordPause>;
