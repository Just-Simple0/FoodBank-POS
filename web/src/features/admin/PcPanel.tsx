import { useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode, type RefObject } from "react";
import { fetchPc, updatePc, type Invite, type Pc } from "../../api/admin";
import { Button } from "../../components/Button";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { TimeLeft } from "../../components/TimeLeft";
import { toastError, toastSuccess } from "../../components/toast";
import { shortWhen } from "./labels";
import { neverUsedText, pcSummary, registeredText, whyFixed } from "./pcText";
import { PcUseFields, sameUse, type PcUse } from "./PcUse";
import { RenameField } from "./RenameField";
import { WarnBox } from "./ui";
import { useUnsaved } from "./useUnsaved";

const CLOSE_ID = "pc-panel-close";
export const pcPanelStart = () => document.getElementById(CLOSE_ID);

export interface PcActions {
  suspend: (p: Pc) => void;
  resume: (p: Pc) => void;
  remove: (p: Pc) => void;
  reregister: (p: Pc) => void;
  cancel: (i: Invite) => void;
}

/** 표와 판의 상태: 중지, 쓸 사람이 없음, 사용 중. */
export function PcState({ p }: { p: Pc }) {
  if (p.status === "suspended") return <Tag tone="red">중지</Tag>;
  if (p.nobody) return <Tag tone="red">쓸 사람 없음</Tag>;
  return <span>사용 중</span>;
}

/** 기다리는 등록 링크의 남은 시간. */
export function WaitLeft({ invite: i, onEnd }: { invite: Invite; onEnd: () => void }) {
  return (
    <span className="whitespace-nowrap text-mut">
      <TimeLeft until={Date.parse(i.expiresAt)} onEnd={onEnd} /> 남음
    </span>
  );
}

/** 마지막 사용: 지금 쓰는 직원이나 마지막으로 쓴 때. */
export function PcUsage({ p }: { p: Pc }) {
  if (!p.currentUser) return <span className="num whitespace-nowrap">{p.lastUsedAt ? shortWhen(p.lastUsedAt) : neverUsedText(p)}</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-leaf" />
      <span className="truncate">{p.currentUser.name} 쓰는 중</span>
    </span>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-2 text-[15px]">
      <span className="w-24 shrink-0 text-[14px] text-mut">{label}</span>
      {children}
    </div>
  );
}

/** 고친 것. 책임자는 고른 명단이 아니라 더하고 뺀 것만 들고 있어, 그사이 다른 책임자가 바꾼 명단을 되돌리지 않는다. */
interface Draft {
  kind: PcUse["kind"];
  added: readonly number[];
  removed: readonly number[];
}
const useOf = (p: Pc): PcUse => ({ kind: p.kind === "main" ? null : p.kind, managerIds: p.managers.map((m) => m.id) });
const apply = (d: Draft, now: readonly number[]) => [...now.filter((id) => !d.removed.includes(id)), ...d.added.filter((id) => !now.includes(id))];

const NONE = "책임자를 한 명 이상 고르세요.";

