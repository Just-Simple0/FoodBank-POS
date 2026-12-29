import { useEffect, useRef, useState } from "react";
import { createInvite, useUsers, type InviteBody, type NewInvite, type Pc } from "../../api/admin";
import { ApiError } from "../../api/client";
import { PC_KIND_LABEL } from "../../api/me";
import { Button } from "../../components/Button";
import { CopyButton } from "../../components/CopyButton";
import { DoneMark } from "../../components/DoneMark";
import { Field, inputClass } from "../../components/Field";
import { SidePanel } from "../../components/SidePanel";
import { TimeLeft } from "../../components/TimeLeft";
import { toastError } from "../../components/toast";
import { usersOf } from "./pcText";
import { firstManagerBox, PcUseFields, type PcUse } from "./PcUse";
import { NAME_MAX, tidyName } from "./RenameField";
import { Block, WarnBox } from "./ui";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 만든 링크. 주소와 번호는 이 화면에만 있고 판을 닫으면 다시 볼 수 없다. */
export interface Made extends NewInvite {
  /** 끝나는 때(이 PC의 시계로. 서버와 시계가 어긋나도 남은 시간이 맞게). */
  until: number;
  /** 무엇을 보내 만들었는지. 시간이 지나면 같은 것으로 다시 만든다. */
  body: InviteBody;
  /** 다시 등록하는 PC면, 만들 때의 등록한 때. 이것이 바뀌면 새로 등록된 것이다. */
  before: string | null;
}

export async function makeInvite(body: InviteBody, before: string | null = null): Promise<Made> {
  const made = await createInvite(body);
  return { ...made, body, before, until: Date.now() + Date.parse(made.invite.expiresAt) - Date.parse(made.invite.createdAt) };
}

/** 등록 링크 만들기: 누가 쓰는 PC인지와 이름. 종류를 잘못 골라 둔 채 만들지 않게, 고르기 전에는 만들 수 없다. */
export function InviteForm({ onMade, onClose }: { onMade: (m: Made) => Promise<void>; onClose: () => void }) {
  const users = useUsers();
  const [use, setUse] = useState<PcUse>({ kind: null, managerIds: [] });
  const [name, setName] = useState("");
  const [errors, setErrors] = useState<{ name?: string; managers?: string }>({});
  const [saving, setSaving] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const fail = (e: typeof errors) => {
    setErrors(e);
    (e.managers ? firstManagerBox() : ref.current)?.focus();
  };

  async function submit() {
    if (saving || !use.kind) return;
    const wanted = tidyName(name);
    const found: typeof errors = {};
    if (use.kind === "managers" && use.managerIds.length === 0) found.managers = "책임자를 한 명 이상 고르세요.";
    if (!wanted) found.name = "이름을 적으세요.";
    if (found.managers || found.name) return fail(found);
    setSaving(true);
    try {
      const made = await makeInvite(use.kind === "managers" ? { kind: use.kind, name: wanted, managerIds: [...use.managerIds] } : { kind: use.kind, name: wanted });
      // 만드는 사이 판을 닫았으면 띄우지 않는다. 기다리는 줄은 목록에 남아 거기서 취소할 수 있다.
      if (alive.current) await onMade(made);
    } catch (err) {
      if (err instanceof ApiError && err.code === "NAME_TAKEN") fail({ name: err.message });
      else if (err instanceof ApiError && err.code === "NOT_MANAGER") {
        fail({ managers: err.message });
        void users.refetch();
      } else toastError(err);
    }
    setSaving(false);
  }

  return (
    <SidePanel
      title="PC 등록 링크 만들기"
      onClose={onClose}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button keys={["Esc"]} onClick={onClose}>
            취소
          </Button>
          <Button type="submit" variant="primary" keys={["Ctrl", "Enter"]} disabled={!use.kind} pending={saving}>
            링크 만들기
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-6">
        <PcUseFields
          value={use}
          error={errors.managers}
          onChange={(v) => {
            setUse(v);
            setErrors((e) => ({ ...e, managers: undefined }));
          }}
        />
        <Field id="invite-name" label="이름" error={errors.name}>
          <input
            ref={ref}
            id="invite-name"
            name="invite-name"
            autoComplete="off"
            spellCheck={false}
            maxLength={NAME_MAX}
            placeholder={use.kind === "managers" ? "예: 한책임 노트북" : "예: 창구 2번 PC"}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setErrors((x) => ({ ...x, name: undefined }));
            }}
            aria-invalid={!!errors.name || undefined}
            aria-describedby={errors.name ? "invite-name-error" : undefined}
            className={inputClass(!!errors.name)}
          />
        </Field>
      </div>
    </SidePanel>
  );
}

/**
 * 만든 링크와 번호. 그 PC가 등록되면 저절로 「등록됐어요」로 바뀐다.
 * waiting: 아직 기다리는 링크인지. numberBlocked: 틀린 번호가 여러 번 왔거나 앱이 다시 시작돼 번호는 못 쓰는지(링크는 된다). pc: 이 링크로 등록된 PC. onMore는 다시 등록하는 링크에는 없다. stopped: 지금 중지한 PC.
 */
