import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { approveUser, refreshAdmin, unlockPin, updateUser, useCounters, useUsers, type AdminUser, type CounterSet } from "../../api/admin";
import { ROLE_LABEL, meKey, type Role } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { Tag } from "../../components/Tag";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatCount, formatDateTime } from "../../lib/format";
import { inputClass } from "../provision/Field";
import { AuditLogSection } from "./AuditLogSection";
import { DevicesDialog } from "./DevicesDialog";
import { AddMainPcUserDialog, TempPinDialog } from "./PinDialogs";
import { USER_STATUS_LABEL } from "./labels";
import { LoadError, runEach, selectClass, smallSelectClass, type Ask } from "./ui";

const nameOf = (u: AdminUser) => u.displayName?.trim() || u.login || "이름 없음";

/** 메인 PC에서 고를 때 쓰는 PIN의 상태. */
function PinTag({ u }: { u: AdminUser }) {
  if (u.pin.locked) return <Tag tone="danger">잠김</Tag>;
  if (u.pin.mustChange) return <Tag tone="grain">임시 PIN</Tag>;
  if (u.pin.set) return <Tag>있음</Tag>;
  return <span className="text-ink-faint">없음</span>;
}

function StatusTag({ u }: { u: AdminUser }) {
  if (u.status === "pending") return <Tag tone="grain">{USER_STATUS_LABEL.pending}</Tag>;
  if (u.status === "disabled") return <Tag tone="danger">{USER_STATUS_LABEL.disabled}</Tag>;
  return <Tag tone="leaf">{USER_STATUS_LABEL.active}</Tag>;
}

const COUNTERS: { key: keyof CounterSet; label: string }[] = [
  { key: "usersApproved", label: "계정 승인" },
  { key: "rolesChanged", label: "역할 변경" },
  { key: "usersDisabled", label: "사용 중지" },
  { key: "devicesRevoked", label: "기기 해제" },
];

