import { useState, type ReactNode, type RefObject } from "react";
import type { AdminUser } from "../../api/admin";
import type { Role } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { Segmented } from "../../components/Segmented";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { formatDay, todayKst } from "../../lib/format";
import { ROLE_OPTIONS } from "./AddStaffPanel";
import { shortWhen, USER_STATE_LABEL } from "./labels";
import { RenameField } from "./RenameField";
import { Block, Hint } from "./ui";
import { useUnsaved } from "./useUnsaved";

export const nameOf = (u: AdminUser) => u.displayName.trim() || "이름 없음";

/** 잠긴 PC를 짧게: "창구 2번 PC", 여럿이면 "창구 2번 PC 외 1대". */
const lockedPcs = ({ pinLocks: [first, ...rest] }: AdminUser) => (first ? `${first.device}${rest.length ? ` 외 ${rest.length}대` : ""}` : "");

/** 표와 판에 늘 적는 상태. 사용 중이 아니면 꼬리표로 눈에 띄게. */
export function UserStateTag({ u }: { u: AdminUser }) {
  const label = USER_STATE_LABEL[u.state];
  if (u.state === "active") return <span className="whitespace-nowrap">{label}</span>;
  const tag = <Tag tone={u.state === "locked" || u.state === "disabled" ? "red" : "yellow"}>{label}</Tag>;
  if (u.state !== "locked") return tag;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
      {tag}
      <span className="min-w-0 break-words text-[13px] text-mut">{lockedPcs(u)}</span>
    </span>
  );
}

export interface UserActions {
  /** 이름이 겹치면 던진다(칸 아래에 알린다). */
  rename: (u: AdminUser, name: string) => Promise<unknown>;
  saveRole: (u: AdminUser, role: Role) => void;
  setStatus: (u: AdminUser, next: "active" | "disabled") => void;
  givePin: (u: AdminUser) => void;
  unlock: (u: AdminUser) => void;
  remove: (u: AdminUser) => void;
}

const CLOSE_ID = "user-panel-close";
/** 판에서 처음 초점을 둘 곳. */
export const userPanelStart = () => document.getElementById(CLOSE_ID);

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

/** 직원 자세히 보기(AD-08): 이름, 역할, 상태, 마지막 접속, PIN, 삭제. */
export function UserPanel({ user: u, busy, onClose, actions, takeFocus }: { user: AdminUser; busy: boolean; onClose: () => void; actions: UserActions; takeFocus: RefObject<boolean> }) {
  const me = useActiveMe();
  const mine = u.id === me.user.id;
  const [draft, setDraft] = useState<Role | null>(null);
  const [renaming, setRenaming] = useState(false);
  const role = draft ?? u.role;

  const roleChanged = role !== u.role;
  const guard = useUnsaved({ dirty: roleChanged || renaming, busy, onClose, start: userPanelStart });
  const to = guard.to?.pathname ?? "";

  return (
    <SidePanel
      title={nameOf(u)}
      description={<span className="num">{mine ? "나" : `${day(u.createdAt)} 추가${u.approvedByName ? ` · ${u.approvedByName}` : ""}`}</span>}
      onClose={guard.close}
      bar={
        guard.discarding && (
          <PanelBar title={renaming ? "고친 내용을 버릴까요?" : "고른 역할을 버릴까요?"} again={guard.to}>
            <Button variant="danger-soft" onClick={guard.discard}>
              {to === "/admin/users" ? "버리고 닫기" : /^\/admin\/users\/\d+$/.test(to) ? "버리고 그 직원 열기" : "버리고 이동"}
            </Button>
            <Button variant="primary" keys={["Esc"]} autoFocus onClick={guard.keep}>
              계속 고치기
            </Button>
          </PanelBar>
        )
      }
      initialFocus={() => (takeFocus.current ? userPanelStart() : (document.activeElement as HTMLElement | null))}
      footer={
        <>
          {mine ? (
            <span />
          ) : (
            <Button variant="danger-soft" disabled={busy} onClick={() => actions.remove(u)}>
              삭제
            </Button>
          )}
          <Button id={CLOSE_ID} keys={["Esc"]} onClick={guard.close}>
            닫기
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-7">
        <RenameField id="user-name" name={u.displayName} disabled={busy} onSave={(name) => actions.rename(u, name)} onDirty={setRenaming} />
        <div className="flex flex-col">
          <Line label="역할">
            <Segmented label="역할" hideLabel value={role} options={ROLE_OPTIONS} onChange={setDraft} disabled={busy} />
            {roleChanged && (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => actions.saveRole(u, role)}>
                역할 저장
              </Button>
            )}
          </Line>
          <Line label="상태">
            <UserStateTag u={u} />
            {u.status === "active" ? (
              <Button size="sm" variant="danger-soft" disabled={busy} onClick={() => actions.setStatus(u, "disabled")}>
                사용 중지
              </Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => actions.setStatus(u, "active")}>
                사용 재개
              </Button>
            )}
          </Line>
          <Line label="마지막 접속">
            <span className="num min-w-0 break-words">{u.lastLoginAt ? [shortWhen(u.lastLoginAt), u.lastLoginDevice].filter(Boolean).join(" · ") : "아직 없어요"}</span>
          </Line>
          {u.managerDevices.length > 0 && (
            <Line label="책임자만 PC">
              <span className="min-w-0 break-words">{u.managerDevices.map((d) => d.name).join(", ")}</span>
            </Line>
          )}
        </div>
        {u.status === "active" && <PinBlock u={u} busy={busy} actions={actions} />}
      </div>
    </SidePanel>
  );
}

const PIN_HINT: Partial<Record<AdminUser["state"], string>> = {
  temp: "처음 들어올 때 자기 PIN으로 바꿔요.",
  no_pin: "임시 PIN을 주면 이 직원을 고르고 들어올 수 있어요.",
};

function PinBlock({ u, busy, actions }: { u: AdminUser; busy: boolean; actions: UserActions }) {
  const locked = u.state === "locked";
  const hint = locked
    ? `${u.pinLocks.map((l) => `${shortWhen(l.at)}에 ${l.device}에서`).join(", ")} 5번 틀려 잠겼어요. 다른 PC에서는 그대로 쓸 수 있어요. \n본인이 맞으면 잠금을 풀고, 다른 사람이 알게 됐을 수 있으면 임시 PIN을 주세요.`
    : (PIN_HINT[u.state] ?? "PIN을 잊었으면 임시 PIN을 주세요.");
  return (
    <Block label="PIN">
      <div className="flex flex-wrap items-center gap-2">
        {locked && (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => actions.unlock(u)}>
            잠금 풀기
          </Button>
        )}
        <Button size="sm" disabled={busy} onClick={() => actions.givePin(u)}>
          임시 PIN 주기
        </Button>
      </div>
      <Hint>{hint}</Hint>
    </Block>
  );
}
