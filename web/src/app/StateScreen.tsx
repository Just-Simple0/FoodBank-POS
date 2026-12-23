import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Me } from "../api/me";
import { displayNameOf } from "../api/me";
import { Button } from "../components/Button";
import { GiftBox } from "../components/Icon";
import { Tag } from "../components/Tag";
import { cn } from "../lib/cn";
import { formatCount } from "../lib/format";
import { useDocumentTitle } from "../lib/useDocumentTitle";

/** 왼쪽 띠 아래에 적는 것(접속한 계정, 이 기기 등). sub는 이름 옆 작은 글(로그인 주소). */
export interface WhoRow {
  label: string;
  value: string;
  sub?: string | null;
}

/** 왼쪽 띠의 기기 줄. 기기 이름은 번역기가 바꾸지 않게 한다. */
export const DEVICE_LABEL = "이 기기";

/** 띠의 옅은 무늬: 선물 상자 로고를 크게 선으로. */
function Motif() {
  return (
    <svg aria-hidden focusable="false" viewBox="0 0 24 24" className="absolute top-[280px] -right-[150px] size-[420px] fill-none stroke-on-line opacity-30" strokeWidth={0.22}>
      {[
        [2, 2],
        [12.5, 2],
        [2, 12.5],
        [12.5, 12.5],
      ].map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="9.5" height="9.5" rx="1.6" />
      ))}
    </svg>
  );
}

/**
 * 문 앞 화면의 틀(4판): 왼쪽 숲색 띠(앱의 옆 줄을 넓힌 것)와 오른쪽 안내. 접속·PIN 화면이 모두 이 틀을 쓴다.
 * 왼쪽 띠에는 누구로 어느 기기에서 들어왔는지만 적는다. 누구인지 모르면 비워 둔다.
 */