/** 예전 앱의 '오늘 변동'·'최근 7일 변동'. */
function CounterCards() {
  const q = useCounters();
  return (
    <div className="mb-6 grid gap-3 sm:grid-cols-2">
      {(["today", "week"] as const).map((k) => (
        <section key={k} className="rounded-panel border border-line bg-paper px-5 py-4" aria-busy={q.isPending || undefined}>
          <h2 className="text-sm font-semibold text-ink-soft">{k === "today" ? "오늘 변동" : "최근 7일 변동"}</h2>
          <dl className="mt-2 grid grid-cols-4 gap-2">
            {COUNTERS.map((c) => (
              <div key={c.key}>
                <dt className="text-[13px] text-ink-soft">{c.label}</dt>
                <dd className="num text-xl font-bold">{q.data ? formatCount(q.data[k][c.key]) : "-"}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}

type RoleFilter = "" | Role;
type StatusFilter = "" | AdminUser["status"];

export function UsersTab() {
  const me = useActiveMe();
  const qc = useQueryClient();
  const users = useUsers();
  const [q, setQ] = useState("");
  const [role, setRole] = useState<RoleFilter>("");
  const [status, setStatus] = useState<StatusFilter>("");
  /** 표에서 고른 역할(저장 전). 승인 대기 계정은 승인할 역할. */
  const [roleDraft, setRoleDraft] = useState<Record<number, Role>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [bulkRole, setBulkRole] = useState<Role>("staff");
  /** 진행 중인 일. "3:role"처럼 계정과 종류를, 한꺼번에 하는 일은 "bulk:status"처럼. */
  const [busy, setBusy] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [devicesOf, setDevicesOf] = useState<AdminUser | null>(null);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const [pinOf, setPinOf] = useState<AdminUser | null>(null);
  const [pinOpen, setPinOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);

  const all = users.data;
  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (all ?? []).filter(
      (u) =>
        (!role || u.role === role) &&
        (!status || u.status === status) &&
        (!term || (u.login ?? "").toLowerCase().includes(term) || (u.displayName ?? "").toLowerCase().includes(term)),
    );
  }, [all, q, role, status]);
  // 고를 수 있는 것: 승인을 마친 계정 중 지금 보이는 것. 찾기 조건을 바꾸면 고른 것을 푼다.
  const selectable = shown.filter((u) => u.status !== "pending");
  const picked = selectable.filter((u) => selected.has(u.id));
  const allPicked = selectable.length > 0 && selectable.every((u) => selected.has(u.id));
  const filter = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setSelected(new Set());
  };

  const confirm = (a: Ask) => {
    setAsk(a);
    setAskOpen(true);
  };
  const focusSearch = () => document.getElementById("admin-user-q")?.focus();
  const selfWarning = "지금 쓰는 본인 계정이 들어 있어요. 본인의 관리 권한이 사라지면 이 화면을 더 쓸 수 없어요.";
  /** 본인 계정은 맨 뒤에 둔다. 앞 계정을 다 바꾼 뒤에 본인 권한이 바뀌게. */
  const selfLast = (list: AdminUser[]) => [...list.filter((u) => u.id !== me.user.id), ...list.filter((u) => u.id === me.user.id)];

  /** 일을 하고, 목록을 다시 받은 뒤에 버튼을 푼다(옛 값으로 한 번 더 누르지 않게). */
  async function act(key: string, targets: AdminUser[], fn: () => Promise<unknown>) {
    setBusy(key);
    try {
      await fn();
    } finally {
      await Promise.all([
        refreshAdmin(qc),
        targets.some((u) => u.id === me.user.id) ? qc.invalidateQueries({ queryKey: meKey, exact: true }) : null,
      ]);
      setBusy(null);
    }
  }

  function saveRole(u: AdminUser, next: Role) {
    const run = () =>
      act(`${u.id}:role`, [u], async () => {
        await updateUser(u.id, { role: next });
        setRoleDraft(({ [u.id]: _, ...rest }) => rest);
        toastSuccess(`${nameOf(u)}의 역할을 ${ROLE_LABEL[next]}으로 바꿨어요.`);
      });
    if (u.id === me.user.id && next !== "manager") {
      confirm({ title: "본인 역할 바꾸기", description: selfWarning, confirmLabel: "본인 역할 바꾸기", destructive: true, run });
    } else run().catch((err) => toastError(err));
  }

  function approve(u: AdminUser) {
    const r = roleDraft[u.id] ?? "staff";
    act(`${u.id}:approve`, [u], async () => {
      await approveUser(u.id, r);
      setRoleDraft(({ [u.id]: _, ...rest }) => rest);
      toastSuccess(`${nameOf(u)}을(를) ${ROLE_LABEL[r]}으로 승인했어요.`);
    }).catch((err) => toastError(err));
  }

  function changeStatus(list: AdminUser[], next: "active" | "disabled", bulk: boolean) {
    const verb = next === "disabled" ? "사용 중지" : "사용 재개";
    // 이미 그 상태인 계정은 건너뛴다.
    const targets = selfLast(list.filter((u) => u.status !== next));
    if (targets.length === 0) {
      toastInfo(`고른 계정은 모두 이미 ${USER_STATUS_LABEL[next]} 상태예요.`);
      return;
    }
    const self = next === "disabled" && targets.some((u) => u.id === me.user.id);
    const one = bulk ? null : targets[0]!;
    const count = `${formatCount(targets.length)}명`;
    const done = new Set<AdminUser>();
    confirm({
      title: one ? `${nameOf(one)} ${verb}${self ? " (본인)" : ""}` : `${count} ${verb}${self ? " (본인 포함)" : ""}`,
      description: self
        ? selfWarning
        : next === "disabled"
          ? "사용을 멈춘 계정은 기기가 등록돼 있어도 들어오지 못해요. 기록은 지우지 않고, 언제든 다시 재개할 수 있어요."
          : "다시 들어올 수 있게 해요.",
      confirmLabel: self ? "그래도 사용 중지" : verb,
      destructive: next === "disabled",
      restoreFocus: bulk ? focusSearch : undefined,
      run: () =>
        act(bulk ? "bulk:status" : `${one!.id}:status`, targets, async () => {
          const n = await runEach(targets, (u) => updateUser(u.id, { status: next }), nameOf, "명", done);
          toastSuccess(one ? `${nameOf(one)}을(를) ${verb}했어요.` : `${formatCount(n)}명을 ${verb}했어요.`);
          if (bulk) setSelected(new Set());
        }),
    });
  }

  function bulkRoleApply() {
    // 공용 계정은 사무직으로만 둔다(서버도 막음). 관리직으로 바꿀 때는 빼고, 뺀 것을 알린다.
    const changing = picked.filter((u) => u.role !== bulkRole);
    const skipped = bulkRole === "manager" ? changing.filter((u) => u.sharedAccount).length : 0;
    const targets = selfLast(changing.filter((u) => !(bulkRole === "manager" && u.sharedAccount)));
    if (skipped > 0) toastInfo(`공용 계정 ${formatCount(skipped)}개는 사무직으로만 둘 수 있어 뺐어요.`);
    if (targets.length === 0) {
      if (skipped === 0) toastInfo(`고른 계정은 모두 이미 ${ROLE_LABEL[bulkRole]}이에요.`);
      return;
    }
    const done = new Set<AdminUser>();
    const run = () =>
      act("bulk:role", targets, async () => {
        const n = await runEach(targets, (u) => updateUser(u.id, { role: bulkRole }), nameOf, "명", done);
        toastSuccess(`${formatCount(n)}명의 역할을 ${ROLE_LABEL[bulkRole]}으로 바꿨어요.`);
        setSelected(new Set());
      });
    // 예전 앱처럼 역할 일괄 변경은 바로 한다. 본인이 관리직에서 내려가는 경우만 묻는다.
    if (bulkRole === "staff" && targets.some((u) => u.id === me.user.id)) {
      confirm({
        title: `${formatCount(targets.length)}명 역할 변경 (본인 포함)`,
        description: selfWarning,
        confirmLabel: "본인 역할 바꾸기",
        destructive: true,
        restoreFocus: focusSearch,
        run,
      });
    } else
      run().catch((err) => {
        toastError(err);
        focusSearch();
      });
  }

  function unlock(u: AdminUser) {
    act(`${u.id}:unlock`, [u], async () => {
      await unlockPin(u.id);
      toastSuccess(`${nameOf(u)}의 PIN 잠금을 풀었어요.`);
    }).catch((err) => toastError(err));
  }

  const toggle = (id: number, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(id);
      else n.delete(id);
      return n;
    });

  const columns: ColumnDef<AdminUser>[] = [
    {
      id: "pick",
      enableSorting: false,
      meta: { className: "w-10" },
      header: () => (
        <input
          type="checkbox"
          aria-label="보이는 계정 모두 고르기"
          className="size-4 accent-leaf"
          checked={allPicked}
          disabled={selectable.length === 0}
          onChange={(e) => setSelected(e.target.checked ? new Set([...selected, ...selectable.map((u) => u.id)]) : new Set())}
        />
      ),
      cell: ({ row }) =>
        row.original.status === "pending" ? null : (
          <input
            type="checkbox"
            aria-label={`${nameOf(row.original)} 고르기`}
            className="size-4 accent-leaf"
            checked={selected.has(row.original.id)}
            onChange={(e) => toggle(row.original.id, e.target.checked)}
          />
        ),
    },
    {
      id: "name",
      header: "이름",
      accessorFn: (u) => nameOf(u),
      cell: ({ row }) => (
        <div className="min-w-0">
          <p className="truncate font-semibold">
            {nameOf(row.original)}
            {row.original.id === me.user.id && <span className="ml-1.5 text-[13px] font-medium text-ink-soft">(나)</span>}
            {row.original.sharedAccount && (
              <span className="ml-1.5 align-middle">
                <Tag tone="grain">공용 계정</Tag>
              </span>
            )}
          </p>
          {row.original.mainPcOnly ? (
            <p className="truncate text-[13px] text-ink-soft">메인 PC 전용</p>
          ) : (
            row.original.displayName && (
              <p translate="no" className="truncate text-[13px] text-ink-soft">
                {row.original.login}
              </p>
            )
          )}
        </div>
      ),
    },
    {
      id: "role",
      header: "역할",
      accessorFn: (u) => u.role,
      cell: ({ row }) => {
        const u = row.original;
        const draft = roleDraft[u.id] ?? (u.status === "pending" ? "staff" : u.role);
        return (
          <div className="flex items-center gap-1.5">
            <select
              aria-label={`${nameOf(u)} 역할`}
              className={smallSelectClass}
              value={draft}
              // 공용 계정은 사무직으로만 둔다(관리 기능은 메인 PC에서 고른 관리직에게 열림).
              disabled={busy !== null || u.sharedAccount}
              onChange={(e) => setRoleDraft((d) => ({ ...d, [u.id]: e.target.value as Role }))}
            >
              <option value="staff">{ROLE_LABEL.staff}</option>
              <option value="manager">{ROLE_LABEL.manager}</option>
            </select>
            {u.status === "pending" ? (
              <Button size="sm" variant="primary" pending={busy === `${u.id}:approve`} disabled={busy !== null && busy !== `${u.id}:approve`} onClick={() => approve(u)}>
                승인
              </Button>
            ) : (
              draft !== u.role && (
                <Button size="sm" variant="primary" pending={busy === `${u.id}:role`} disabled={busy !== null && busy !== `${u.id}:role`} onClick={() => saveRole(u, draft)}>
                  저장
                </Button>
              )
            )}
          </div>
        );
      },
    },
    { id: "status", header: "상태", accessorFn: (u) => u.status, cell: ({ row }) => <StatusTag u={row.original} /> },
    {
      id: "devices",
      header: "기기",
      accessorFn: (u) => u.activeDevices,
      meta: { align: "right" },
      cell: ({ row }) =>
        row.original.mainPcOnly ? (
          <span className="text-ink-faint">-</span>
        ) : (
        <Button
          size="sm"
          variant="ghost"
          aria-label={`${nameOf(row.original)} 기기 보기 (등록 ${row.original.activeDevices}대)`}
          onClick={() => {
            setDevicesOf(row.original);
            setDevicesOpen(true);
          }}
        >
          <span className="num">{row.original.activeDevices}대</span>
        </Button>
        ),
    },
    {
      id: "pin",
      header: "PIN",
      accessorFn: (u) => (u.pin.locked ? 3 : u.pin.mustChange ? 2 : u.pin.set ? 1 : 0),
      cell: ({ row }) => {
        const u = row.original;
        // 공용 계정은 직원으로 고르지 않으므로 PIN이 없다.
        if (u.sharedAccount) return <span className="text-ink-faint">-</span>;
        return (
          <div className="flex items-center gap-1.5">
            <PinTag u={u} />
            {u.status === "active" && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                aria-label={`${nameOf(u)}에게 임시 PIN 주기`}
                onClick={() => {
                  setPinOf(u);
                  setPinOpen(true);
                }}
              >
                임시 PIN
              </Button>
            )}
            {u.pin.locked && (
              <Button size="sm" variant="ghost" pending={busy === `${u.id}:unlock`} disabled={busy !== null && busy !== `${u.id}:unlock`} onClick={() => unlock(u)}>
                잠금 풀기
              </Button>
            )}
          </div>
        );
      },
    },
    {
      id: "lastSeen",
      header: "마지막 접속",
      accessorFn: (u) => u.lastSeenAt ?? "",
      cell: ({ row }) => <span className="num whitespace-nowrap">{formatDateTime(row.original.lastSeenAt)}</span>,
    },
    {
      id: "actions",
      enableSorting: false,
      header: () => <span className="sr-only">사용 중지·재개</span>,
      meta: { align: "right" },
      cell: ({ row }) => {
        const u = row.original;
        if (u.status === "pending") return null;
        const next = u.status === "active" ? "disabled" : "active";
        return (
          <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => changeStatus([u], next, false)}>
            {next === "disabled" ? "사용 중지" : "사용 재개"}
          </Button>
        );
      },
    },
  ];

  return (
    <>
      <CounterCards />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <label htmlFor="admin-user-q" className="sr-only">
            이름이나 로그인으로 찾기
          </label>
          <input
            id="admin-user-q"
            type="search"
            autoComplete="off"
            spellCheck={false}
            placeholder="이름이나 로그인으로 찾기…"
            value={q}
            onChange={(e) => filter(setQ)(e.target.value)}
            className={inputClass(false)}
          />
        </div>
        <label className="sr-only" htmlFor="admin-user-role">
          역할
        </label>
        <select id="admin-user-role" className={selectClass()} value={role} onChange={(e) => filter(setRole)(e.target.value as RoleFilter)}>
          <option value="">모든 역할</option>
          <option value="manager">{ROLE_LABEL.manager}</option>
          <option value="staff">{ROLE_LABEL.staff}</option>
        </select>
        <label className="sr-only" htmlFor="admin-user-status">
          상태
        </label>
        <select id="admin-user-status" className={selectClass()} value={status} onChange={(e) => filter(setStatus)(e.target.value as StatusFilter)}>
          <option value="">모든 상태</option>
          <option value="pending">{USER_STATUS_LABEL.pending}</option>
          <option value="active">{USER_STATUS_LABEL.active}</option>
          <option value="disabled">{USER_STATUS_LABEL.disabled}</option>
        </select>
        <Button onClick={() => setAddOpen(true)}>메인 PC 전용 직원 추가</Button>
      </div>

      {picked.length > 0 && (
        <div role="region" aria-label="고른 계정 한꺼번에 바꾸기" className="mb-3 flex flex-wrap items-center gap-2 rounded-panel border border-leaf/40 bg-leaf-soft/50 px-4 py-2.5">
          <p className="mr-auto font-semibold">
            <span className="num">{formatCount(picked.length)}</span>명 고름
          </p>
          <label htmlFor="admin-bulk-role" className="text-sm font-semibold">
            역할
          </label>
          <select id="admin-bulk-role" className={smallSelectClass} value={bulkRole} onChange={(e) => setBulkRole(e.target.value as Role)}>
            <option value="staff">{ROLE_LABEL.staff}</option>
            <option value="manager">{ROLE_LABEL.manager}</option>
          </select>
          <Button size="sm" pending={busy === "bulk:role"} disabled={busy !== null && busy !== "bulk:role"} onClick={bulkRoleApply}>
            역할 적용
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => changeStatus(picked, "disabled", true)}>
            사용 중지
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => changeStatus(picked, "active", true)}>
            사용 재개
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSelected(new Set());
              focusSearch();
            }}
          >
            고르기 풀기
          </Button>
        </div>
      )}

      {users.isError && !users.data ? (
        <LoadError what="계정 목록" onRetry={() => void users.refetch()} retrying={users.isFetching} />
      ) : (
      <DataTable
        label="계정 목록"
        columns={columns}
        data={shown}
        getRowId={(u) => String(u.id)}
        loading={users.isPending}
        refreshing={users.isFetching}
        pageResetKey={`${q}|${role}|${status}`}
        empty={all && all.length > 0 ? "조건에 맞는 계정이 없어요." : "아직 계정이 없어요."}
      />
      )}

      <AuditLogSection />

      {ask && (
        <ConfirmDialog
          open={askOpen}
          onOpenChange={setAskOpen}
          title={ask.title}
          description={ask.description}
          confirmLabel={ask.confirmLabel}
          destructive={ask.destructive}
          onConfirm={ask.run}
          restoreFocus={ask.restoreFocus}
        />
      )}
      {devicesOf && <DevicesDialog user={devicesOf} open={devicesOpen} onOpenChange={setDevicesOpen} />}
      {pinOf && <TempPinDialog user={pinOf} name={nameOf(pinOf)} open={pinOpen} onOpenChange={setPinOpen} onDone={() => refreshAdmin(qc)} />}
      <AddMainPcUserDialog open={addOpen} onOpenChange={setAddOpen} onDone={() => refreshAdmin(qc)} />
    </>
  );
}
