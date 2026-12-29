import { Icon } from "../../components/Icon";
import { useCounter } from "./useCounter";

/**
 * 서버와 끊겼을 때 제목 줄 빈자리에 알린다. 담던 화면이 밀리지 않고, 끊긴 동안에도 계속 담을 수 있다.
 * 다시 이어져 못 보낸 것까지 모두 가면 잠깐 알리고 사라진다. 첫 실패는 잠깐 끊긴 것일 수 있어 알리지 않는다(counterSync.ts).
 */
export function LinkBand() {
  const { link, unsent } = useCounter().view;
  return (
    // 읽어 주는 자리는 늘 있어야 바뀐 글을 읽는다.
    <div role="status" className="mr-auto min-w-0 pb-2 @min-[1180px]:absolute @min-[1180px]:bottom-0 @min-[1180px]:left-[318px]">
      {link === "off" && (
        <p className="flex min-h-[38px] items-center gap-2.5 rounded-note bg-warnbg px-3.5 text-[14px] text-warn [animation:overlay-in_var(--dur-base)_var(--ease-out-quick)_both]">
          <Icon name="unplug" />
          <span>
            <b className="font-bold">연결이 끊겼어요.</b> 계속 담아도 돼요.{" "}
            {unsent > 0 && (
              <>
                담은 것은 <b className="font-bold">아직 다른 PC에 안 보여요.</b>
              </>
            )}
          </span>
        </p>
      )}
      {link === "back" && (
        <p className="flex min-h-[38px] items-center gap-2.5 rounded-note bg-mint px-3.5 text-[14px] text-forest [animation:overlay-in_var(--dur-base)_var(--ease-out-quick)_both]">
          <Icon name="check" />
          <span>
            <b className="font-bold">다시 연결됐어요.</b> 담은 것이 다른 PC에도 보여요.
          </span>
        </p>
      )}
    </div>
  );
}
