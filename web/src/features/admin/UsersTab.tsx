import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  deleteUser,
  refreshAdmin,
  refreshAfterStaffChange,
  unlockPin,
  updateUser,
  useUsers,
  type AdminUser,
  type UserState,
} from "../../api/admin";
import { ApiError } from "../../api/client";
import { meKey, ROLE_LABEL, type Role } from "../../api/me";
import { useMeClient } from "../../app/activeMe";
import { useActiveMe } from "../../app/Gate";
import { Button, IconButton } from "../../components/Button";
import { Checkbox } from "../../components/Check";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { inputClass, selectClass, smallSelectClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { SidePanel, SplitView } from "../../components/SidePanel";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { chosungRegex, plainName, useSettledQuery } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { josa } from "../../lib/josa";
import { usePressGuard } from "../../lib/pressGuard";
import { useFindText } from "../../lib/useFind";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { markSaved, useKeepSaved } from "../../lib/savedRows";
import { StateCard } from "../products/StateCard";
import { usePageKeys } from "../products/usePageKeys";
import { AddStaffPanel } from "./AddStaffPanel";
import { shortWhen, USER_STATE_LABEL, USER_STATUS_LABEL } from "./labels";
import { GivenPinDialog, TempPinDialog, type GivenPin } from "./PinDialogs";
import { PickBar, RowActions, runEach, Skeleton, stoppedText, WarnBox } from "./ui";
import { usePanelList } from "./usePanelList";
import { nameOf, UserPanel, userPanelStart, type UserActions, UserStateTag } from "./UserPanel";
import { useChangeEffect } from "../../lib/useChangeEffect";

export type UserTarget = { kind: "new" } | { kind: "edit"; id: number };

type RoleFilter = "" | Role;
type StateFilter = "" | UserState;
const STATES = Object.keys(USER_STATE_LABEL) as UserState[];

interface Ask {
  title: string;
  description: string;
  /** 여러 명이면 누구인지 창에 적는다. */
  names?: readonly string[];
  /** 노란 상자로 알릴 것(아무도 못 쓰게 될 PC). */
  warn?: string;
  confirmLabel: string;
  destructive?: boolean;
  run: () => Promise<unknown>;
  /** 고른 사람에 본인이 섞였을 때의 다른 길. */
  withoutMe?: () => Promise<unknown>;
}

const SELF_WARNING = "지금 쓰는 본인이 들어 있어요. \n본인의 관리 권한이 사라지면 이 화면을 더 쓸 수 없어요.";
const ONLY_SELF_WARNING = "지금 쓰는 본인이에요. \n본인의 관리 권한이 사라지면 이 화면을 더 쓸 수 없어요.";
const ADD_ID = "admin-user-add";

/** 이 사람들이 빠지면 들어올 사람이 하나도 남지 않는 '책임자만 쓰는 PC'. 고른 책임자가 모두 함께 빠지는 때도 센다. */
function lostPcs(leaving: readonly AdminUser[], all: readonly AdminUser[]): string | undefined {
  const stay = new Set(all.filter((u) => !leaving.some((l) => l.id === u.id)).flatMap((u) => u.managerDevices.map((d) => d.id)));
  const lost = new Map(leaving.flatMap((u) => u.managerDevices).filter((d) => !stay.has(d.id)).map((d) => [d.id, d.name]));
  return lost.size ? `${josa([...lost.values()].join(", "), "은/는")} 이제 아무도 못 써요.` : undefined;
}

/** 직원(AD-07~12): 이름, 역할, 상태, 마지막 접속. lead는 목록 위 줄의 맨 앞에 둘 것(다른 목록과 오가는 고르기 등). 표는 읽기만 하고, 바꾸는 일은 고른 줄 끝과 오른쪽 판에 모았다. */
export function UsersTab({ target, lead }: { target: UserTarget | null; lead?: ReactNode }) {
  const me = useActiveMe();
  const qc = useQueryClient();
  const meClient = useMeClient();
  const users = useUsers();
  useKeepSaved("users", !users.isSuccess);
  // 전체 찾기에서 왔으면 그 말로 찾은 채 연다(#103).
  const [q, setQ] = useState(useFindText());
  const [role, setRole] = useState<RoleFilter>("");
  const [state, setState] = useState<StateFilter>("");
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [stopped, setStopped] = useState<string | null>(null);
  const [bulkRole, setBulkRole] = useState<Role>("staff");
  const [busy, setBusy] = useState(false);
  /** 방금 삭제한 것. 목록을 다시 받기 전에도 판을 그리지 않는다. */
  const [gone, setGone] = useState<number | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  usePressGuard(askOpen, ask);
  /** 「본인 빼고 하기」로 처리하는 중. */
  const [skipping, setSkipping] = useState(false);
  const [pinOf, setPinOf] = useState<AdminUser | null>(null);
  const [pinOpen, setPinOpen] = useState(false);
  /** 방금 추가한 직원에게 줄 임시 PIN. 창을 닫으면 지운다. */
  const [given, setGiven] = useState<GivenPin | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useSlashFocus(searchRef);
  // 들어오면 커서는 찾기 칸에(↓로 표의 첫 줄, 기록 탭과 같다). 판을 연 주소로 들어왔으면 판에 둔다.
  const enter = useRef(target === null);
  useChangeEffect(() => {
    if (enter.current) searchRef.current?.focus({ preventScroll: true });
  }, []);

  const openId = target?.kind === "edit" ? target.id : null;
  // 추가한 직원의 판(임시 PIN을 알려 주고)을 닫으면 새 줄이 어디에 들어갔는지 초록으로 보인다.
  const added = useRef<{ id: number; opened: boolean } | null>(null);
  useEffect(() => {
    const a = added.current;
    if (!a) return;
    if (openId === a.id) a.opened = true;
    else if (a.opened) {
      added.current = null;
      markSaved("users", [a.id]);
    }
  }, [openId]);
  const adding = target?.kind === "new";
  const split = target !== null;
  const { nav, open, close, follow, focusRow, focusRowsRef, takeFocus, onPanelKey } = usePanelList({
    base: "/admin/users",
    pathOf: (id) => `/admin/users/${id}`,
    openId,
    panelOpen: split,
    panelFocus: userPanelStart,
    focusTop: () => searchRef.current?.focus(),
  });

  // 추가 판은 줄이 아니라 단추에서 연 것이라, 닫히면 그 단추로 돌아간다.
  const wasAdding = useRef(adding);
  useEffect(() => {
    if (wasAdding.current && target === null) document.getElementById(ADD_ID)?.focus();
    wasAdding.current = adding;
  }, [adding, target]);

  const all = users.data;
  const asked = useSettledQuery(q);
  const shown = useMemo(() => {
    const term = asked.trim().toLowerCase();
    const initials = chosungRegex(term);
    return (all ?? []).filter(
      (u) =>
        (!role || u.role === role) &&
        (!state || u.state === state) &&
        (!term || nameOf(u).toLowerCase().includes(term) || initials?.test(plainName(nameOf(u)))),
    );
  }, [all, asked, role, state]);
  // 고른 것은 지금 보이는 것뿐이다. 찾기 조건을 바꾸면 고른 것을 푼다.
  const picked = shown.filter((u) => selected.has(u.id));
  // 앞에서 고른 역할이 남아 있으면 다음에 고른 사람을 잘못 올리기 쉽다.
  const none = picked.length === 0;
  useEffect(() => {
    if (none) setBulkRole("staff");
  }, [none]);
  const allPicked = shown.length > 0 && picked.length === shown.length;
  const clearPicks = () => {
    setSelected(new Set());
    setStopped(null);
  };
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    clearPicks();
  };
  const toggle = (id: number, on: boolean) => {
    setStopped(null);
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });
  };
  /** 네모를 누른 뒤에도 ↑↓·Space·Enter를 이어 쓰게 초점은 줄에. */
  const pickByMouse = (id: number, on: boolean) => {
    toggle(id, on);
    lastRow.current = id;
    focusRow(id);
  };
  const resetFilters = () => {
    setQ("");
    setRole("");
    setState("");
    clearPicks();
    searchRef.current?.focus();
  };

  /** 창이나 처리가 끝난 뒤 돌아갈 자리. 표의 줄에서 눌렀으면 그 줄(줄 끝 단추는 바뀌거나 숨는다), 판이면 누른 단추. */
  const back = useRef<() => void>(() => {});
  const lastRow = useRef<number | null>(null);
  const remember = () => {
    const el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const row = el?.closest<HTMLElement>("tr[data-row]")?.dataset.row;
    back.current = () => {
      if (row) return focusRow(Number(row));
      if (el?.isConnected && !(el as HTMLButtonElement).disabled) return el.focus();
      const panel = userPanelStart();
      if (panel) panel.focus();
      else focusRow(lastRow.current);
    };
  };

  /**
   * 일을 하고, 목록을 다시 받은 뒤에 단추를 푼다(옛 값으로 한 번 더 누르지 않게). 못 하면 위쪽 빨간 알림.
   * fn이 돌려준 함수는 목록을 다시 받은 뒤에 부른다. 고른 표시와 띠가 창 뒤에서 먼저 풀려 버리지 않게.
   */
  async function act(targets: readonly { id: number }[], fn: () => Promise<void | (() => void)>) {
    setBusy(true);
    let after: void | (() => void) = undefined;
    try {
      after = await fn();
    } catch (err) {
      toastError(err);
    } finally {
      const mine = targets.some((u) => u.id === me.user.id);
      await Promise.all([
        refreshAdmin(qc),
        mine ? meClient.invalidateQueries({ queryKey: meKey, exact: true }) : null,
      ]);
      after?.();
      setBusy(false);
    }
  }
  /** 창 없이 바로 하는 일. 끝나면 누른 단추가 사라졌어도 초점이 남게. */
  const direct = (targets: readonly { id: number }[], fn: () => Promise<void>) => {
    remember();
    void act(targets, fn).then(() => requestAnimationFrame(() => (document.activeElement === document.body || !document.activeElement) && back.current()));
  };
  const confirm = (a: Ask) => {
    remember();
    setAsk(a);
    setAskOpen(true);
  };

  /** 본인은 맨 뒤에 둔다. 앞 사람을 다 바꾼 뒤에 본인 권한이 바뀌게. */
  const selfLast = (list: AdminUser[]) => [...list.filter((u) => u.id !== me.user.id), ...list.filter((u) => u.id === me.user.id)];
  const others = (list: AdminUser[]) => list.filter((u) => u.id !== me.user.id);

  async function each(list: AdminUser[], fn: (u: AdminUser) => Promise<unknown>, done: (n: string) => string) {
    setStopped(null);
    const r = await runEach(list, fn);
    if (r.stopped) {
      const why = stoppedText(r.done.length, "명", nameOf(r.stopped.item), r.stopped.why);
      toastError(null, r.done.length ? `${formatCount(r.done.length)}명 처리하고 멈췄어요.` : `처리하지 못하고 멈췄어요. ${nameOf(r.stopped.item)}: ${r.stopped.why}`);
      return () => {
        setStopped(why);
        setSelected((s) => new Set([...s].filter((id) => !r.done.some((u) => u.id === id))));
      };
    }
    toastSuccess(done(formatCount(r.done.length)));
    return () => setSelected(new Set());
  }

  function changeStatus(list: AdminUser[], next: "active" | "disabled", bulk: boolean) {
    const verb = next === "disabled" ? "사용 중지" : "사용 재개";
    // 이미 그 상태인 직원은 건너뛴다.
    const targets = selfLast(list.filter((u) => u.status !== next));
    if (targets.length === 0) return toastInfo(`고른 직원은 모두 이미 ${USER_STATUS_LABEL[next]} 상태예요.`);
    const self = next === "disabled" && targets.some((u) => u.id === me.user.id);
    const one = bulk ? null : targets[0]!;
    const go = (t: AdminUser[]) => () =>
      act(t, () =>
        one
          ? updateUser(one.id, { status: next }).then(() => toastSuccess(`${josa(nameOf(one), "을/를")} ${verb}했어요.`))
          : each(t, (u) => updateUser(u.id, { status: next }), (n) => `${n}명을 ${verb}했어요.`),
      );
    const rest = others(targets);
    // 고른 것이 본인뿐이면 '들어 있다'고 하지 않는다.
    const onlyMe = self && rest.length === 0;
    confirm({
      title: onlyMe && bulk ? "본인 사용 중지" : self && bulk ? "본인이 들어 있어요" : one ? `${nameOf(one)} ${verb}${self ? " (본인)" : ""}` : `${formatCount(targets.length)}명 ${verb}`,
      names: bulk && !onlyMe ? targets.map(nameOf) : undefined,
      description: self
        ? onlyMe
          ? ONLY_SELF_WARNING
          : SELF_WARNING
        : next === "disabled"
          ? "이제 들어오지 못해요. \n기록은 지우지 않고, 언제든 다시 재개할 수 있어요."
          : `다시 들어올 수 있게 해요. \n${one && !one.pin.set ? "PIN이 없어 임시 PIN도 줘야 해요." : one?.pin.locked ? "PIN이 잠긴 PC가 있어 잠금도 풀어야 해요." : "PIN은 그대로 써요."}`,
      warn: next === "disabled" ? lostPcs(targets, all ?? []) : undefined,
      confirmLabel: self ? "그래도 사용 중지" : verb,
      destructive: next === "disabled",
      run: go(targets),
      withoutMe: self && bulk && rest.length ? go(rest) : undefined,
    });
  }

  function applyRole() {
    const targets = selfLast(picked.filter((u) => u.role !== bulkRole));
    if (targets.length === 0) return toastInfo(`고른 직원은 모두 이미 ${josa(ROLE_LABEL[bulkRole], "이에요/예요")}.`);
    const go = (t: AdminUser[]) => () =>
      act(t, () => each(t, (u) => updateUser(u.id, { role: bulkRole }), (n) => `${n}명의 역할을 ${josa(ROLE_LABEL[bulkRole], "(으)로")} 바꿨어요.`));
    // 역할은 되돌리기 쉬워 바로 바꾼다(예전 앱과 같음). 본인이 책임자에서 내려가거나 아무도 못 쓰는 PC가 생길 때만 묻는다.
    const warn = bulkRole === "staff" ? lostPcs(targets, all ?? []) : undefined;
    if (bulkRole === "staff" && targets.some((u) => u.id === me.user.id)) {
      const rest = others(targets);
      confirm({
        title: rest.length ? "본인이 들어 있어요" : "본인 역할 바꾸기",
        description: rest.length ? SELF_WARNING : ONLY_SELF_WARNING,
        names: rest.length ? targets.map(nameOf) : undefined,
        warn,
        confirmLabel: "본인 역할 바꾸기", destructive: true,
        run: go(targets),
        withoutMe: rest.length ? go(rest) : undefined,
      });
    } else if (warn) {
      confirm({
        title: `${formatCount(targets.length)}명 역할 바꾸기`,
        description: "담당자로 바꿔요.",
        warn,
        names: targets.map(nameOf),
        confirmLabel: "역할 바꾸기",
        run: go(targets),
      });
    } else {
      remember();
      void go(targets)().then(() => requestAnimationFrame(() => document.activeElement === document.body && back.current()));
    }
  }

  const actions: UserActions = {
    // 이름은 창 없이 바로. 겹치면 던져서 칸 아래에 보이고, 됐으면 처리자·요청자 이름이 보이는 다른 화면도 다시 받는다.
    rename: async (u, name) => {
      await updateUser(u.id, { name });
      await refreshAfterStaffChange(qc, meClient);
      markSaved("users", [u.id], ["name"]);
    },
    remove: (u) => {
      const name = nameOf(u);
      confirm({
        title: `${name} 삭제`,
        description: "되돌릴 수 없어요. 지난 기록에는 이름이 남아요. \n잠깐 막을 것이면 사용 중지를 쓰세요.",
        warn: lostPcs([u], all ?? []),
        confirmLabel: "삭제",
        destructive: true,
        run: () =>
          act([u], async () => {
            await deleteUser(u.id).catch((err: unknown) => {
              // 다른 곳에서 먼저 삭제했으면 된 것이다.
              if (!(err instanceof ApiError && err.code === "USER_NOT_FOUND")) throw err;
            });
            toastSuccess(`${josa(name, "을/를")} 삭제했어요.`);
            back.current = () => focusRow(null);
            // 목록을 다시 받기 전에 닫는다. 나중에 닫으면 판에 「찾지 못했어요」가 스친다.
            if (openId === u.id) {
              // 판을 먼저 걷는다. 고치던 것이 있어도 버릴지 묻지 않게.
              flushSync(() => setGone(u.id));
              // 막던 것은 판이 사라진 다음 박자에 풀린다(useLeaveBlocker).
              await Promise.resolve();
              close();
            }
            void refreshAfterStaffChange(qc, meClient);
          }),
      });
    },
    saveRole: (u, r) => {
      const run = async () => {
        await updateUser(u.id, { role: r });
        toastSuccess(`${nameOf(u)}의 역할을 ${josa(ROLE_LABEL[r], "(으)로")} 바꿨어요.`);
      };
      if (u.id === me.user.id && r !== "manager")
        confirm({ title: "본인 역할 바꾸기", description: ONLY_SELF_WARNING, warn: lostPcs([u], all ?? []), confirmLabel: "본인 역할 바꾸기", destructive: true, run: () => act([u], run) });
      else if (r === "staff" && lostPcs([u], all ?? []))
        confirm({ title: `${nameOf(u)} 역할 바꾸기`, description: "담당자로 바꿔요.", warn: lostPcs([u], all ?? []), confirmLabel: "역할 바꾸기", run: () => act([u], run) });
      else direct([u], run);
    },
    setStatus: (u, next) => changeStatus([u], next, false),
    givePin: (u) => {
      remember();
      setPinOf(u);
      setPinOpen(true);
    },
    unlock: (u) =>
      direct([u], async () => {
        await unlockPin(u.id);
        toastSuccess(`${nameOf(u)}의 PIN 잠금을 풀었어요.`);
      }),
  };

  usePageKeys({
    onEscape:
      picked.length > 0 && !split && !busy
        ? () => {
            clearPicks();
            focusRow(lastRow.current);
          }
        : undefined,
  });

  // 좁아지면 상태를 남기고 마지막 접속, 역할 순서로 감춘다.
  const nameColumn: ColumnDef<AdminUser> = {
    id: "name",
    header: "이름",
    accessorFn: nameOf,
    cell: ({ row: { original: u } }) => (
      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        <b className="min-w-0 break-words">{nameOf(u)}</b>
        {u.id === me.user.id && <span className="text-[13px] text-mut">(나)</span>}
      </span>
    ),
  };
  const roleColumn: ColumnDef<AdminUser> = {
    id: "role",
    meta: { className: split ? "w-[150px] max-[1399px]:hidden" : "w-[240px] max-[1399px]:w-[104px]" },
    header: "역할",
    accessorFn: (u) => u.role,
    cell: ({ row: { original: u } }) => <span className="whitespace-nowrap">{ROLE_LABEL[u.role]}</span>,
  };
  const stateColumn: ColumnDef<AdminUser> = {
    id: "state",
    header: "상태",
    meta: { className: split ? "w-[150px] max-[1399px]:w-[124px]" : "w-[220px] max-[1399px]:w-[124px]" },
    accessorFn: (u) => STATES.indexOf(u.state),
    cell: ({ row }) => <UserStateTag u={row.original} />,
  };
  const lastColumn: ColumnDef<AdminUser> = {
    id: "last",
    header: "마지막 접속",
    meta: { className: split ? "w-[190px] max-[1599px]:hidden" : "w-[260px] max-[1399px]:w-[150px]" },
    accessorFn: (u) => u.lastLoginAt ?? "",
    cell: ({ row: { original: u } }) => (
      <span className={cn("num whitespace-nowrap", !u.lastLoginAt && "text-mut")} title={u.lastLoginDevice ?? undefined}>
        {u.lastLoginAt ? shortWhen(u.lastLoginAt) : "아직 없음"}
      </span>
    ),
  };
  const columns: ColumnDef<AdminUser>[] = split
    ? [nameColumn, roleColumn, stateColumn, lastColumn]
    : [
        {
          id: "pick",
          enableSorting: false,
          meta: { className: "w-[54px] pr-0" },
          header: () => (
            <Checkbox
              aria-label="보이는 직원 모두 고르기"
              checked={allPicked}
              some={picked.length > 0 && !allPicked}
              disabled={shown.length === 0 || busy}
              onChange={(e) => {
                setStopped(null);
                setSelected(e.target.checked ? new Set(shown.map((u) => u.id)) : new Set());
              }}
            />
          ),
          cell: ({ row: { original: u } }) => (
            <Checkbox tabIndex={-1} aria-label={`${nameOf(u)} 고르기`} checked={selected.has(u.id)} disabled={busy} onChange={(e) => pickByMouse(u.id, e.target.checked)} />
          ),
        },
        nameColumn,
        roleColumn,
        stateColumn,
        lastColumn,
        {
          id: "actions",
          enableSorting: false,
          header: () => <span className="sr-only">할 일</span>,
          meta: { align: "right", className: "w-[210px]" },
          cell: ({ row }) => picked.length === 0 && <RowActions>{rowButtons(row.original)}</RowActions>,
        },
      ];

  /** 고른 줄 끝의 단추. 키보드로는 Enter로 판을 열어 같은 일을 한다. */
  function rowButtons(u: AdminUser): ReactNode {
    const name = nameOf(u);
    const p = { size: "sm", tabIndex: -1, disabled: busy } as const;
    if (u.status === "disabled")
      return (
        <Button {...p} aria-label={`${name} 사용 재개`} onClick={() => actions.setStatus(u, "active")}>
          사용 재개
        </Button>
      );
    return (
      <>
        {u.pin.locked ? (
          <Button {...p} aria-label={`${name} 잠금 풀기`} onClick={() => actions.unlock(u)}>
            잠금 풀기
          </Button>
        ) : (
          <Button {...p} aria-label={`${name}에게 임시 PIN 주기`} onClick={() => actions.givePin(u)}>
            임시 PIN
          </Button>
        )}
        <Button {...p} variant="danger-soft" aria-label={`${name} 사용 중지`} onClick={() => actions.setStatus(u, "disabled")}>
          사용 중지
        </Button>
      </>
    );
  }

  const filterClass = cn("w-[132px]", split && "max-[1399px]:flex-1");
  const filtered = !!(q.trim() || role || state);
  let body: ReactNode;
  if (users.isError && !all)
    body = (
      <StateCard>
        <ErrorBox title="직원 목록을 불러오지 못했어요" onRetry={() => void users.refetch()} retrying={users.isFetching} />
      </StateCard>
    );
  else if (all && shown.length === 0)
    body = (
      <StateCard>
        {filtered ? (
          <EmptyState title="조건에 맞는 직원이 없어요" action={<Button onClick={resetFilters}>필터 해제</Button>}>
            {"찾는 말을 줄이거나 \n역할 · 상태를 ‘모든’으로 바꿔 보세요."}
          </EmptyState>
        ) : (
          <EmptyState title="아직 직원이 없어요" />
        )}
      </StateCard>
    );
  else
    body = (
      <DataTable
        fill
        label="직원 목록"
        tableClass="table-fixed"
        savedList="users"
        stale={users.isError}
        columns={columns}
        data={shown}
        getRowId={(u) => String(u.id)}
        loading={users.isPending}
        refreshing={users.isFetching && !users.isPending}
        pageResetKey={`${q}|${role}|${state}`}
        onOpenRow={(u) => open(u.id)}
        onMoveRow={openId !== null ? (u) => follow(u.id) : undefined}
        onRowKey={(e, u) => {
          lastRow.current = u.id;
          if (e.key !== " " || split) return;
          e.preventDefault();
          if (!e.repeat && !busy) toggle(u.id, !selected.has(u.id));
        }}
        isSelected={split ? (u) => u.id === openId : undefined}
        rowClass={(u) => [!split && selected.has(u.id) && "bg-mint2!", u.status === "disabled" && "text-mut"].filter(Boolean).join(" ") || undefined}
        focusRowsRef={focusRowsRef}
        compactPager={split}
        unit="명"
        footHint={
          <span className="flex items-center gap-1">
            <Kbd keys={["↑", "↓"]} /> 옮기기 · <Kbd keys={["Space"]} /> 고르기 · <Kbd keys={["Enter"]} /> 자세히 보기
          </span>
        }
        countText={
          shown.length > 50
            ? undefined
            : `${formatCount(shown.length)}명${split ? "" : picked.length ? ` · ${formatCount(picked.length)}명 고름` : ""}`
        }
      />
    );

  const user = openId === null || openId === gone ? undefined : all?.find((u) => u.id === openId);
  const panel = adding ? (
    <AddStaffPanel
      onClose={nav.close}
      onAdded={(id, name, pin) => {
        takeFocus.current = true;
        nav.open(`/admin/users/${id}`, true);
        added.current = { id, opened: false };
        setGiven({ name, pin });
      }}
      refresh={() => refreshAdmin(qc)}
    />
  ) : openId === null ? null : (
    <div className="contents" onKeyDown={onPanelKey}>
      {user ? (
        <UserPanel key={user.id} user={user} busy={busy} onClose={close} actions={actions} takeFocus={takeFocus} />
      ) : (
        <SidePanel title="직원" onClose={close}>
          {openId === gone ? null : all ? <EmptyState title="직원을 찾지 못했어요">왼쪽 목록에서 다시 골라 주세요.</EmptyState> : users.isError ? null : <Skeleton rows={5} />}
        </SidePanel>
      )}
    </div>
  );

  return (
    <>
      <SplitView panel={panel}>
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5">
          {lead}
          {/* 판이 열려 목록이 좁으면 고르기 하나만 떨어지지 않게, 찾기 칸 한 줄 · 고르기 둘 한 줄로. */}
          <div role="search" data-grow className={cn("relative min-w-[180px] flex-1 basis-[200px]", split && "max-[1399px]:basis-full")}>
            <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
            <input
              ref={searchRef}
              type="text"
              role="searchbox"
              aria-label="직원 검색하기"
              aria-keyshortcuts="/"
              autoComplete="off"
              spellCheck={false}
              maxLength={60}
              placeholder="직원 검색하기"
              value={q}
              onChange={(e) => filter(setQ)(e.target.value)}
              onKeyDown={(e: KeyboardEvent) => {
                if (e.nativeEvent.isComposing || (e.key !== "ArrowDown" && e.key !== "Enter")) return;
                e.preventDefault();
                focusRowsRef.current?.();
              }}
              className={inputClass(false, "pr-11 pl-[42px]")}
            />
            {q !== "" && (
              <IconButton
                icon="x"
                size="sm"
                label="검색어 지우기"
                className="absolute top-1/2 right-2.5 -translate-y-1/2"
                onClick={() => {
                  filter(setQ)("");
                  searchRef.current?.focus();
                }}
              />
            )}
          </div>
          <select aria-label="역할" className={selectClass(filterClass)} value={role} onChange={(e) => filter(setRole)(e.target.value as RoleFilter)}>
            <option value="">모든 역할</option>
            <option value="staff">{ROLE_LABEL.staff}</option>
            <option value="manager">{ROLE_LABEL.manager}</option>
          </select>
          <select aria-label="상태" className={selectClass(filterClass)} value={state} onChange={(e) => filter(setState)(e.target.value as StateFilter)}>
            <option value="">모든 상태</option>
            {STATES.map((k) => (
              <option key={k} value={k}>
                {USER_STATE_LABEL[k]}
              </option>
            ))}
          </select>
          {!split && (
            <Button id={ADD_ID} icon="plus" className="ml-auto" onClick={() => nav.open("/admin/users/new", false)}>
              직원 추가
            </Button>
          )}
        </div>
        {body}
        {/* 표 아래에 둔다. 위에 끼우면 줄이 한꺼번에 내려가, 이어서 누른 자리에 다른 줄이 온다. */}
        {picked.length > 0 && !split && (
          <PickBar
            label="고른 직원 한꺼번에 바꾸기"
            count={picked.length}
            unit="명"
            message={stopped}
            disabled={busy}
            onClear={() => {
              clearPicks();
              focusRow(lastRow.current);
            }}
          >
            <select aria-label="바꿀 역할" className={smallSelectClass} value={bulkRole} disabled={busy} onChange={(e) => setBulkRole(e.target.value as Role)}>
              <option value="staff">{ROLE_LABEL.staff}</option>
              <option value="manager">{ROLE_LABEL.manager}</option>
            </select>
            <Button size="sm" disabled={busy} onClick={applyRole}>
              역할 적용
            </Button>
            <Button size="sm" disabled={busy} onClick={() => changeStatus(picked, "active", true)}>
              사용 재개
            </Button>
            <Button size="sm" variant="danger-soft" disabled={busy} onClick={() => changeStatus(picked, "disabled", true)}>
              사용 중지
            </Button>
          </PickBar>
        )}
      </SplitView>
      {ask && (
        <ConfirmDialog
          open={askOpen}
          // 「본인 빼고 하기」로 처리하는 동안에도 다른 처리처럼 닫히지 않는다.
          onOpenChange={(o) => !skipping && setAskOpen(o)}
          wide={!!ask.withoutMe}
          title={ask.title}
          description={<span className="keep-lines">{ask.description}</span>}
          confirmLabel={ask.confirmLabel}
          destructive={ask.destructive}
          initialFocus={ask.destructive ? "cancel" : "confirm"}
          extra={
            ask.withoutMe && (
              <Button
                pending={skipping}
                disabled={busy && !skipping}
                onClick={() => {
                  setSkipping(true);
                  void ask.withoutMe!().then(() => {
                    setSkipping(false);
                    setAskOpen(false);
                  });
                }}
              >
                본인 빼고 하기
              </Button>
            )
          }
          onConfirm={ask.run}
          confirmDisabled={skipping}
          restoreFocus={() => back.current()}
        >
          {ask.names && (
            <p tabIndex={0} aria-label="고른 직원" className="max-h-24 overflow-y-auto text-[14.5px] font-bold break-words text-ink">
              {ask.names.join(", ")}
            </p>
          )}
          {ask.warn && (
            <div className="not-first:mt-3">
              <WarnBox>{ask.warn}</WarnBox>
            </div>
          )}
        </ConfirmDialog>
      )}
      {pinOf && <TempPinDialog user={pinOf} name={nameOf(pinOf)} open={pinOpen} onOpenChange={setPinOpen} onDone={() => refreshAdmin(qc)} restoreFocus={() => back.current()} />}
      <GivenPinDialog given={given} onClosed={() => (setGiven(null), userPanelStart()?.focus())} />
    </>
  );
}
