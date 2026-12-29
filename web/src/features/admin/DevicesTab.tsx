import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { cancelInvite, deletePc, refreshAdmin, resumePc, suspendPc, usePcs, type Invite, type Pc } from "../../api/admin";
import { ApiError } from "../../api/client";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { Kbd } from "../../components/Kbd";
import { SidePanel, SplitView } from "../../components/SidePanel";
import { Tag } from "../../components/Tag";
import { toastError, toastSuccess } from "../../components/toast";
import { formatCount } from "../../lib/format";
import { josa } from "../../lib/josa";
import { usePressGuard } from "../../lib/pressGuard";
import { markSaved, useKeepSaved } from "../../lib/savedRows";
import { StateCard } from "../products/StateCard";
import { InviteForm, MadePanel, makeInvite, type Made } from "./InvitePanel";
import { PcPanel, pcPanelStart, PcState, PcUsage, WaitLeft, type PcActions } from "./PcPanel";
import { byKind, sameName, usersOf, whyFixed } from "./pcText";
import { RowActions, Skeleton, WarnBox } from "./ui";
import { usePanelList } from "./usePanelList";
import { AddressLine } from "./AddressLine";
import { useChangeEffect } from "../../lib/useChangeEffect";

export type PcTarget = { kind: "new" } | { kind: "edit"; id: number };

/** 표의 한 줄: 등록된 PC나 등록을 기다리는 링크. */
type Row = { pc: Pc; wait?: undefined } | { pc?: undefined; wait: Invite };
const of = (r: Row) => r.pc ?? r.wait;
const NEW_ID = "admin-pc-new";

interface Ask {
  pc: Pc;
  what: "suspend" | "remove";
}

/**
 * PC 관리: 등록된 PC와 기다리는 링크, 쓰는 사람 바꾸기, 다시 등록, 중지·재연결·삭제, 등록 링크 만들기.
 * 화면의 어디에 놓을지는 부르는 쪽(AdminPage)이 정한다. base는 이 목록의 주소(열린 PC는 base/번호, 만들기는 base/new),
 * lead는 목록 위 줄의 맨 앞에 둘 것(다른 목록과 오가는 고르기 등). 있으면 한 줄 설명 대신 놓인다.
 */
