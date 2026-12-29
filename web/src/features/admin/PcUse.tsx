import { useUsers, type Pc } from "../../api/admin";
import type { PcKind } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { Checkbox } from "../../components/Check";
import { Icon } from "../../components/Icon";
import { Segmented } from "../../components/Segmented";
import { Hint } from "./ui";

/** 누가 쓰는 PC인지. 등록 링크를 만들 때는 아무것도 고르지 않은 채(null) 시작한다. */
export interface PcUse {
  kind: Exclude<PcKind, "main"> | null;
  managerIds: readonly number[];
}

const KINDS = [
  { value: "shared", label: "여러 직원" },
  { value: "managers", label: "책임자만" },
] as const;

export const sameUse = (a: PcUse, b: PcUse) =>
  a.kind === b.kind && (a.kind !== "managers" || (a.managerIds.length === b.managerIds.length && a.managerIds.every((id) => b.managerIds.includes(id))));

/** 고르고 처음 초점을 둘 책임자 네모. */
export const firstManagerBox = () => document.querySelector<HTMLInputElement>("#pc-managers input:enabled");

/**
 * 쓰는 사람 고르기(등록 링크 만들기와 PC 판). 여러 직원이면 더 고를 것이 없고, 책임자만이면 쓸 책임자를 한 명 이상 고른다.
 * now: 이미 있는 PC에서 지금 고른 책임자(못 들어오게 된 사람도 그대로 보인다). keepMe: 지금 쓰는 PC라 본인은 뺄 수 없다.
 */
export function PcUseFields({ value, onChange, now = [], keepMe = false, disabled = false, error }: { value: PcUse; onChange: (v: PcUse) => void; now?: Pc["managers"]; keepMe?: boolean; disabled?: boolean; error?: string }) {
  const me = useActiveMe().user;
  const users = useUsers();
  const active = users.data?.filter((u) => u.role === "manager" && u.status === "active").map((u) => ({ id: u.id, name: u.displayName, blocked: false })) ?? [{ id: me.id, name: me.displayName, blocked: false }];
  const people = [...active, ...now.filter((m) => !active.some((a) => a.id === m.id))];
  const set = (id: number, on: boolean) => onChange({ kind: "managers", managerIds: on ? [...value.managerIds, id] : value.managerIds.filter((x) => x !== id) });
  return (
    <div className="flex flex-col gap-3">
      <Segmented
        label="쓰는 사람"
        full
        disabled={disabled}
        value={value.kind}
        options={KINDS}
        onChange={(kind) => onChange({ kind, managerIds: kind === "managers" && keepMe && !value.managerIds.includes(me.id) ? [...value.managerIds, me.id] : value.managerIds })}
      />
      {value.kind === "managers" ? (
        <div className="flex flex-col gap-1.5">
          <div id="pc-managers" role="group" aria-label="쓸 책임자" aria-describedby={error ? "pc-managers-error" : "pc-managers-hint"} className="flex flex-wrap gap-x-5 gap-y-1 rounded-ctl bg-surface2 px-3.5 py-2">
            {people.map((m) => {
              const on = value.managerIds.includes(m.id);
              const mine = m.id === me.id;
              return (
                <Checkbox key={m.id} className="min-h-9 max-w-full text-[15px]" checked={on} disabled={disabled || (keepMe && mine && on)} onChange={(e) => set(m.id, e.target.checked)}>
                  <span className="min-w-0 break-words">
                    {m.name}
                    {(mine || m.blocked) && " "}
                    {(mine || m.blocked) && <span className="text-[13px] text-mut">{mine ? "(나)" : "못 들어옴"}</span>}
                  </span>
                </Checkbox>
              );
            })}
          </div>
          {error ? (
            <p id="pc-managers-error" role="alert" className="flex items-center gap-[5px] text-[12.5px] font-semibold text-red">
              <Icon name="alert" size={14} />
              {error}
            </p>
          ) : (
            <div id="pc-managers-hint">
              <Hint>고른 책임자만 이 PC에 들어올 수 있어요.</Hint>
            </div>
          )}
        </div>
      ) : (
        <Hint>{value.kind === "shared" ? "PIN이 있는 직원은 누구나 들어올 수 있어요." : "누가 쓰는 PC인지 골라 주세요."}</Hint>
      )}
    </div>
  );
}
