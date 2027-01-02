import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ApiError } from "../../api/client";
import { addLifelove, alreadyRequested, cancelLifelove, editProvision, goneMessage, handlerOf, handlersKey, provisionKey, refreshAfterProvisionChange, useHandlers, type Candidate, type ProvisionRow, type SwapTarget } from "../../api/stats";
import { Button } from "../../components/Button";
import { selectClass } from "../../components/Field";
import { Note } from "../../components/Note";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDateTime, formatDay, formatPhone } from "../../lib/format";
import { josa } from "../../lib/josa";
import { itemsBrief, shortWhen } from "../admin/labels";
import { CandidateSearch, swapWhen } from "./CandidateSearch";
import { points, REQUESTED, withFallback } from "./messages";
import { quarterOf, quarterText } from "./periods";
import { ReceivedItems } from "./ReceivedItems";
import { useLeaveBlocker } from "../../lib/useLeaveBlocker";
import { useUnloadAsk } from "../../lib/useUnloadAsk";

/** 지우기(담당자는 삭제 요청)를 묻는 데 필요한 것. 묻는 창은 판이 닫힌 뒤에도 옅어지며 사라지게 목록이 띄운다. */
export interface DeleteAsk {
  /** 물을 때 보여 준 제공. 묻는 사이 다른 자리에서 고쳐도 물었던 판으로 보내, 못 본 내용까지 지우지 않고 서버가 막게 한다. */
  provision: ProvisionRow;
  /** 고치다 만 것이 있는지. 요청하면 함께 보내지 않고 버린다. */
  dirty: boolean;
  /** 끝났으니 고친 것을 묻지 않고 닫게 한다. */
  release: () => void;
  /** 그사이 바뀌었거나 지워졌을 때 판을 새 내용으로. */
  startOver: (err: unknown) => Promise<void>;
  /** 그만뒀을 때 초점을 누른 단추로. */
  back: () => void;
}

interface Props {
  provision: ProvisionRow;
  /** 지금 고객의 성별·전화번호(받는 중이거나 지워진 고객이면 null). */
  customer: { id: number; gender: string | null; phone: string | null } | null;
  manager: boolean;
  /** 이 제공에 이미 기다리는 승인 요청이 있다는 안내(담당자). 있으면 고치거나 지우는 요청을 또 보내지 못한다. */
  waiting: string | null;
  /** 닫기(×, Esc, 취소). 고친 것이 있으면 이 판이 먼저 묻는다. */
  onClose: () => void;
  /** 고치기·요청이 끝났을 때. 고쳤으면 표에서 바뀐 열의 id들, 요청만 보냈으면(담당자) null. swapped는 고객을 맞바꾼 상대 제공. */
  onSaved: (columns: string[] | null, swapped?: number) => void;
  onAskDelete: (ask: DeleteAsk) => void;
  /** 이미 지워진 제공이었을 때. */
  onGone: () => void;
}

/**
 * 제공 내역 열기·고치기(REC-03). 고칠 수 있는 것은 고객과 처리자뿐이고, 담당자가 저장하면 승인 요청이 된다.
 * 고객 찾기 칸은 「고객 변경하기」를 눌러야 나온다(#107).
 * 생명사랑은 저장과 따로 「추가하기」(#110)·「빼기」로 바로 고친다. 제공한 날의 분기로 들어가고 다른 것은 그대로다.
 * 고객을 바꾸면 서버가 새 고객의 한도를 본다: 그달에 이미 받아 갔으면 막고(찾기 목록에서도 고를 수 없다),
 * 생명사랑 제공인데 새 고객이 그 분기에 생명사랑을 받았으면 판 아래에서 한 번 더 묻는다.
 * 그달에 이미 받은 고객을 고르면 그 제공과 고객을 서로 맞바꾼다(#21).
 */
