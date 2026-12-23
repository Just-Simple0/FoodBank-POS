import { useSyncExternalStore, type ReactNode } from "react";
import { Tag } from "../components/Tag";
import { TOUCH } from "../lib/touch";
import { StateLayout } from "./StateScreen";

/** 기기 화면의 짧은 쪽이 이보다 작으면 휴대폰이다. 작은 태블릿도 600px부터다. */
const PHONE_MAX = 600;

/**
 * 창의 폭이 아니라 기기 화면으로 가린다. 창을 좁힌 PC나 나눠 쓰는 태블릿, 화면 키보드가 올라온 태블릿은 그대로 쓰고,
 * 가로로 눕힌 휴대폰은 여전히 휴대폰이다.
 */
const isPhone = () => !!window.matchMedia?.(TOUCH).matches && Math.min(window.screen.width, window.screen.height) < PHONE_MAX;

/** 접는 휴대폰은 펴면 작은 태블릿이 된다. */
function subscribe(changed: () => void) {
  window.addEventListener("resize", changed);
  return () => window.removeEventListener("resize", changed);
}

/**
 * 휴대폰에서는 안내만 띄운다(#57). 창구와 표는 휴대폰 폭에 들어가지 않는다.
 * 문(Gate)보다 바깥이라 서버에 묻지 않는다: 열어 보기만 한 휴대폰이 기기로 등록되거나 승인 요청으로 가지 않는다.
 */
export function PhoneNotice({ children }: { children: ReactNode }) {
  const phone = useSyncExternalStore(subscribe, isPhone);
  if (!phone) return children;
  return (
    <StateLayout
      tag={<Tag tone="yellow">휴대폰</Tag>}
      title="PC나 태블릿에서 써 주세요"
      text={["휴대폰 화면에서는 아직 쓸 수 없어요.", "PC나 태블릿에서 이 주소를 그대로 열면 돼요."]}
    />
  );
}