/** PC 하나: 이름과 쓰는 사람 바꾸기, 다시 등록, 중지·재연결, 삭제. waiting은 이 PC를 다시 등록하는 기다리는 링크. */
export function PcPanel({ pc: p, waiting, busy, actions, refresh, onClose, takeFocus }: { pc: Pc; waiting?: Invite; busy: boolean; actions: PcActions; refresh: () => Promise<unknown>; onClose: () => void; takeFocus: RefObject<boolean> }) {
  const fixed = whyFixed(p);
  const main = p.kind === "main";
  const qc = useQueryClient();
  const saved = useOf(p);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const use: PcUse = draft ? { kind: draft.kind, managerIds: apply(draft, saved.managerIds) } : saved;
  const changed = !main && !sameUse(use, saved);
  const guard = useUnsaved({ dirty: changed || renaming, busy: saving, onClose, start: pcPanelStart });
  /** 저장하면 화면이 닫힐, 지금 쓰는 직원. */
  const out = changed && use.kind === "managers" && p.currentUser && !use.managerIds.includes(p.currentUser.id) ? p.currentUser.name : null;

  async function saveUse() {
    if (saving || !use.kind || !draft) return;
    if (use.kind === "managers" && use.managerIds.length === 0) return setError(NONE);
    setSaving(true);
    try {
      const now = (await fetchPc(qc, p.id)) ?? p;
      const managerIds = apply(draft, useOf(now).managerIds);
      // 내가 남긴 사람을 그사이 다른 책임자가 뺐으면 아무도 남지 않는다. 화면의 명단도 방금 받은 것으로 바뀌었으니 이어서 고르게 한다.
      if (now.kind === p.kind && use.kind === "managers" && managerIds.length === 0) setError(NONE);
      else {
        if (now.kind !== p.kind) toastError(null, "그사이 다른 책임자가 쓰는 사람을 바꿨어요. 확인하고 다시 골라 주세요.");
        else {
          await updatePc(p.id, use.kind === "managers" ? { kind: use.kind, managerIds } : { kind: use.kind });
          toastSuccess("쓰는 사람을 바꿨어요.");
        }
        await refresh();
        setDraft(null);
      }
    } catch (err) {
      toastError(err);
      await refresh();
    }
    setSaving(false);
    requestAnimationFrame(() => (!document.activeElement || document.activeElement === document.body) && pcPanelStart()?.focus());
  }

  return (
    <SidePanel
      title={p.name}
      description={pcSummary(p)}
      onClose={guard.close}
      bar={
        guard.discarding && (
          <PanelBar title="고친 내용을 버릴까요?" again={guard.to}>
            <Button variant="danger-soft" onClick={guard.discard}>
              버리기
            </Button>
            <Button variant="primary" keys={["Esc"]} autoFocus onClick={guard.keep}>
              계속 고치기
            </Button>
          </PanelBar>
        )
      }
      initialFocus={() => (takeFocus.current ? pcPanelStart() : (document.activeElement as HTMLElement | null))}
      footer={
        <>
          {fixed ? (
            <span />
          ) : (
            <Button variant="danger-soft" disabled={busy} onClick={() => actions.remove(p)}>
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
        <RenameField id="pc-name" name={p.name} disabled={busy} onSave={(name) => updatePc(p.id, { name }).finally(refresh)} onDirty={setRenaming} />
        {!main && (
          <div className="flex flex-col gap-3">
            <PcUseFields
              value={use}
              now={p.managers}
              keepMe={p.current}
              disabled={busy || saving}
              error={error}
              onChange={(v) => {
                const now = saved.managerIds;
                setDraft({ kind: v.kind, added: v.managerIds.filter((id) => !now.includes(id)), removed: now.filter((id) => !v.managerIds.includes(id)) });
                setError(undefined);
              }}
            />
            {out && (
              <WarnBox>
                저장하면 지금 쓰는 <b className="font-bold">{out}님</b>의 화면이 바로 닫혀요.
              </WarnBox>
            )}
            {changed && (
              <Button variant="primary" className="self-start" disabled={busy} pending={saving} onClick={() => void saveUse()}>
                쓰는 사람 저장
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-col">
          <Line label="상태">
            <PcState p={p} />
            {fixed ? (
              <span className="text-[14px] text-mut">{fixed}</span>
            ) : p.status === "suspended" ? (
              <Button size="sm" disabled={busy} onClick={() => actions.resume(p)}>
                재연결
              </Button>
            ) : (
              <Button size="sm" variant="danger-soft" disabled={busy} onClick={() => actions.suspend(p)}>
                중지
              </Button>
            )}
          </Line>
          <Line label="마지막 사용">
            <PcUsage p={p} />
          </Line>
          {!main && (
            <Line label="등록">
              {waiting ? (
                <>
                  <Tag tone="yellow">다시 등록 기다림</Tag>
                  <WaitLeft invite={waiting} onEnd={() => void refresh()} />
                  <Button size="sm" disabled={busy} onClick={() => actions.cancel(waiting)}>
                    취소
                  </Button>
                </>
              ) : (
                <span className="num">{registeredText(p)}</span>
              )}
              <Button size="sm" disabled={busy || p.nobody || changed || renaming} onClick={() => actions.reregister(p)}>
                {waiting ? "새 링크" : "다시 등록"}
              </Button>
              <span className="basis-full text-[12.5px] leading-normal text-mut">다시 등록은 브라우저 기록을 지웠거나 PC를 바꿨을 때 해요.</span>
            </Line>
          )}
        </div>
      </div>
    </SidePanel>
  );
}
