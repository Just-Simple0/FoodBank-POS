import type { ReactNode } from "react";
import type { Me } from "../api/me";
import { displayNameOf } from "../api/me";
import { Button } from "../components/Button";
import { GiftBox } from "../components/Icon";
import { Tag } from "../components/Tag";
import { formatCount } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";

/** 앱을 쓸 수 없을 때 보이는 한 장짜리 안내. 무슨 일인지, 누가 무엇을 하면 되는지만 말한다. */
export function StateLayout({
  tag,
  title,
  children,
  footer,
}: {
  tag?: ReactNode;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <main className="flex min-h-dvh items-center justify-center px-5 py-12">
      <section className="w-full max-w-[30rem]">
        <p translate="no" className="mb-8 flex items-center gap-2 text-[15px] font-extrabold tracking-tight text-forest">
          <GiftBox size={24} />
          FoodBank POS
        </p>
        {tag && <div className="mb-3">{tag}</div>}
        <h1 className="text-[24px] leading-tight font-extrabold tracking-[-0.03em] text-balance text-forest">{title}</h1>
        <div className="mt-4 space-y-3 text-[16px] text-mut text-pretty">{children}</div>
        {footer && <div className="mt-8 border-t border-line pt-5 text-sm text-mut">{footer}</div>}
      </section>
    </main>
  );
}

function Who({ me }: { me: Me }) {
  const name = displayNameOf(me);
  return (
    <>
      접속한 계정: <span className="font-semibold text-ink">{name}</span>
      {me.user.login && name !== me.user.login && (
        <span translate="no" className="break-all text-mut">
          {" "}
          ({me.user.login})
        </span>
      )}
    </>
  );
}

export function AccessStateScreen({ me, onRetry, retrying }: { me: Me; onRetry: () => void; retrying: boolean }) {
  const retry = (
    <Button className="mt-2" onClick={onRetry} pending={retrying}>
      다시 확인
    </Button>
  );

  switch (me.state) {
    case "pending_user":
      return (
        <StateLayout tag={<Tag tone="yellow">승인 대기</Tag>} title="책임자 승인을 기다리고 있어요" footer={<Who me={me} />}>
          <p>처음 접속한 계정이라 책임자가 승인해야 쓸 수 있어요. 책임자에게 알림이 갔어요.</p>
          <p>승인되면 이 화면이 저절로 바뀌어요. 이 창은 닫아도 돼요.</p>
        </StateLayout>
      );
    case "disabled":
      return (
        <StateLayout tag={<Tag tone="red">사용 중지</Tag>} title="사용이 중지된 계정이에요" footer={<Who me={me} />}>
          <p>다시 쓰려면 책임자에게 사용 재개를 요청하세요.</p>
          {retry}
        </StateLayout>
      );
    case "device_limit":
      return (
        <StateLayout tag={<Tag tone="yellow">기기 수 초과</Tag>} title="이 기기는 아직 등록되지 않았어요" footer={<Who me={me} />}>
          <p>
            한 계정에 기기를 <span className="num font-semibold text-ink">{formatCount(me.maxDevices)}</span>대까지 등록할 수 있는데
            {me.activeDevices !== undefined && (
              <>
                {" "}
                이미 <span className="num font-semibold text-ink">{formatCount(me.activeDevices)}</span>대가
              </>
            )}{" "}
            등록돼 있어요.
          </p>
          <p>등록된 다른 기기에서 내 정보 → 기기 목록으로 가서 쓰지 않는 기기를 해제하거나, 책임자에게 해제를 요청하세요. 해제한 뒤 다시 확인을 누르세요.</p>
          {retry}
        </StateLayout>
      );
    case "device_conflict":
      return (
        <StateLayout tag={<Tag tone="red">다른 계정의 기기</Tag>} title="이 기기는 다른 계정에 등록돼 있어요" footer={<Who me={me} />}>
          <p>같은 기기를 두 계정이 함께 쓸 수 없어요. 책임자에게 이전 계정에서 이 기기를 해제해 달라고 요청하세요.</p>
          {retry}
        </StateLayout>
      );
    case "device_blocked":
      return (
        <StateLayout tag={<Tag tone="red">막힌 기기</Tag>} title="책임자가 해제한 기기예요" footer={<Who me={me} />}>
          <p>잃어버린 기기 등을 막으려고 해제된 기기예요. 다시 쓰려면 책임자에게 이 기기를 다시 허용해 달라고 요청하세요.</p>
          {retry}
        </StateLayout>
      );
    case "ok":
    case "pin_required":
      return null;
  }
}
