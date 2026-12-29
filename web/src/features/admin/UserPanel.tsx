import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useBlocker } from "react-router";
import { useUserDevices, type AdminUser } from "../../api/admin";
import { ROLE_LABEL, type Device, type Role } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { ErrorBox } from "../../components/ErrorBox";
import { Segmented } from "../../components/Segmented";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { osName } from "../../lib/osName";
import { ROLE_OPTIONS } from "./AddStaffPanel";
import { shortWhen, USER_STATUS_LABEL } from "./labels";
import { Block, Hint, Quiet, Skeleton } from "./ui";

export const nameOf = (u: AdminUser) => u.displayName?.trim() || u.login || "이름 없음";

/** 사무실 PC에서 고를 때 쓰는 PIN의 상태. 공용 계정은 직원으로 고르지 않으므로 PIN이 없다. */
export function PinState({ u }: { u: AdminUser }) {
  if (u.sharedAccount) return <span className="text-mut">-</span>;
  if (u.pin.locked) return <Tag tone="red">잠김</Tag>;
  if (u.pin.mustChange) return <Tag tone="yellow">임시 PIN</Tag>;
  return u.pin.set ? <span>있음</span> : <span className="text-mut">없음</span>;
}

export function StatusText({ u }: { u: AdminUser }) {
  if (u.status === "active") return <span>{USER_STATUS_LABEL.active}</span>;
  return <Tag tone={u.status === "pending" ? "yellow" : "red"}>{USER_STATUS_LABEL[u.status]}</Tag>;
}

function DeviceStatus({ d }: { d: Device }) {
  if (d.current) return <Tag tone="green">지금 쓰는 기기</Tag>;
  if (d.status === "active") return <Tag>등록됨</Tag>;
  if (d.status === "pending") return <Tag tone="yellow">등록 대기</Tag>;
  if (d.blocked) return <Tag tone="red">막아 둠</Tag>;
  return <Tag>해제됨</Tag>;
}

export interface UserActions {
  approve: (u: AdminUser, role: Role) => void;
  saveRole: (u: AdminUser, role: Role) => void;
  setStatus: (u: AdminUser, next: "active" | "disabled") => void;
  givePin: (u: AdminUser) => void;
  unlock: (u: AdminUser) => void;
  setShared: (u: AdminUser) => void;
  revoke: (u: AdminUser, d: Device) => void;
  unblock: (u: AdminUser, d: Device) => void;
}

const PRIMARY_ID = "user-panel-primary";
const CLOSE_ID = "user-panel-close";
/** 판에서 처음 초점을 둘 곳. 승인 대기 계정이면 판 자체다: 승인 단추에 두면 줄에서 이어 누른 Enter가 묻지 않고 승인한다. */
export function userPanelStart(): HTMLElement | null {
  return document.getElementById(PRIMARY_ID) ? document.querySelector<HTMLElement>("aside.side-panel") : document.getElementById(CLOSE_ID);
}

/** 승인 띠. 글이 한 줄이든 두 줄이든 같은 높이라, 승인한 뒤에도 아래 칸이 제자리에 있는다. */
const BAND = "flex min-h-[68px] items-start gap-2.5 rounded-note px-3.5 py-3 text-[14.5px]";

const day = (iso: string) => formatDay(todayKst(new Date(iso)));

