import type { ReactNode } from "react";
import { displayNameOf, ROLE_LABEL } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { PinChangeForm } from "../../app/PinScreens";
import { Tag } from "../../components/Tag";
import { Card } from "./Card";
import { DevicesCard } from "./DevicesCard";
import { PcCard } from "./PcCard";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[14px] text-mut">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">{children}</dd>
    </>
  );
}

function AccountCard() {
  const me = useActiveMe();
  return (
    <Card title="계정">
      <dl className="mt-0.5 grid grid-cols-[120px_minmax(0,1fr)] items-baseline gap-y-2.5 text-[15px]">
        <Row label="이름">
          <b className="font-bold">{displayNameOf(me)}</b>
        </Row>
        <Row label="Tailscale 계정">
          {me.user.mainPcOnly ? (
            <span className="text-mut">없음 · 사무실 PC에서만 쓰는 계정</span>
          ) : (
            <span translate="no" className="break-all">
              {me.user.login}
            </span>
          )}
        </Row>
        <Row label="역할">{ROLE_LABEL[me.user.role]}</Row>
        <Row label="지금 기기">
          {me.pin ? (
            <>
              사무실 PC <Tag tone="dark">공용</Tag>
              <span translate="no" className="text-[13.5px] break-all text-mut">
                {me.device.name}
              </span>
            </>
          ) : (
            <span translate="no" className="break-all">
              {me.device.name}
            </span>
          )}
        </Row>
        {me.pin && <Row label="잠금">손대지 않으면 {Math.round(me.pin.idleMs / 60_000)}분 뒤 저절로 잠겨요</Row>}
      </dl>
    </Card>
  );
}

/**
 * 계정·기기(ME-04~06): 왼쪽은 나에 대한 것(계정 · 이 PC · PIN), 오른쪽은 내 기기 표.
 * 창이 1360px보다 좁으면 한 줄로 세우고 이 안에서만 넘긴다.
 */
export function AccountTab() {
  const me = useActiveMe();
  return (
    <div className="-m-1 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-1 min-[1360px]:grid min-[1360px]:grid-cols-[clamp(420px,38%,560px)_minmax(0,1fr)] min-[1360px]:grid-rows-[minmax(0,1fr)] min-[1360px]:gap-x-5 min-[1360px]:overflow-hidden">
      <div className="flex shrink-0 flex-col gap-3.5 min-[1360px]:-m-1 min-[1360px]:min-h-0 min-[1360px]:overflow-y-auto min-[1360px]:p-1 [&>*]:shrink-0">
        <AccountCard />
        <PcCard />
        {me.user.pinSet && (
          <Card title="PIN" description="사무실 PC에서 나를 고른 뒤 넣는 숫자 6자리예요. 다른 사람이 알게 됐으면 바꾸세요.">
            <PinChangeForm />
          </Card>
        )}
      </div>
      <div className="flex min-w-0 shrink-0 flex-col max-[1359px]:h-[420px] min-[1360px]:min-h-0 min-[1360px]:shrink">
        <DevicesCard />
      </div>
    </div>
  );
}