export function MadePanel({ made, waiting, numberBlocked = false, pc, stopped = false, onAgain, onMore, onCancel, onClose, busy }: {
  made: Made;
  waiting: boolean;
  numberBlocked?: boolean;
  pc: Pc | undefined;
  stopped?: boolean;
  onAgain: () => Promise<void>;
  onMore?: () => void;
  onCancel: () => void;
  onClose: () => void;
  busy: boolean;
}) {
  const { invite: i, url, code } = made;
  const [late, setLate] = useState(() => Date.now() >= made.until);
  const [again, setAgain] = useState(false);
  // 등록된 뒤 다른 곳에서 이름을 바꾸거나 삭제해도 이 판은 그대로 「등록됐어요」다.
  const [done, setDone] = useState(false);
  if (pc && !done) setDone(true);
  const state = pc || done ? "ok" : late ? "late" : waiting ? "wait" : "gone";
  const first = useRef<HTMLButtonElement>(null);
  // 저절로 바뀌면 초점이 있던 단추가 사라진다. 다른 곳을 쓰는 중이면 빼앗지 않는다.
  useChangeEffect(() => {
    if (!document.activeElement || document.activeElement === document.body) first.current?.focus();
  }, [state]);
  const head = { title: `${i.name} ${i.reregister ? "다시 등록" : "등록"}`, description: i.kind === "managers" ? usersOf(i) : PC_KIND_LABEL[i.kind], onClose, initialFocus: () => first.current };

  if (state === "ok")
    return (
      <SidePanel
        {...head}
        footer={
          <>
            {onMore ? <Button onClick={onMore}>하나 더 만들기</Button> : <span />}
            <Button ref={first} variant="primary" keys={["Esc"]} onClick={onClose}>
              닫기
            </Button>
          </>
        }
      >
        <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
          <DoneMark className="mb-2" />
          <p role="status" className="text-[22px] font-extrabold tracking-[-0.02em] text-forest">
            등록됐어요
          </p>
          <p className="text-[15px] text-mut">{i.kind === "managers" ? "고른 책임자가 PIN을 넣고 바로 쓸 수 있어요." : "직원을 고르고 바로 쓸 수 있어요."}</p>
        </div>
      </SidePanel>
    );
  if (state !== "wait")
    return (
      <SidePanel
        {...head}
        footer={
          <>
            <Button keys={["Esc"]} onClick={onClose}>
              닫기
            </Button>
            <Button
              ref={first}
              variant="primary"
              keys={["Enter"]}
              pending={again}
              onClick={async () => {
                setAgain(true);
                await onAgain();
                setAgain(false);
              }}
            >
              다시 만들기
            </Button>
          </>
        }
      >
        <div className="flex flex-1 flex-col items-center justify-center gap-2 pb-16 text-center">
          <p role="status" className="text-[17px] font-bold text-forest">
            {state === "late" ? "시간이 지나 쓸 수 없는 링크예요" : "이제 쓸 수 없는 링크예요"}
          </p>
          <p className="text-[14px] text-mut">{i.reregister ? "지금 등록은 그대로예요." : "같은 이름으로 다시 만들 수 있어요."}</p>
        </div>
      </SidePanel>
    );
  return (
    <SidePanel
      {...head}
      footer={
        <>
          <Button variant="danger-soft" disabled={busy} onClick={onCancel}>
            등록 취소
          </Button>
          <Button keys={["Esc"]} onClick={onClose}>
            닫기
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-7">
        <p className="keep-lines text-[16px] leading-normal text-ink2">
          그 PC에서 링크를 한 번 열면 끝나요.
          {i.reregister && (stopped ? " \n중지도 함께 풀려요." : " \n그때까지 지금 등록은 그대로예요.")}
        </p>
        <Block label="링크">
          <div className="flex items-center gap-2">
            <input
              readOnly
              aria-label="등록 링크"
              translate="no"
              value={url}
              onFocus={(e) => e.currentTarget.select()}
              className={inputClass(false, "min-w-0 flex-1 truncate text-ink2")}
            />
            <CopyButton ref={first} text={url} label="링크 복사" className="h-11.5! min-w-[112px]" />
          </div>
        </Block>
        <Block label="링크를 보내기 어려우면">
          {numberBlocked ? (
            <div role="status">
              <WarnBox>이 번호는 이제 쓸 수 없어요. 틀린 번호가 여러 번 들어왔거나 앱이 다시 시작됐어요. 위의 링크를 쓰거나, 등록을 취소하고 다시 만드세요.</WarnBox>
            </div>
          ) : (
            <>
              <p className="text-[15px] text-ink2">
                그 PC에서{" "}
                <b translate="no" className="font-bold break-all">
                  {new URL(url).host}
                </b>
                을 열고 번호를 넣으세요.
              </p>
              <p className="rounded-ctl bg-mint2 py-6 text-center">
                <span className="sr-only">등록 번호 {[...code].join(" ")}</span>
                <span aria-hidden className="num text-[52px] leading-none font-extrabold tracking-[0.08em] text-forest">
                  {code.slice(0, 4)} {code.slice(4)}
                </span>
              </p>
            </>
          )}
        </Block>
        <div className="flex items-start gap-2.5 text-[14.5px]">
          <span aria-hidden className="mx-[5px] mt-[7px] size-[9px] shrink-0 rounded-full bg-leaf ring-5 ring-mint" />
          <p>
            <b className="font-bold">
              <TimeLeft until={made.until} onEnd={() => setLate(true)} />
            </b>{" "}
            남았어요. <span className="text-mut">판을 닫으면 링크와 번호를 다시 볼 수 없어요.</span>
          </p>
        </div>
      </div>
    </SidePanel>
  );
}