/** 이름표 · 값 · 단추 한 줄. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 text-[15px]">
      <span className="w-24 shrink-0 text-[14px] text-mut">{label}</span>
      {children}
    </div>
  );
}

/** 계정 자세히 보기(AD-08): 역할·상태, PIN, 기기, 공용 계정을 한 판에서. */
export function UserPanel({ user: u, busy, onClose, actions, takeFocus }: { user: AdminUser; busy: boolean; onClose: () => void; actions: UserActions; takeFocus: RefObject<boolean> }) {
  const me = useActiveMe();
  const mine = u.id === me.user.id;
  const waiting = u.status === "pending";
  const saved: Role = waiting ? "staff" : u.role;
  const [draft, setDraft] = useState<Role | null>(null);
  const role = draft ?? saved;
  const devices = useUserDevices(u.mainPcOnly ? null : u.id);
  /** 이 판에서 승인을 마쳤으면 기다린다던 띠 자리에 그렇게 적는다. 띠가 툭 없어지면 아래 칸이 모두 올라온다. */
  const [cameWaiting] = useState(waiting);
  const approved = cameWaiting && u.status === "active";

  // 고른 역할을 저장하지 않고 다른 사람을 열거나 닫으면 먼저 묻는다(다른 판과 같게). 저장하는 동안은 옮기지 않는다.
  const dirty = !u.sharedAccount && role !== saved;
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => dirty && a.pathname !== b.pathname);
  const discarding = blocker.state === "blocked" && dirty && !busy;
  const before = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (blocker.state === "blocked" && (busy || !dirty)) blocker.reset();
  }, [blocker, busy, dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const keep = () => {
    blocker.reset?.();
    requestAnimationFrame(() => (before.current?.isConnected ? before.current : userPanelStart())?.focus());
  };
  const close = () => {
    if (discarding) return keep();
    before.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    onClose();
  };
  const to = blocker.location?.pathname ?? "";

  const sub = u.mainPcOnly ? (
    `사무실 PC 전용 직원 · 만든 때 ${day(u.createdAt)}${u.approvedByName ? ` · ${u.approvedByName}` : ""}`
  ) : (
    <>
      <span translate="no" className="break-all">
        {u.login}
      </span>
      {mine ? " · 나" : u.sharedAccount ? " · 공용 계정" : ` · 처음 접속 ${waiting ? shortWhen(u.createdAt) : day(u.createdAt)}`}
    </>
  );

  return (
    <SidePanel
      title={nameOf(u)}
      description={<span className="num">{sub}</span>}
      onClose={close}
      bar={
        discarding && (
          <PanelBar title="고른 역할을 버릴까요?" again={blocker.location}>
            <Button variant="danger-soft" onClick={() => blocker.proceed?.()}>
              {to === "/admin/users" ? "버리고 닫기" : /^\/admin\/users\/\d+$/.test(to) ? "버리고 그 계정 열기" : "버리고 이동"}
            </Button>
            <Button variant="primary" keys={["Esc"]} autoFocus onClick={keep}>
              계속 고치기
            </Button>
          </PanelBar>
        )
      }
      onSubmit={waiting ? () => !busy && actions.approve(u, role) : undefined}
      initialFocus={() => (takeFocus.current ? userPanelStart() : (document.activeElement as HTMLElement | null))}
      footer={
        <>
          {/* 승인할 것이 없으면 닫기는 읽는 끝인 오른쪽에. */}
          {!waiting && <span />}
          <Button id={CLOSE_ID} keys={["Esc"]} onClick={close}>
            닫기
          </Button>
          {waiting && (
            <Button id={PRIMARY_ID} type="submit" variant="primary" keys={["Ctrl", "Enter"]} disabled={busy}>
              <span>{josa(ROLE_LABEL[role], "(으)로")} 승인</span>
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-7">
        {waiting && (
          <div className={cn(BAND, "bg-warnbg2 text-warn2")}>
            <Tag tone="yellow">{USER_STATUS_LABEL.pending}</Tag>
            <span className="min-w-0">처음 접속해 승인을 기다려요. 역할을 고르고 승인하면 바로 쓸 수 있어요.</span>
          </div>
        )}
        {approved && (
          <div className={cn(BAND, "bg-surface2 text-ink2")}>
            <Tag tone="green">승인함</Tag>
            <span className="min-w-0">이제 이 계정으로 앱을 쓸 수 있어요.</span>
          </div>
        )}
        <Block label="역할 · 상태">
          <Line label="역할">
            {u.sharedAccount ? (
              <span>
                {ROLE_LABEL[u.role]} <span className="text-[13px] text-mut">공용 계정은 담당자로만 둬요</span>
              </span>
            ) : (
              <>
                <Segmented label="역할" hideLabel value={role} options={ROLE_OPTIONS} onChange={setDraft} disabled={busy} />
                {!waiting && role !== u.role && (
                  <Button size="sm" variant="primary" disabled={busy} onClick={() => actions.saveRole(u, role)}>
                    역할 저장
                  </Button>
                )}
              </>
            )}
          </Line>
          <Line label="상태">
            <StatusText u={u} />
            {u.status === "active" && (
              <Button size="sm" variant="danger-soft" disabled={busy} onClick={() => actions.setStatus(u, "disabled")}>
                사용 중지
              </Button>
            )}
            {u.status === "disabled" && (
              <Button size="sm" disabled={busy} onClick={() => actions.setStatus(u, "active")}>
                사용 재개
              </Button>
            )}
          </Line>
        </Block>
        <PinBlock u={u} busy={busy} actions={actions} />
        <Block label={u.mainPcOnly ? "기기" : u.sharedAccount ? `기기 ${formatCount(u.activeDevices)}대` : `기기 ${formatCount(u.activeDevices)} / ${formatCount(me.maxDevices)}대`}>
          {u.mainPcOnly ? (
            <Quiet>{"개인 Tailscale 계정이 없는 직원이라 등록된 기기가 없어요. \n사무실 PC에서 이름을 고르고 PIN을 넣어 들어와요."}</Quiet>
          ) : devices.data ? (
            devices.data.length === 0 ? (
              <Quiet>아직 접속한 기기가 없어요.</Quiet>
            ) : (
              <>
                <Devices devices={devices.data} busy={busy} onRevoke={(d) => actions.revoke(u, d)} onUnblock={(d) => actions.unblock(u, d)} />
                {!waiting && (
                  <Hint>
                    {u.sharedAccount
                      ? "공용 계정은 기기 수 제한이 없어요. 이 계정으로 로그인한 PC는 처음 접속할 때 저절로 등록돼요."
                      : `기기는 ${formatCount(me.maxDevices)}대까지 등록돼요. 지금 ${formatCount(u.activeDevices)}대가 등록돼 있어요.`}
                  </Hint>
                )}
              </>
            )
          ) : devices.isError ? (
            <ErrorBox title="기기 목록을 불러오지 못했어요" onRetry={() => void devices.refetch()} retrying={devices.isFetching} />
          ) : (
            <Skeleton rows={2} />
          )}
        </Block>
        <SharedBlock u={u} mine={mine} busy={busy} actions={actions} />
      </div>
    </SidePanel>
  );
}

function PinBlock({ u, busy, actions }: { u: AdminUser; busy: boolean; actions: UserActions }) {
  const active = u.status === "active" && !u.sharedAccount;
  const hint = u.sharedAccount
    ? "공용 계정에는 PIN을 주지 않아요. 사무실 PC에서 고를 직원에게 주세요."
    : u.status === "pending"
      ? "승인한 뒤에 임시 PIN을 줄 수 있어요."
      : u.pin.locked
        ? `${u.pinLockedAt ? `${shortWhen(u.pinLockedAt)} ` : ""}사무실 PC에서 5번 틀려 잠겼어요. \n본인이 맞으면 잠금을 풀고, 다른 사람이 알게 됐을 수 있으면 임시 PIN을 주세요.`
        : u.pin.mustChange
          ? u.mainPcOnly && !u.lastSeenAt
            ? "아직 처음 들어오지 않았어요. 처음 들어올 때 자기 PIN으로 바꿔요."
            : "직원이 사무실 PC에서 처음 들어올 때 자기 PIN으로 바꿔요."
          : !u.pin.set && active
            ? "임시 PIN을 주면 사무실 PC에서 이 직원을 고를 수 있게 돼요."
            : null;
  return (
    <Block label="PIN">
      <Line label="사무실 PC PIN">
        <PinState u={u} />
        {active && (
          <Button size="sm" disabled={busy} onClick={() => actions.givePin(u)}>
            임시 PIN 주기
          </Button>
        )}
        {active && u.pin.locked && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => actions.unlock(u)}>
            잠금 풀기
          </Button>
        )}
      </Line>
      {hint && <Hint>{hint}</Hint>}
    </Block>
  );
}

/** 공용 계정(사무실 PC들이 로그인한 사무실 계정) 정하기·해제. 서버도 같은 것을 막는다. */
function SharedBlock({ u, mine, busy, actions }: { u: AdminUser; mine: boolean; busy: boolean; actions: UserActions }) {
  if (u.mainPcOnly || u.status === "pending") return null;
  let text: string;
  let button: string | null = null;
  if (u.sharedAccount) {
    text = "사무실 PC에 로그인한 사무실 공용 계정이에요. \n이 계정의 기기에서는 직원을 고르고 PIN을 넣어야 쓸 수 있어요.";
    button = "공용 계정 해제";
  } else if (u.role === "manager") text = "책임자 계정은 공용 계정이 될 수 없어요. 먼저 담당자로 바꾸세요.";
  else if (u.status !== "active") text = "사용 중인 계정만 공용 계정으로 정할 수 있어요.";
  else {
    text = "사무실 PC에 로그인한 사무실 계정이면 공용 계정으로 정하세요. 그 뒤로 이 계정의 기기에서는 직원을 고르고 PIN을 넣어야 써요.";
    button = "공용 계정으로 정하기";
  }
  return (
    <Block label="공용 계정">
      <div className={cn("flex items-center gap-4 rounded-ctl px-4 py-3 text-[14px]", u.sharedAccount ? "bg-warnbg2 text-warn2" : "bg-surface2 text-ink2")}>
        <span className="keep-lines min-w-0 flex-1">{text}</span>
        {button && !mine && (
          <Button size="sm" disabled={busy} onClick={() => actions.setShared(u)}>
            {button}
          </Button>
        )}
      </div>
    </Block>
  );
}

/** 기기 목록. Tab으로 한 번 들어와 ↑↓로 옮기고, Delete로 해제한다. 단추는 고른 줄(마우스를 올린 줄)에만 보인다. */
function Devices({ devices, busy, onRevoke, onUnblock }: { devices: readonly Device[]; busy: boolean; onRevoke: (d: Device) => void; onUnblock: (d: Device) => void }) {
  const [active, setActive] = useState<number | null>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const stop = devices.find((d) => d.id === active)?.id ?? devices[0]?.id;
  const canRevoke = (d: Device) => !d.current && d.status !== "revoked";
  const onKey = (e: KeyboardEvent<HTMLTableRowElement>, i: number, d: Device) => {
    if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : null;
    if (to !== null) {
      e.preventDefault();
      body.current?.querySelectorAll<HTMLElement>("tr")[to]?.focus();
    } else if (e.key === "Delete" && canRevoke(d) && !busy && !e.repeat) {
      e.preventDefault();
      onRevoke(d);
    }
  };
  return (
    <div className="overflow-hidden rounded-note ring-1 ring-line">
      <table aria-label="기기 목록" className="w-full text-[14.5px]">
        <thead>
          <tr className="text-left text-[13px] text-mut [&>th]:h-[34px] [&>th]:bg-surface2 [&>th]:px-4 [&>th]:font-bold">
            <th scope="col">기기</th>
            <th scope="col">상태</th>
            <th scope="col">
              마지막 접속
            </th>
            <th scope="col">
              <span className="sr-only">해제·다시 허용</span>
            </th>
          </tr>
        </thead>
        <tbody ref={body}>
          {devices.map((d, i) => (
            <tr
              key={d.id}
              id={`device-${d.id}`}
              data-active={d.id === stop ? "" : undefined}
              tabIndex={d.id === stop ? 0 : -1}
              onFocus={() => setActive(d.id)}
              onKeyDown={(e) => onKey(e, i, d)}
              className={cn(
                "group/row hover:bg-off focus-visible:outline-[2.5px] focus-visible:-outline-offset-3 focus-visible:outline-pine",
                d.status === "revoked" && !d.blocked && "text-mut",
              )}
            >
              <td className="border-t border-line2 px-4 py-2">
                <b translate="no" className="block break-all">
                  {d.name}
                </b>
                <span className="block text-[12.5px] text-mut">{osName(d.os)}</span>
              </td>
              <td className="border-t border-line2 px-4 py-2">
                <DeviceStatus d={d} />
              </td>
              <td className="num border-t border-line2 px-4 py-2 whitespace-nowrap">{shortWhen(d.lastSeen)}</td>
              <td className="border-t border-line2 py-2 pr-3 pl-0 text-right">
                <span className="row-buttons inline-flex">
                  {canRevoke(d) && (
                    <Button size="sm" variant="danger-soft" keys={["Delete"]} tabIndex={-1} disabled={busy} aria-label={`${d.name} 해제`} onClick={() => onRevoke(d)}>
                      해제
                    </Button>
                  )}
                  {d.blocked && (
                    <Button size="sm" tabIndex={d.id === stop ? 0 : -1} disabled={busy} aria-label={`${d.name} 다시 허용`} onClick={() => onUnblock(d)}>
                      다시 허용
                    </Button>
                  )}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
