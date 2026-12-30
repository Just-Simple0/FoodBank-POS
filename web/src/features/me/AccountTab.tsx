import type { ReactNode } from "react";
import { displayNameOf, PC_KIND_LABEL, ROLE_LABEL } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { PinChangeForm } from "../../app/PinScreens";
import { Card } from "./Card";
import { ChangesCard } from "./ChangesCard";
import { ManualCard } from "./ManualCard";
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
  const { kind, name } = me.device;
  return (
    <Card title="계정">
      <dl className="mt-0.5 grid grid-cols-[120px_minmax(0,1fr)] items-baseline gap-y-2.5 text-[15px]">
        <Row label="이름">
          <b className="font-bold">{displayNameOf(me)}</b>
        </Row>
        <Row label="역할">{ROLE_LABEL[me.user.role]}</Row>
        <Row label="지금 PC">
          <span className="min-w-0 break-words">{name}</span>
          {name !== PC_KIND_LABEL[kind] && <span className="text-[13.5px] text-mut">{PC_KIND_LABEL[kind]}</span>}
        </Row>
        <Row label="잠금">손대지 않으면 {Math.round(me.pin.idleMs / 60_000)}분 뒤 저절로 잠겨요</Row>
      </dl>
    </Card>
  );
}

/** 계정(ME-04~05): 왼쪽은 계정과 이 PC, 바뀐 점, 설명서, 오른쪽은 PIN 바꾸기. 창이 1200px보다 좁으면 한 줄로 세운다. */
export function AccountTab() {
  return (
    <div className="-m-1 flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-1 min-[1200px]:flex-row min-[1200px]:gap-5 [&>*]:shrink-0">
      <div className="flex flex-col gap-3.5 min-[1200px]:w-[560px]">
        <AccountCard />
        <PcCard />
        <ChangesCard />
        <ManualCard />
      </div>
      <div className="min-[1200px]:w-[560px] min-[1200px]:shrink!">
        <Card title="PIN" description="나를 고른 뒤 넣는 숫자 6자리예요. 다른 사람이 알게 됐으면 바꾸세요.">
          <PinChangeForm />
        </Card>
      </div>
    </div>
  );
}