export function DevicesTab({ target, base, lead }: { target: PcTarget | null; base: string; lead?: ReactNode }) {
  const qc = useQueryClient();
  const list = usePcs();
  const { data } = list;
  useKeepSaved("devices", !list.isSuccess);
  const [busy, setBusy] = useState(false);
  /** 방금 삭제한 것. 목록을 다시 받기 전에도 판을 그리지 않는다. */
  const [gone, setGone] = useState<number | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [asking, setAsking] = useState(false);
  usePressGuard(asking, ask);

  const openId = target?.kind === "edit" ? target.id : null;
  const adding = target?.kind === "new";
  const split = target !== null;
  const focusNew = () => document.getElementById(NEW_ID)?.focus();
  const { nav, open, close, follow, focusRow, focusRowsRef, takeFocus, onPanelKey } = usePanelList({
    base,
    pathOf: (id) => `${base}/${id}`,
    openId,
    panelOpen: split,
    panelFocus: pcPanelStart,
    focusTop: focusNew,
  });
  // 만들기 판은 단추에서 연 것이라 닫히면 그 단추로 돌아간다.
  const wasAdding = useRef(adding);
  useEffect(() => {
    if (wasAdding.current && target === null) focusNew();
    wasAdding.current = adding;
  }, [adding, target]);
  // 링크와 번호는 판과 함께 잊는다. 다시 등록하는 링크는 그 PC의 판에 뜬다.
  const madeHere = made && (made.invite.reregister ? made.invite.deviceId === openId : adding) ? made : null;
  if (made && !madeHere) setMade(null);
  // 처음 들어오면 커서는 만들기 단추에(찾기 칸이 없는 탭이다).
  const enter = useRef(target === null);
  useChangeEffect(() => {
    if (enter.current && (!document.activeElement || document.activeElement === document.body)) focusNew();
  }, []);

  const rows = useMemo<Row[] | undefined>(() => {
    if (!data) return undefined;
    const pcs = [...data.devices].sort(byKind);
    // 막 등록된 링크는 PC와 함께 한 번 더 올 수 있다. 그때는 PC만 보인다. 다시 등록하는 링크는 그 PC의 줄에 보인다.
    const waits = data.invites.filter((i) => !i.reregister && !pcs.some((p) => sameName(p.name, i.name))).sort(byKind);
    return [...waits.map((wait): Row => ({ wait })), ...pcs.map((pc): Row => ({ pc }))];
  }, [data]);
  const again = (p: Pc) => data?.invites.find((i) => i.reregister && i.deviceId === p.id);
  const madePc = made && data?.devices.find((p) => (made.invite.reregister ? p.id === made.invite.deviceId && p.registeredAt !== made.before : sameName(p.name, made.invite.name)));

  // 기다리던 링크로 PC가 등록됐으면 알리고 그 줄을 초록으로. 그 링크의 판이 떠 있으면 판이 스스로 알린다.
  const before = useRef(data);
  const showing = useRef(made);
  useEffect(() => {
    showing.current = made;
  });
  useEffect(() => {
    const was = before.current;
    before.current = data;
    if (!was || !data) return;
    for (const p of data.devices) {
      const old = was.devices.find((o) => o.id === p.id);
      const by = was.invites.find((i) => (old ? i.reregister && i.deviceId === p.id && old.registeredAt !== p.registeredAt : !i.reregister && sameName(i.name, p.name)));
      if (!by) continue;
      markSaved("devices", [p.id]);
      if (showing.current?.invite.id !== by.id) toastSuccess(`${josa(p.name, "이/가")} ${old ? "다시 " : ""}등록됐어요.`);
    }
  }, [data]);

  const refresh = () => refreshAdmin(qc);
  /** 일을 하고 목록을 다시 받은 뒤에 단추를 푼다. 했으면 true. */
  async function act(fn: () => Promise<unknown>, done: string, savedId?: number): Promise<boolean> {
    setBusy(true);
    let ok = false;
    try {
      await fn();
      ok = true;
    } catch (err) {
      toastError(err);
    }
    await refresh();
    setBusy(false);
    if (ok) {
      toastSuccess(done);
      if (savedId !== undefined) markSaved("devices", [savedId]);
    }
    return ok;
  }

  /** 창이나 처리가 끝난 뒤 돌아갈 자리: 줄에서 눌렀으면 그 줄, 판에서 눌렀으면 판. */
  const back = useRef<() => void>(() => {});
  const remember = (id: number) => {
    const inTable = !!document.activeElement?.closest("table");
    back.current = () => (inTable ? focusRow(id) : (pcPanelStart() ?? document.getElementById(NEW_ID))?.focus());
  };
  const confirm = (a: Ask) => {
    remember(a.pc.id);
    setAsk(a);
    setAsking(true);
  };
  const actions: PcActions = {
    suspend: (pc) => confirm({ pc, what: "suspend" }),
    remove: (pc) => confirm({ pc, what: "remove" }),
    cancel: (i) => void cancel(i),
    reregister: (pc) => {
      setBusy(true);
      void makeInvite({ deviceId: pc.id }, pc.registeredAt)
        .then(
          async (m) => {
            await refresh();
            setMade(m);
          },
          async (err: unknown) => {
            toastError(err);
            await refresh();
          },
        )
        .finally(() => setBusy(false));
    },
    resume: (pc) => {
      remember(pc.id);
      void act(() => resumePc(pc.id), `${josa(pc.name, "을/를")} 재연결했어요.`, pc.id).then(() => requestAnimationFrame(() => document.activeElement === document.body && back.current()));
    },
  };
  async function run({ pc, what }: Ask) {
    if (what === "suspend") return void (await act(() => suspendPc(pc.id), `${josa(pc.name, "을/를")} 중지했어요.`, pc.id));
    const remove = async () => {
      try {
        await deletePc(pc.id);
      } catch (err) {
        // 다른 곳에서 먼저 삭제했으면 된 것이다.
        if (!(err instanceof ApiError && err.code === "DEVICE_NOT_FOUND")) throw err;
      }
      back.current = focusNew;
      // 목록을 다시 받기 전에 닫는다. 나중에 닫으면 판에 「찾지 못했어요」가 스친다.
      if (openId === pc.id) {
        // 판을 먼저 걷는다. 고치던 것이 있어도 버릴지 묻지 않게.
        flushSync(() => setGone(pc.id));
        // 막던 것은 판이 사라진 다음 박자에 풀린다(useLeaveBlocker).
        await Promise.resolve();
        close();
      }
    };
    await act(remove, `${josa(pc.name, "을/를")} 삭제했어요.`);
  }
  async function cancel(i: Invite) {
    const inPanel = made?.invite.id === i.id;
    const run = async () => {
      await cancelInvite(i.id);
      // 다시 등록을 취소하면 그 PC의 판으로 돌아간다.
      if (i.reregister) setMade(null);
      else if (inPanel) close();
    };
    await act(run, `${i.name} ${i.reregister ? "다시 등록" : "등록"}을 취소했어요.`);
    if (!inPanel || i.reregister) requestAnimationFrame(() => (i.reregister && pcPanelStart() ? pcPanelStart()!.focus() : focusNew()));
  }

  const columns: ColumnDef<Row>[] = [
    {
      id: "name",
      header: "이름",
      enableSorting: false,
      cell: ({ row: { original: r } }) => (
        <span className="flex min-w-0 items-baseline gap-1.5">
          <b className="min-w-0 truncate" title={of(r).name}>
            {of(r).name}
          </b>
          {r.pc?.current && " "}
          {r.pc?.current && <span className="text-[13px] whitespace-nowrap text-mut">(이 PC)</span>}
        </span>
      ),
    },
    {
      id: "kind",
      header: "종류",
      enableSorting: false,
      meta: { className: split ? "w-[210px] max-[1399px]:hidden" : "w-[240px] max-[1399px]:w-[160px]" },
      cell: ({ row: { original: r } }) => {
        const text = usersOf(of(r));
        return (
          <span className="block truncate" title={text}>
            {text}
          </span>
        );
      },
    },
    {
      id: "state",
      header: "상태",
      enableSorting: false,
      meta: { className: split ? "w-[230px] max-[1399px]:w-[148px]" : "w-[230px]" },
      cell: ({ row: { original: r } }) => {
        const wait = r.wait ?? again(r.pc);
        return (
          <span className="flex items-center gap-2.5">
            {wait ? <Tag tone="yellow">{wait.reregister ? "다시 등록 기다림" : "등록 기다림"}</Tag> : r.pc && <PcState p={r.pc} />}{" "}
            {wait && !wait.reregister && (
              <span className={split ? "max-[1399px]:hidden" : undefined}>
                <WaitLeft invite={wait} onEnd={() => void list.refetch()} />
              </span>
            )}
          </span>
        );
      },
    },
    {
      id: "used",
      header: "마지막 사용",
      enableSorting: false,
      meta: { className: split ? "w-[190px] max-[1599px]:hidden" : "w-[260px] max-[1399px]:w-[160px]" },
      cell: ({ row: { original: r } }) => r.pc && <PcUsage p={r.pc} />,
    },
  ];
  if (!split)
    columns.push({
      id: "actions",
      enableSorting: false,
      header: () => <span className="sr-only">할 일</span>,
      meta: { align: "right", className: "w-[210px] max-[1399px]:w-[118px]" },
      cell: ({ row: { original: r } }) => {
        if (r.wait)
          return (
            <Button size="sm" disabled={busy} aria-label={`${r.wait.name} 등록 취소`} onClick={() => void cancel(r.wait)}>
              등록 취소
            </Button>
          );
        const p = r.pc;
        if (whyFixed(p)) return null;
        return (
          <RowActions>
            {p.status === "suspended" ? (
              <Button size="sm" tabIndex={-1} disabled={busy} aria-label={`${p.name} 재연결`} onClick={() => actions.resume(p)}>
                재연결
              </Button>
            ) : (
              <Button size="sm" tabIndex={-1} variant="danger-soft" disabled={busy} aria-label={`${p.name} 중지`} onClick={() => actions.suspend(p)}>
                중지
              </Button>
            )}
          </RowActions>
        );
      },
    });

  const waits = rows?.filter((r) => r.wait).length ?? 0;
  const total = (rows?.length ?? 0) - waits;
  const pc = openId === null || openId === gone ? undefined : data?.devices.find((d) => d.id === openId);
  const makeAgain = (m: Made) =>
    makeInvite(m.body, m.before).then(
      async (next) => {
        await refresh();
        setMade(next);
      },
      (err: unknown) => toastError(err),
    );

  /** 다시 등록하던 판을 닫으면 그 PC의 판으로. */
  const backToPc = () => {
    setMade(null);
    requestAnimationFrame(() => pcPanelStart()?.focus());
  };
  const waitingHere = data?.invites.find((i) => i.id === madeHere?.invite.id);
  const panel = madeHere ? (
    <MadePanel
      key={madeHere.invite.id}
      made={madeHere}
      waiting={!!waitingHere}
      numberBlocked={waitingHere?.numberUsable === false}
      pc={madePc ?? undefined}
      stopped={pc?.status === "suspended"}
      busy={busy}
      onAgain={() => makeAgain(madeHere)}
      onMore={madeHere.invite.reregister ? undefined : () => setMade(null)}
      onCancel={() => void cancel(madeHere.invite)}
      onClose={madeHere.invite.reregister ? backToPc : close}
    />
  ) : adding ? (
    <InviteForm
      onClose={close}
      onMade={async (m) => {
        // 목록에 기다리는 줄이 생긴 뒤에 판을 바꾼다. 먼저 바꾸면 끝난 링크처럼 보인다.
        await refresh();
        setMade(m);
      }}
    />
  ) : openId === null ? null : (
    <div className="contents" onKeyDown={onPanelKey}>
      {pc ? (
        <PcPanel key={pc.id} pc={pc} waiting={again(pc)} busy={busy} actions={actions} refresh={refresh} onClose={close} takeFocus={takeFocus} />
      ) : (
        <SidePanel title="PC" onClose={close}>
          {openId === gone ? null : data ? <EmptyState title="PC를 찾지 못했어요">왼쪽 목록에서 다시 골라 주세요.</EmptyState> : list.isError ? null : <Skeleton rows={4} />}
        </SidePanel>
      )}
    </div>
  );

  return (
    <>
      <SplitView panel={panel}>
        <div className="flex min-h-11.5 shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
          {lead ?? <AddressLine pcs={data?.devices} />}
          {!split && (
            <Button id={NEW_ID} icon="plus" className="ml-auto" onClick={() => nav.open(`${base}/new`, false)}>
              PC 등록 링크 만들기
            </Button>
          )}
        </div>
        {list.isError && !data ? (
          <StateCard>
            <ErrorBox title="PC 목록을 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
          </StateCard>
        ) : (
          <DataTable
            fill
            label="PC 목록"
            tableClass="table-fixed"
            savedList="devices"
            closeGaps
            stale={list.isError}
            columns={columns}
            data={rows}
            getRowId={(r) => (r.pc ? String(r.pc.id) : `invite-${r.wait.id}`)}
            loading={list.isPending}
            // 링크와 번호는 만들 때만 보이므로 기다리는 줄에는 열 것이 없다.
            onOpenRow={(r) => r.pc && open(r.pc.id)}
            onMoveRow={openId !== null ? (r) => r.pc && follow(r.pc.id) : undefined}
            isSelected={split ? (r) => r.pc?.id === openId && openId !== null : undefined}
            rowClass={(r) => (r.wait ? "cursor-default! hover:bg-transparent!" : r.pc.status === "suspended" || r.pc.nobody ? "text-mut" : undefined)}
            focusRowsRef={focusRowsRef}
            compactPager={split}
            unit="대"
            footHint={
              <span className="flex items-center gap-1">
                <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Enter"]} /> 자세히 보기
              </span>
            }
            countText={(rows?.length ?? 0) > 50 ? undefined : `${formatCount(total)}대${waits ? ` · 등록 기다림 ${formatCount(waits)}대` : ""}`}
          />
        )}
      </SplitView>
      {ask && (
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          title={`${ask.pc.name} ${ask.what === "suspend" ? "중지" : "삭제"}`}
          description={
            ask.what === "suspend" ? "재연결할 때까지 이 PC에서 앱을 쓸 수 없어요." : "목록에서 사라져요. 다시 쓰려면 새로 등록해야 해요."
          }
          confirmLabel={ask.what === "suspend" ? "중지" : "삭제"}
          destructive
          onConfirm={() => run(ask)}
          restoreFocus={() => back.current()}
        >
          {ask.pc.currentUser && (
            <WarnBox>
              지금 <b className="font-bold">{ask.pc.currentUser.name}님</b>이 쓰고 있어요. 화면이 바로 닫혀요.
            </WarnBox>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