export function ProvisionPanel({ provision: latest, customer, manager, waiting: alreadyWaiting, onClose, onSaved, onAskDelete, onGone }: Props) {
  const qc = useQueryClient();
  const id = useId();
  // 고치는 동안에는 뒤에서 새로 받은 내용으로 바꾸지 않는다(저장하면 서버가 판 번호로 겹침을 알려 준다).
  const [base, setBase] = useState(latest);
  const [picked, setPicked] = useState<Candidate | null>(null);
  /** 고객을 맞바꿀 상대 제공. null이면 이 제공만 옮긴다. picked를 비우면 함께 비운다. */
  const [swap, setSwap] = useState<SwapTarget | null>(null);
  /** 고른 직원의 계정. 건드리지 않았으면 null(원래 처리자를 보인다). */
  const [handler, setHandler] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 요청을 보내고 닫히는 중. 방금 내가 보낸 요청을 이미 기다리는 것이라고 알리지 않는다. */
  const [released, setReleased] = useState(false);
  /** 서버가 확인을 요청한 생명사랑 겹침(그 분기와 겹치는 고객). 고객을 다시 고르면 거둔다. */
  const [repeat, setRepeat] = useState<{ quarter: string; name: string } | null>(null);
  /** 고객 찾기 칸을 열었는지. */
  const [searching, setSearching] = useState(false);
  /** 생명사랑을 추가할지, 이미 생명사랑이면 뺄지 묻는 중. 물을 때 보여 준 제공의 판으로 보낸다. repeat는 그 분기에 이미 받았다고 서버가 알려 다시 묻는 것. */
  const [life, setLife] = useState<{ provision: ProvisionRow; repeat: boolean } | null>(null);
  const lifeRef = useRef<HTMLButtonElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);

  const handlers = useHandlers();
  const staff = handlers.data ?? [];
  const now = base.handledBy ?? "";
  // 명단의 직원과 이름이 같으면 어느 것이 그대로 두는 것인지 알 수 있게 적는다.
  const was = handlerOf(base);
  const unlistedLabel = was === null ? "처리자 없음" : staff.some((h) => h.name === was) ? `${was} (지금 기록 그대로)` : was;
  const nextHandler = handler !== null && handler !== now ? handler : undefined;
  const nameOf = (login: string) => staff.find((h) => h.login === login)?.name ?? login;
  const changed = picked !== null || nextHandler !== undefined;
  if (latest !== base && !changed && !saving) setBase(latest);
  // 고치는 사이 다른 자리에서 고객을 바꿨으면, 새로 온 연락처는 다른 사람 것이다.
  const contact = customer && customer.id === base.customerId ? customer : null;
  // 저장한 직후 새로 받은 판은 내가 고친 것이라, 판이 닫히기 전 잠깐이라도 알리지 않는다.
  const waiting = saving || released ? null : alreadyWaiting;
  const outdated = changed && !saving && latest.version !== base.version;

  // 고친 채로 다른 곳(닫기, 다른 줄, 다른 탭·화면, 뒤로)으로 가려 하면 먼저 묻는다. 저장하는 동안은 옮기지 않는다.
  const leaving = useRef(false);
  const blocker = useLeaveBlocker(({ currentLocation: a, nextLocation: b }) => !leaving.current && (changed || saving) && (a.pathname !== b.pathname || a.search !== b.search));
  const discarding = blocker.state === "blocked" && !saving && changed;
  const before = useRef<HTMLElement | null>(null);
  // 고친 것을 손으로 되돌렸으면 버릴 것이 없으니 묻던 것도 거둔다.
  useEffect(() => {
    if (blocker.state === "blocked" && (saving || !changed)) blocker.reset();
  }, [blocker, saving, changed]);
  useUnloadAsk(changed);

  /** 고객 칸에서 지금 보이는 것: 되돌리기, 찾기 칸, 「고객 변경하기」 가운데 하나. */
  const customerSpot = () => undoRef.current ?? searchRef.current ?? changeRef.current;
  const keepEditing = () => {
    blocker.reset?.();
    requestAnimationFrame(() => (before.current?.isConnected ? before.current : customerSpot())?.focus());
  };
  const stopSearch = () => {
    flushSync(() => setSearching(false));
    changeRef.current?.focus();
  };
  /** 찾기 칸을 연다. 고른 고객이 있었으면 되돌린다. */
  const pickAgain = () => {
    flushSync(() => {
      setSearching(true);
      setRepeat(null);
      setPicked(null);
      setSwap(null);
    });
    searchRef.current?.focus();
  };

  const stopLife = () => {
    flushSync(() => setLife(null));
    (lifeRef.current?.disabled ? customerSpot() : lifeRef.current)?.focus();
  };

  async function changeLife() {
    if (saving || life === null) return;
    const { provision: p, repeat: confirmed } = life;
    setSaving(true);
    try {
      const r = p.lifelove ? await cancelLifelove(p.id, p.version) : await addLifelove(p.id, { version: p.version, ...(confirmed ? { confirm: { lifeloveRepeat: true } } : {}) });
      toastSuccess(r.kind === "requested" ? REQUESTED : `${quarterText(quarterOf(p.providedAt))} ${p.lifelove ? "생명사랑에서 뺐어요." : "생명사랑으로 추가했어요."}`);
      await refreshAfterProvisionChange(qc);
      leaving.current = true;
      onSaved(r.kind === "done" ? ["name"] : null);
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFIRM_REQUIRED") {
        setLife({ provision: p, repeat: true });
        return;
      }
      if (alreadyRequested(err)) {
        setLife(null);
        await showWaiting(err);
        return;
      }
      const gone = goneMessage(err);
      if (!gone) {
        toastError(withFallback(err, `${p.lifelove ? "빼지" : "추가하지"} 못했어요. 잠시 뒤 다시 눌러 주세요.`));
        return;
      }
      toastError(undefined, gone);
      await startOver(err);
    } finally {
      if (!leaving.current) setSaving(false);
    }
  }

  /** 판을 연 뒤에 다른 자리에서 요청했다. 새로 받아 판에 알린다. */
  async function showWaiting(err: unknown) {
    await qc.invalidateQueries({ queryKey: provisionKey(base.id) });
    // 새로 받지 못했거나 그사이 처리됐으면 판에 보일 것이 없으니 알림으로.
    if (!qc.getQueryData<{ waiting: string | null }>(provisionKey(base.id))?.waiting) toastError(err);
    // 누른 단추가 막히니 초점을 옮겨 둔다.
    flushSync(() => setSaving(false));
    customerSpot()?.focus();
  }

  async function submit(confirmed = false) {
    if (saving || !changed || discarding || waiting !== null) return;
    if (!confirmed && repeat !== null) return;
    setSaving(true);
    try {
      const r = await editProvision(base.id, {
        version: base.version,
        ...(swap ? { swapWith: { id: swap.id, version: swap.version } } : { customerId: picked?.id }),
        handledBy: nextHandler,
        ...(confirmed ? { confirm: { lifeloveRepeat: true } } : {}),
      });
      toastSuccess(r.kind === "requested" ? REQUESTED : swap ? "두 제공의 고객을 맞바꿨어요." : "제공 내역을 고쳤어요.");
      await refreshAfterProvisionChange(qc);
      leaving.current = true;
      onSaved(r.kind === "done" ? [...(picked ? ["name", "birth"] : []), ...(nextHandler === undefined ? [] : ["handler"])] : null, swap?.id);
    } catch (err) {
      const ask = err instanceof ApiError && err.code === "CONFIRM_REQUIRED" ? (err.details?.lifeloveRepeat as { quarter?: string; customerName?: string } | null | undefined) : undefined;
      if (ask?.quarter && picked) {
        setRepeat({ quarter: ask.quarter, name: ask.customerName ?? picked.name });
        return;
      }
      setRepeat(null);
      if (alreadyRequested(err)) {
        await showWaiting(err);
        return;
      }
      // 고르는 사이 그 직원이 명단에서 빠졌다. 명단을 새로 받아 다시 고르게 한다.
      if (err instanceof ApiError && err.code === "HANDLER_NOT_FOUND") {
        setHandler(null);
        void qc.invalidateQueries({ queryKey: handlersKey });
      }
      // 고른 뒤에 상대 제공이 바뀌었거나 지워졌다. 찾기 목록을 새로 받아 다시 고르게 한다.
      if (err instanceof ApiError && err.code === "SWAP_CHANGED") {
        toastError(err);
        void qc.invalidateQueries({ queryKey: provisionKey(base.id) });
        flushSync(() => setSaving(false));
        pickAgain();
        return;
      }
      const gone = goneMessage(err);
      if (!gone) {
        toastError(withFallback(err, "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요."));
        return;
      }
      toastError(undefined, gone);
      await startOver(err);
    } finally {
      // 끝나서 닫히는 판은 사라질 때까지 저장 중으로 둔다(단추가 다시 켜지거나 안내가 번쩍이지 않게).
      if (!leaving.current) setSaving(false);
    }
  }

  /** 그사이 바뀌었거나 지워졌을 때: 목록을 새로 받고, 남아 있으면 판을 새 내용으로 되돌린다. */
  async function startOver(err: unknown) {
    const removed = err instanceof ApiError && err.code === "PROVISION_NOT_FOUND";
    if (removed) leaving.current = true;
    await refreshAfterProvisionChange(qc, removed ? base.id : undefined);
    if (removed) {
      onGone();
      return;
    }
    flushSync(() => {
      setSearching(false);
      setPicked(null);
      setSwap(null);
      setHandler(null);
      setRepeat(null);
      setLife(null);
      // 저장하는 동안 막힌 단추는 초점을 받지 못한다.
      setSaving(false);
    });
    customerSpot()?.focus();
  }

  const who = base.customerName;
  const when = formatDateTime(base.providedAt);
  const submitLabel = manager ? "저장" : "승인 요청";
  const lifeLabel = (marked: boolean) => (marked ? (manager ? "빼기" : "빼기 요청") : manager ? "추가하기" : "추가 요청");

  let bar: ReactNode;
  if (discarding) {
    const items = [picked && (swap ? `${josa(picked.name, "와/과")} 고객을 맞바꾸려고 했어요.` : `고객을 ${josa(picked.name, "(으)로")} 바꿨어요.`), nextHandler !== undefined && `처리자를 ${josa(nameOf(nextHandler), "(으)로")} 바꿨어요.`].filter((x): x is string => !!x);
    items[items.length - 1] += " 저장하지 않으면 사라져요.";
    bar = (
      <PanelBar key="discard" again={blocker.location} title="고친 내용을 버릴까요?" items={items}>
        <Button variant="danger-soft" onClick={() => blocker.proceed?.()}>
          {blocker.location?.pathname === "/records" ? "버리고 닫기" : "버리고 이동"}
        </Button>
        <Button variant="primary" keys={["Esc"]} autoFocus onClick={keepEditing}>
          계속 고치기
        </Button>
      </PanelBar>
    );
  } else if (life !== null) {
    const { lifelove, customerName, providedAt } = life.provision;
    const whose = `${customerName} 고객`;
    const quarter = quarterText(quarterOf(providedAt));
    const title = lifelove
      ? `${whose}의 이 제공에서 생명사랑${manager ? "을 뺄까요?" : " 빼기를 요청할까요?"}`
      : `${whose}의 이 제공에 생명사랑${manager ? "을 추가할까요?" : " 추가를 요청할까요?"}`;
    bar = (
      <PanelBar
        key={life.repeat ? "life-repeat" : "life"}
        title={life.repeat ? "그래도 생명사랑을 추가할까요?" : title}
        items={[
          ...(life.repeat
            ? [`${josa(whose, "은/는")} ${quarter}에 이미 생명사랑을 받았어요.`]
            : lifelove
              ? [`${quarter} 생명사랑에서 빠져요.`, "제공 내역은 그대로 남아요."]
              : [`${quarter} 생명사랑으로 들어가요.`, "제공일시와 받은 것은 그대로예요."]),
          ...(changed ? ["고치던 처리자는 함께 저장하지 않고 버려요."] : []),
        ]}
      >
        {/* 두 번 누른 것의 둘째 누르기가, 같은 자리에 막 바뀐 「그래도」를 읽기도 전에 누르지 않게. */}
        <Button variant={lifelove ? "danger-soft" : undefined} pending={saving} onClick={(e) => e.detail < 2 && void changeLife()}>
          {`${life.repeat ? "그래도 " : ""}${lifeLabel(lifelove)}`}
        </Button>
        <Button variant="primary" keys={["Esc"]} autoFocus disabled={saving} onClick={stopLife}>
          취소
        </Button>
      </PanelBar>
    );
  } else if (repeat !== null && picked) {
    bar = (
      <PanelBar
        key="repeat"
        title={swap ? "그래도 두 제공의 고객을 맞바꿀까요?" : `그래도 ${picked.name} 고객으로 옮길까요?`}
        items={[`${josa(`${repeat.name} 고객`, "은/는")} 이 제공의 분기(${quarterText(repeat.quarter)})에 이미 생명사랑을 받았어요.`]}
      >
        <Button pending={saving} onClick={() => void submit(true)}>
          {manager ? "그래도 저장" : "그래도 승인 요청"}
        </Button>
        <Button variant="primary" keys={["Esc"]} autoFocus disabled={saving} onClick={pickAgain}>
          다시 고르기
        </Button>
      </PanelBar>
    );
  }

  const close = () => {
    if (saving) return;
    if (discarding) keepEditing();
    else if (life !== null) stopLife();
    else if (repeat !== null) pickAgain();
    else {
      before.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      onClose();
    }
  };

  /** 고른 뒤 되돌리기 단추에 초점이 있을 때 이름을 바로 치면, 찾기 칸을 다시 열어 그 글자부터 들어가게 한다. */
  const typeAgain = (e: KeyboardEvent) => {
    if (saving || e.ctrlKey || e.metaKey || e.altKey || e.key === " ") return;
    if (e.key.length === 1 || e.key === "Process") pickAgain();
  };

  return (
    <SidePanel
      title={`${who} 고객 제공 내역 고치기`}
      description={manager ? undefined : "저장하면 책임자에게 승인 요청이 가요."}
      onClose={close}
      // 찾기 칸이 열려 있으면 Esc는 그 칸만 닫는다.
      onEscape={searching && !bar && !saving ? stopSearch : close}
      onSubmit={() => void submit()}
      // 처리자(고르개)에 두면 다음 줄을 보려고 누른 ↓가 처리자를 바꾼다.
      initialFocus={() => changeRef.current}
      bar={bar}
      footer={
        <>
          <Button
            ref={deleteRef}
            size="sm"
            variant="danger-soft"
            disabled={saving || waiting !== null}
            onClick={() =>
              onAskDelete({
                provision: base,
                dirty: changed,
                release: () => {
                  leaving.current = true;
                  setReleased(true);
                },
                startOver,
                // 묻는 사이 다른 요청이 기다리게 돼 단추가 막혔으면 고객 칸으로.
                back: () => (deleteRef.current?.disabled ? customerSpot() : deleteRef.current)?.focus(),
              })
            }
          >
            {manager ? "제공 내역 지우기" : "삭제 요청"}
          </Button>
          <span className="flex items-center gap-2">
            {/* 찾는 동안 Esc는 찾기 칸만 닫으니, 판을 닫는 이 단추에는 Esc를 적지 않는다. */}
            <Button keys={searching ? undefined : ["Esc"]} disabled={saving} onClick={close}>
              취소
            </Button>
            <Button type="submit" variant="primary" keys={["Ctrl", "Enter"]} pending={saving} disabled={!changed || waiting !== null}>
              {submitLabel}
            </Button>
          </span>
        </>
      }
    >
      {waiting !== null && (
        <Note tone="yellow" role="status">
          {`${waiting} \n책임자가 처리하면 다시 요청할 수 있어요. 내가 보낸 요청은 내 정보의 ‘내 요청’에서 취소할 수 있어요.`}
        </Note>
      )}
      {outdated && (
        <Note tone="yellow" role="status">
          {"그사이 다른 자리에서 이 제공을 고쳤어요. \n고치던 것을 되돌리거나 판을 닫았다 열면 새 내용이 보여요."}
        </Note>
      )}
      <div className="flex gap-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="flex items-baseline gap-1.5 text-[13.5px] font-bold">
            제공일시 <span className="text-[12.5px] font-medium text-mut">고칠 수 없어요</span>
          </p>
          <p className="num flex h-11.5 items-center rounded-ctl bg-surface2 px-3.5 text-[15px] text-mut">{when}</p>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="flex items-baseline gap-1.5 text-[13.5px] font-bold">
            <label htmlFor={`${id}-handler`}>처리자</label>
            {handler !== null && handler !== now && <span className="min-w-0 truncate text-[12.5px] font-medium text-mut">바꾸기 전 {was ?? "처리자 없음"}</span>}
          </p>
          <select
            id={`${id}-handler`}
            name="handledBy"
            // 저장이 실패하면 초점이 여기로 돌아오므로 막힌 칸으로 두지 않고, 저장하는 동안 고른 것만 받지 않는다.
            aria-disabled={saving || undefined}
            value={handler ?? now}
            onChange={(e) => !saving && setHandler(e.target.value)}
            className={selectClass("w-full")}
          >
            {/* 명단에 없는 처리자(예전 기록, 그만둔 직원)는 원래 이름 그대로 맨 위에 두어, 고르지 않으면 바뀌지 않는다. */}
            {!staff.some((h) => h.login === now) && <option value={now}>{unlistedLabel}</option>}
            {staff.map((h) => (
              <option key={h.login} value={h.login}>
                {/* 이름이 같은 직원이 있으면 계정까지 보여 가린다. */}
                {staff.some((o) => o !== h && o.name === h.name) && !h.login.startsWith("main-pc:") ? `${h.name} (${h.login})` : h.name}
              </option>
            ))}
          </select>
          {handlers.isError && (
            <p role="alert" className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-red">
              직원 명단을 불러오지 못했어요.
              <Button size="sm" variant="quiet" pending={handlers.isFetching} onClick={() => void handlers.refetch()}>
                다시 불러오기
              </Button>
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <p id={`${id}-cust`} className="text-[13px] font-bold text-mut">
          고객
        </p>
        <div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14.5px]", picked && "opacity-60")}>
          {picked && <span className="sr-only">지금 고객</span>}
          <b className={cn("text-[16px] text-forest", picked && "line-through")}>{who}</b>
          <span className="num text-mut">
            {[contact?.gender, formatDay(base.customerBirth), contact?.phone && formatPhone(contact.phone)].filter(Boolean).join(" · ")}
          </span>
          {!picked && !searching && (
            <Button
              ref={changeRef}
              size="sm"
              className="-my-1 ml-auto"
              disabled={saving}
              // 줄에서 Enter를 누른 채 판이 열리면 이어지는 Enter로 찾기 칸까지 열지 않게.
              onKeyDown={(e) => e.key === "Enter" && e.repeat && e.preventDefault()}
              onClick={pickAgain}
            >
              고객 변경하기
            </Button>
          )}
        </div>
        {picked ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-ctl bg-mint2 px-3.5 py-2 text-[14.5px]" onKeyDown={typeAgain}>
            <Tag tone="green">{swap ? "맞바꿀 고객" : "바꿀 고객"}</Tag>
            <b className="text-[16px] text-forest">{picked.name}</b>
            <span className="num text-mut">
              {[picked.gender, formatDay(picked.birth), picked.phone ? formatPhone(picked.phone) : "전화번호 없음"].filter(Boolean).join(" · ")}
            </span>
            <Button ref={undoRef} size="sm" variant="quiet" icon="undo" className="ml-auto" disabled={saving} onClick={pickAgain}>
              되돌리기
            </Button>
            {swap && (
              <dl className="num grid w-full grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line2 pt-2 pb-0.5 text-[13.5px]">
                <SwapLine what="이 제공" when={shortWhen(base.providedAt)} items={base.items} total={base.total} from={who} to={picked.name} />
                <SwapLine what="맞바꿀 제공" when={swapWhen(swap, picked.swaps)} items={swap.items} total={swap.total} from={picked.name} to={who} />
              </dl>
            )}
          </div>
        ) : (
          searching && (
            <div className="flex items-center gap-2">
              <CandidateSearch
                provisionId={base.id}
                labelledBy={`${id}-cust`}
                inputRef={searchRef}
                disabled={saving}
                onPick={(c, s) => {
                  flushSync(() => {
                    setSearching(false);
                    setPicked(c);
                    setSwap(s);
                    setRepeat(null);
                    setLife(null);
                  });
                  undoRef.current?.focus();
                }}
              />
              {/* 아래에 묻는 띠가 떠 있으면 Esc는 그 띠의 것이다. */}
              <Button size="sm" keys={bar ? undefined : ["Esc"]} disabled={saving} onClick={stopSearch}>
                그만두기
              </Button>
            </div>
          )
        )}
        {(picked || searching) && (
          <p className="text-[12.5px] whitespace-pre-line text-mut">
            {swap
              ? "제공일시와 받은 것은 그대로 두고, 고객과 방문 기록만 서로 바꿔요. \n다시 찾으려면 되돌리기를 누르거나 이름을 바로 쳐요."
              : picked
                ? "다시 찾으려면 되돌리기를 누르거나 이름을 바로 쳐요."
                : "지원 고객만 고를 수 있어요. 방문 기록도 함께 옮겨 가요. \n이 달에 이미 받은 고객을 고르면 두 제공의 고객을 맞바꿔요."}
          </p>
        )}
      </div>

      <div role="group" aria-labelledby={`${id}-life`} className="flex flex-col gap-2">
        <p id={`${id}-life`} className="text-[13px] font-bold text-mut">
          생명사랑
        </p>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14.5px]">
          {base.lifelove ? (
            <>
              <Tag tone="green">생명사랑</Tag>
              <span className="num">{quarterText(quarterOf(base.providedAt))}</span>
            </>
          ) : (
            <span className="text-mut">생명사랑으로 받지 않았어요.</span>
          )}
          {/* 고객을 바꾸는 중에는 누구의 생명사랑인지 헷갈려 막는다. */}
          <Button ref={lifeRef} size="sm" className="-my-1 ml-auto" disabled={saving || waiting !== null || picked !== null} onClick={() => setLife({ provision: base, repeat: false })}>
            {lifeLabel(base.lifelove)}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-[13px] font-bold text-mut">받은 것</p>
        <ReceivedItems provision={base} />
        <p className="text-[12.5px] text-mut">받은 것과 비고는 여기서 고칠 수 없어요. 바꾸려면 창구의 ‘물품 교환’을 써 주세요(최근 50일 제공만).</p>
      </div>
    </SidePanel>
  );
}

/** 맞바꾸면 이 제공의 고객이 누구에서 누구로 바뀌는지 한 줄. */
function SwapLine({ what, when, items, total, from, to }: { what: string; when: string; items: { name: string }[]; total: number; from: string; to: string }) {
  return (
    <>
      <dt className="font-bold text-mut">{what}</dt>
      <dd className="min-w-0 break-words">
        {`${when} · ${itemsBrief(items)} · ${points(total)}`}
        <span className="ml-2 inline-block">
          <span className="text-mut line-through">{from}</span> → <b className="text-forest">{to}</b>
        </span>
      </dd>
    </>
  );
}