export function DoorFrame({ who, sideNote, wide = false, children }: { who?: WhoRow[]; sideNote?: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className="door flex min-h-dvh max-[759px]:flex-col">
      <aside
        aria-label="접속 정보"
        className="sticky top-0 h-dvh w-(--door-w) shrink-0 overflow-hidden bg-forest text-on max-[759px]:relative max-[759px]:h-auto"
      >
        <Motif />
        <div className="relative flex h-full flex-col gap-8 overflow-y-auto p-14 pb-[52px] max-[1399px]:p-10 max-[1099px]:p-7 max-[759px]:gap-5">
          <p translate="no" className="flex items-center gap-3.5 text-[22px] font-extrabold tracking-[-0.02em]">
            <GiftBox size={40} />
            FoodBank POS
          </p>
          {who && who.length > 0 && (
            <div className="mt-auto flex flex-col gap-[22px]">
              <dl className="flex flex-col gap-4">
                {who.map((w) => (
                  <div key={w.label}>
                    <dt className="text-[13px] text-on-soft">{w.label}</dt>
                    <dd className="mt-[3px] text-[18px] font-bold">
                      {w.label === DEVICE_LABEL ? <span translate="no">{w.value}</span> : w.value}
                      {w.sub && (
                        <>
                          {" "}
                          <small translate="no" className="ml-1 text-[14px] font-medium text-on-soft">
                            {w.sub}
                          </small>
                        </>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
              {sideNote && <p className="keep-lines max-w-[380px] border-t border-on-line pt-4 text-[14.5px] leading-[1.6] text-on-soft">{sideNote}</p>}
            </div>
          )}
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 items-center px-[140px] py-12 max-[1399px]:px-16 max-[1099px]:px-10 max-[759px]:items-start max-[759px]:px-6">
        <div className={cn("flex w-full flex-col", wide ? "max-w-[1000px]" : "max-w-[640px]")}>{children}</div>
      </main>
    </div>
  );
}

interface StateLayoutProps {
  tag: ReactNode;
  title: string;
  /** 설명 문단들. 글 안의 \n은 줄바꿈으로 둔다. */
  text?: ReactNode[];
  children?: ReactNode;
  who?: WhoRow[];
  sideNote?: string;
  wide?: boolean;
}

/** 앱을 쓸 수 없거나 들어가기 전에 보이는 한 장짜리 안내. 무슨 일인지, 누가 무엇을 하면 되는지만 말한다. */
export function StateLayout({ tag, title, text, children, ...frame }: StateLayoutProps) {
  useDocumentTitle(title);
  return (
    <DoorFrame {...frame}>
      <div className="self-start [&>span]:h-7 [&>span]:px-[11px] [&>span]:text-[14px]">{tag}</div>
      <h1 className="mt-4 text-[38px] leading-[1.32] font-extrabold tracking-[-0.03em] text-balance text-forest max-[1099px]:text-[30px]">{title}</h1>
      {text && (
        <div className="mt-[18px] flex flex-col gap-2.5 text-[18px] leading-[1.65] text-pretty text-ink2 max-[1099px]:text-[16.5px]">
          {text.map((t, i) => (
            <p key={i} className="keep-lines">
              {t}
            </p>
          ))}
        </div>
      )}
      {children}
    </DoorFrame>
  );
}

/** 안내 아래의 단추 줄. */
export function DoorActions({ children }: { children: ReactNode }) {
  return <div className="mt-8 flex flex-wrap items-center gap-2.5">{children}</div>;
}

/**
 * 막힌 화면의 하나뿐인 단추(다시 확인·다시 시도). 커서가 처음부터 여기에 있어 Enter로 바로 눌린다.
 * 눌러도 달라진 것이 없으면 화면이 그대로라 안 눌린 듯 보인다. 답이 오면 옆에 결과(still)를 적는다.
 */
export function RetryButton({ children, onClick, pending, still }: { children: string; onClick: () => Promise<unknown>; pending: boolean; still: string }) {
  const [answered, setAnswered] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <DoorActions>
      <Button
        autoFocus
        variant="primary"
        size="lg"
        keys={["Enter"]}
        onClick={() => {
          setAnswered(false);
          // 상태가 바뀌었으면 그 화면이 먼저 그려져 이 단추는 없어진다. 남아 있으면 그대로인 것이다.
          void onClick().then(() => setTimeout(() => alive.current && setAnswered(true)));
        }}
        pending={pending}
      >
        {children}
      </Button>
      <p role="status" className="ml-1.5 text-[15px] text-ink2">
        {answered && still}
      </p>
    </DoorActions>
  );
}

/** 지금 이 기기의 이름. */
export const deviceNameOf = (me: Me): string | null => me.device?.name ?? me.deviceName ?? null;

/** 접속한 계정과 이 기기. */
export function whoOf(me: Me): WhoRow[] {
  const name = displayNameOf(me);
  const device = deviceNameOf(me);
  return [
    { label: "접속한 계정", value: name, sub: name === me.user.login ? null : me.user.login },
    ...(device ? [{ label: DEVICE_LABEL, value: device }] : []),
  ];
}

/** 처음 열 때, 또는 사람이 바뀐 직후: 결과가 오면 맞는 화면으로 한 번에 바뀐다. 쓸 수 없는 메뉴를 잠깐이라도 보이지 않게 틀만 그린다. */
export function Checking({ me }: { me?: Me }) {
  return (
    <DoorFrame who={me && whoOf(me)}>
      <DoorWait>접속한 기기를 확인하고 있어요…</DoorWait>
    </DoorFrame>
  );
}

export function DoorWait({ children, className }: { children: string; className?: string }) {
  return (
    <div role="status" className={cn("flex items-center gap-3.5 text-[19px] text-mut", className)}>
      <span aria-hidden className="inline-block size-[22px] shrink-0 animate-spin rounded-full border-[2.5px] border-pine border-r-transparent" />
      <span>{children}</span>
    </div>
  );
}

/** failed: 다시 확인했지만 답을 받지 못했다(앞서 받은 상태를 그대로 보이는 중). */
export function AccessStateScreen({ me, onRetry, retrying, failed = false }: { me: Me; onRetry: () => Promise<unknown>; retrying: boolean; failed?: boolean }) {
  const who = whoOf(me);
  const retry = (
    // 다른 까닭으로 바뀌었으면 '그대로'가 아니다.
    <RetryButton key={me.state} onClick={onRetry} pending={retrying} still={failed ? "확인하지 못했어요. 연결을 보고 다시 눌러 주세요." : "방금 확인했어요. 아직 그대로예요."}>
      다시 확인
    </RetryButton>
  );

  switch (me.state) {
    case "pending_user":
      return (
        <StateLayout
          tag={<Tag tone="yellow">승인 대기</Tag>}
          title="책임자 승인을 기다리고 있어요"
          who={who}
          text={[
            "처음 접속한 계정이라 책임자가 승인해야 쓸 수 있어요. 책임자에게 알림이 갔어요.",
            "승인되면 이 화면이 저절로 바뀌어요. 이 창은 닫아도 돼요.",
          ]}
        >
          <p className="mt-[26px] flex items-center gap-2.5 text-[15px] text-mut">
            <span aria-hidden className="mx-[5px] size-[9px] shrink-0 rounded-full bg-leaf ring-5 ring-mint" />
            30초마다 다시 확인하고 있어요.
          </p>
        </StateLayout>
      );
    case "disabled":
      return (
        <StateLayout tag={<Tag tone="red">사용 중지</Tag>} title="사용이 중지된 계정이에요" who={who} text={["다시 쓰려면 책임자에게 사용 재개를 요청하세요."]}>
          {retry}
        </StateLayout>
      );
    case "device_limit":
      return (
        <StateLayout
          tag={<Tag tone="yellow">기기 수 초과</Tag>}
          title="이 기기는 아직 등록되지 않았어요"
          who={who}
          text={[
            me.activeDevices === undefined ? (
              "이 계정에 등록할 수 있는 기기가 다 찼어요."
            ) : (
              <>
                이 계정에 이미 <b className="num font-extrabold text-ink">{formatCount(me.activeDevices)}</b>대가 등록돼 있어요.
              </>
            ),
            // 책임자의 내 정보에는 탭이 없고 기기 목록이 바로 보인다.
            me.user.role === "manager"
              ? "등록된 다른 기기에서 내 정보의 ‘내 기기’로 가서 쓰지 않는 기기를 해제하거나,\n다른 책임자에게 해제를 요청하세요. 해제한 뒤 다시 확인을 누르세요."
              : "등록된 다른 기기에서 내 정보 → 계정·기기로 가서 쓰지 않는 기기를 해제하거나,\n책임자에게 해제를 요청하세요. 해제한 뒤 다시 확인을 누르세요.",
          ]}
        >
          {retry}
        </StateLayout>
      );
    case "device_conflict":
      return (
        <StateLayout
          tag={<Tag tone="red">다른 계정의 기기</Tag>}
          title="이 기기는 다른 계정에 등록돼 있어요"
          who={who}
          text={["같은 기기를 두 계정이 함께 쓸 수 없어요.\n책임자에게 이전 계정에서 이 기기를 해제해 달라고 요청하세요."]}
        >
          {retry}
        </StateLayout>
      );
    case "device_blocked":
      return (
        <StateLayout
          tag={<Tag tone="red">막힌 기기</Tag>}
          title="책임자가 해제한 기기예요"
          who={who}
          text={["잃어버린 기기 등을 막으려고 해제된 기기예요.\n다시 쓰려면 책임자에게 이 기기를 다시 허용해 달라고 요청하세요."]}
        >
          {retry}
        </StateLayout>
      );
    case "ok":
    case "pin_required":
      return null;
  }
}
