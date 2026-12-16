import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { ApiError } from "../../api/client";
import { policiesKey, policyBoardKey, savePolicies, usePolicyBoard, type PolicyBoard } from "../../api/products";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Tag } from "../../components/Tag";
import { toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import type { CategoryPolicy } from "../../lib/points";
import { inputClass } from "../provision/Field";

type Mode = CategoryPolicy["mode"];
interface Row {
  mode: Mode;
  limit: string;
  active: boolean;
}
/** 고친 분류만 담는다. "removed"는 저장할 때 정책을 뺀다. */
type Draft = Row | "removed";

const LIMIT_MAX = 999;
const MODES: { value: Mode; label: string }[] = [
  { value: "category", label: "분류당" },
  { value: "price", label: "점수당" },
];

const baseRow = (c: PolicyBoard["categories"][number]): Row | null =>
  c.policy ? { mode: c.policy.mode, limit: String(c.policy.limit), active: c.policy.active } : null;
const sameRow = (a: Row | null, b: Row | null) => (a === null || b === null ? a === b : a.mode === b.mode && a.limit === b.limit && a.active === b.active);
const limitError = (r: Row) => {
  const n = Number(r.limit);
  return Number.isInteger(n) && n >= 1 && n <= LIMIT_MAX ? null : `1부터 ${LIMIT_MAX}까지`;
};

/**
 * 분류마다 한 번에 줄 수 있는 개수. 예전 앱처럼 사무직도 고칠 수 있고, 누가 바꿨는지 기록이 남는다.
 * 고친 내용은 저장을 누를 때 한꺼번에 반영한다.
 */
export function PoliciesTab() {
  const qc = useQueryClient();
  const board = usePolicyBoard();
  const [edits, setEdits] = useState<Map<string, Draft>>(new Map());
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ kind: "stale" } | { kind: "error"; message: string } | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const confirmedLeave = useRef(false);
  // 저장·버리기로 고정 줄이 사라지면 초점을 둘 곳.
  const introRef = useRef<HTMLParagraphElement>(null);
  const [discarded, setDiscarded] = useState(false);
  // 고치기 시작할 때의 판. 그사이 다른 자리에서 바꿔 판이 새로 오면, 고친 내용으로 덮지 않고 다시 불러오게 한다.
  const [editVersion, setEditVersion] = useState<string | null>(null);
  useEffect(() => {
    if (edits.size === 0) setEditVersion(null);
  }, [edits]);

  const categories = board.data?.categories ?? [];
  // 판을 다시 받아 없어진 분류의 고친 내용은 센다고 치지 않는다.
  const changed = [...edits].filter(([cat, d]) => {
    const c = categories.find((x) => x.category === cat);
    if (!c) return false;
    return d === "removed" ? c.policy !== null : !sameRow(d, baseRow(c));
  });
  const dirty = changed.length > 0;
  const outdated = dirty && editVersion !== null && board.data !== undefined && board.data.version !== editVersion;
  const invalid = categories.some((c) => {
    const d = edits.get(c.category);
    return d && d !== "removed" && d.active && limitError(d) !== null;
  });

  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => dirty && (a.pathname !== b.pathname || a.search !== b.search));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function edit(category: string, patch: Partial<Row>) {
    if (pending) return;
    const c = categories.find((x) => x.category === category);
    if (!c) return;
    setEditVersion((v) => v ?? board.data?.version ?? null);
    setEdits((m) => {
      const next = new Map(m);
      const cur = m.get(category);
      const from: Row = cur && cur !== "removed" ? cur : (baseRow(c) ?? { mode: "category", limit: "1", active: false });
      const row = { ...from, ...patch };
      if (sameRow(row, baseRow(c))) next.delete(category);
      else next.set(category, row);
      return next;
    });
    setProblem((p) => (p?.kind === "error" ? null : p));
  }

  // 빼기 전에 고치던 내용. 되돌리면 이 내용으로 돌아간다.
  const beforeRemove = useRef(new Map<string, Row>());

  function remove(category: string, removed: boolean) {
    if (pending) return;
    setEditVersion((v) => v ?? board.data?.version ?? null);
    const cur = edits.get(category);
    const c = categories.find((x) => x.category === category);
    let back: Row | undefined;
    if (removed) {
      if (cur && cur !== "removed") beforeRemove.current.set(category, cur);
      else beforeRemove.current.delete(category);
    } else {
      back = beforeRemove.current.get(category);
      beforeRemove.current.delete(category);
      if (back && c && sameRow(back, baseRow(c))) back = undefined;
    }
    setEdits((m) => {
      const next = new Map(m);
      if (removed) next.set(category, "removed");
      else if (back) next.set(category, back);
      else next.delete(category);
      return next;
    });
  }

  async function save() {
    if (pending || !board.data || !dirty) return;
    if (outdated) {
      setProblem({ kind: "stale" });
      return;
    }
    if (invalid) {
      setShowErrors(true);
      document.querySelector<HTMLInputElement>('[data-policy-limit][aria-invalid="true"]')?.focus();
      return;
    }
    const policies: CategoryPolicy[] = [];
    for (const c of categories) {
      const d = edits.get(c.category);
      if (d === "removed") continue;
      const row = d ?? baseRow(c);
      if (!row) continue;
      // 끈 정책은 한도가 잘못돼 있어도 막지 않는다(있던 값이나 1로 둔다).
      const limit = limitError(row) === null ? Number(row.limit) : (c.policy?.limit ?? 1);
      policies.push({ category: c.category, mode: row.mode, limit, active: row.active });
    }
    setPending(true);
    setProblem(null);
    try {
      const next = await savePolicies(editVersion ?? board.data.version, policies);
      qc.setQueryData(policyBoardKey, next);
      setEdits(new Map());
      setShowErrors(false);
      // 제공 화면의 정책 목록도 새로 받는다.
      void qc.invalidateQueries({ queryKey: policiesKey, exact: true });
      toastSuccess("분류 정책을 저장했어요.");
      // 저장 버튼이 있던 고정 줄이 사라지므로 설명 글로 옮긴다.
      introRef.current?.focus();
    } catch (err) {
      if (err instanceof ApiError && err.code === "STALE") setProblem({ kind: "stale" });
      else if (err instanceof ApiError && err.code === "NO_CHANGES") {
        setEdits(new Map());
        toastSuccess("바뀐 내용이 없어요.");
      } else setProblem({ kind: "error", message: err instanceof ApiError ? err.message : "저장하지 못했어요. 잠시 뒤 다시 시도하세요." });
    } finally {
      setPending(false);
    }
  }

  async function reload() {
    setProblem(null);
    setEdits(new Map());
    setShowErrors(false);
    await board.refetch();
  }

  if (board.isPending) {
    return (
      <p role="status" className="py-10 text-center text-ink-soft">
        불러오는 중…
      </p>
    );
  }
  if (board.isError) {
    return (
      <div role="alert" className="rounded-panel border border-line bg-paper px-6 py-10 text-center">
        <p className="font-semibold">분류 정책을 불러오지 못했어요.</p>
        <Button className="mt-4" onClick={() => void board.refetch()}>
          다시 불러오기
        </Button>
      </div>
    );
  }

  return (
    <>
      <p ref={introRef} tabIndex={-1} className="mb-4 max-w-3xl text-ink-soft outline-none">
        켜 둔 분류는 한 번 제공할 때 한도를 넘기면 제공 화면에서 알려 줘요. <b className="font-semibold text-ink">분류당</b>은 그 분류를 모두 합쳐서,{" "}
        <b className="font-semibold text-ink">점수당</b>은 그 분류에서 점수가 같은 상품끼리 세요.
      </p>

      {categories.length === 0 ? (
        <p className="rounded-panel border border-line bg-paper px-6 py-10 text-center text-ink-soft">
          분류가 있는 상품이 아직 없어요. 상품에 분류를 적으면 여기에 보여요.
        </p>
      ) : (
        // 아래 고정 줄이 맨 아래 줄의 칸을 가리지 않게, 칸으로 옮겨 갈 때 그만큼 띄운다.
        <div className="overflow-x-auto rounded-panel border border-line bg-paper [&_button]:scroll-mb-28 [&_input]:scroll-mb-28">
          <table className="w-full border-collapse text-[15px]" aria-label="분류 정책">
            <thead className="bg-husk text-sm">
              <tr>
                <th scope="col" className="px-4 py-2.5 text-left font-semibold text-ink-soft">
                  분류
                </th>
                <th scope="col" className="px-3 py-2.5 text-right font-semibold text-ink-soft">
                  상품
                </th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold text-ink-soft">
                  사용
                </th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold text-ink-soft">
                  세는 방법
                </th>
                <th scope="col" className="px-3 py-2.5 text-left font-semibold text-ink-soft">
                  한 번에
                </th>
                <th scope="col" className="px-3 py-2.5">
                  <span className="sr-only">빼기</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => {
                const d = edits.get(c.category);
                const removed = d === "removed";
                const row: Row = d && d !== "removed" ? d : (baseRow(c) ?? { mode: "category", limit: "1", active: false });
                const isChanged = changed.some(([cat]) => cat === c.category);
                const err = showErrors && row.active && !removed ? limitError(row) : null;
                const id = `policy-${encodeURIComponent(c.category)}`;
                return (
                  <tr key={c.category} className={cn("border-t border-line", isChanged && "bg-leaf-soft/40", removed && "text-ink-faint")}>
                    <th scope="row" className="px-4 py-2.5 text-left font-semibold">
                      <span className={cn("inline-flex flex-wrap items-center gap-2 break-all", removed && "line-through")}>
                        {c.category}
                        {c.products === 0 && !removed && <Tag tone="grain">상품 없음</Tag>}
                      </span>
                    </th>
                    <td className="num px-3 py-2.5 text-right text-ink-soft">{formatCount(c.products)}</td>
                    {removed ? (
                      <td colSpan={3} className="px-3 py-2.5 text-sm">
                        저장하면 이 정책을 빼요.
                      </td>
                    ) : (
                      <>
                        <td className="px-3 py-2.5">
                          <label className="inline-flex cursor-pointer items-center gap-2 select-none">
                            <input
                              type="checkbox"
                              role="switch"
                              aria-label={`${c.category} 정책 사용`}
                              checked={row.active}
                              onChange={(e) => edit(c.category, { active: e.target.checked })}
                              className="peer sr-only"
                            />
                            <span
                              aria-hidden
                              className={cn(
                                "relative h-6 w-10 rounded-full transition-[background-color] duration-150 ease-out peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-leaf",
                                "after:absolute after:top-0.5 after:left-0.5 after:size-5 after:rounded-full after:bg-white after:shadow-sm after:transition-transform after:duration-150 after:ease-out",
                                row.active ? "bg-leaf after:translate-x-4" : "bg-ink-faint",
                              )}
                            />
                            <span className="text-sm font-semibold">{row.active ? "켬" : "끔"}</span>
                          </label>
                        </td>
                        <td className="px-3 py-2.5">
                          <div role="radiogroup" aria-label={`${c.category} 세는 방법`} className="inline-flex rounded-ctl border border-line bg-paper p-0.5">
                            {MODES.map((m) => (
                              <label
                                key={m.value}
                                className={cn(
                                  "relative flex h-8 items-center rounded-[4px] px-3 text-sm font-semibold select-none",
                                  "transition-[background-color,color] duration-150 ease-out has-focus-visible:outline-2 has-focus-visible:outline-offset-1 has-focus-visible:outline-leaf",
                                  !row.active ? "cursor-default opacity-55" : "cursor-pointer",
                                  row.mode === m.value ? "bg-leaf text-white" : row.active ? "text-ink-soft hover:bg-husk hover:text-ink" : "text-ink-soft",
                                )}
                              >
                                <input
                                  type="radio"
                                  name={`${id}-mode`}
                                  value={m.value}
                                  checked={row.mode === m.value}
                                  disabled={!row.active}
                                  onChange={() => edit(c.category, { mode: m.value })}
                                  className="sr-only"
                                />
                                {m.label}
                              </label>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <input
                              data-policy-limit
                              inputMode="numeric"
                              autoComplete="off"
                              aria-label={`${c.category} 한 번에 줄 수 있는 개수`}
                              aria-invalid={!!err || undefined}
                              aria-describedby={err ? `${id}-error` : undefined}
                              disabled={!row.active}
                              value={row.limit}
                              onChange={(e) => edit(c.category, { limit: e.target.value.replace(/\D/g, "").slice(0, 3) })}
                              className={inputClass(!!err, "num h-9 w-16 text-right disabled:opacity-55")}
                            />
                            <span className={cn("text-sm whitespace-nowrap", !row.active && "opacity-55")}>개까지</span>
                          </div>
                          {err && (
                            <p id={`${id}-error`} className="mt-1 text-sm font-medium text-danger">
                              {err}
                            </p>
                          )}
                        </td>
                      </>
                    )}
                    <td className="px-3 py-2.5 text-right">
                      {removed ? (
                        <Button size="sm" variant="ghost" onClick={() => remove(c.category, false)}>
                          되돌리기
                        </Button>
                      ) : (
                        c.products === 0 &&
                        c.policy !== null && (
                          <Button size="sm" variant="ghost" onClick={() => remove(c.category, true)} aria-label={`${c.category} 정책 빼기`}>
                            빼기
                          </Button>
                        )
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {(dirty || problem) && (
        <div className="sticky bottom-0 z-10 -mx-5 mt-6 border-t border-line bg-rice px-5 pt-3 pb-4 md:-mx-10 md:px-10">
          <div role="alert" className="empty:hidden mb-3">
            {(problem?.kind === "stale" || outdated) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-ctl bg-danger-soft px-4 py-3 text-danger-strong">
                <p className="font-semibold">다른 자리에서 분류 정책을 먼저 바꿨어요. 새로 불러온 뒤 다시 고쳐 주세요. 지금 고친 내용은 사라져요.</p>
                <Button size="sm" onClick={() => void reload()}>
                  새로 불러오기
                </Button>
              </div>
            )}
            {problem?.kind === "error" && <p className="rounded-ctl bg-danger-soft px-3 py-2 font-medium text-danger-strong">{problem.message}</p>}
          </div>
          {dirty && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-semibold">
                고친 분류 <span className="num">{formatCount(changed.length)}</span>개
                {showErrors && invalid && <span className="ml-2 text-sm font-medium text-danger">한도를 1부터 {LIMIT_MAX}까지 적어 주세요.</span>}
              </p>
              <div className="flex gap-2">
                <Button onClick={() => setConfirmCancel(true)} disabled={pending}>
                  고친 내용 버리기
                </Button>
                <Button variant="primary" pending={pending} onClick={() => void save()}>
                  저장
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={confirmCancel || blocker.state === "blocked"}
        onOpenChange={(o) => {
          if (o) return;
          setConfirmCancel(false);
          if (!confirmedLeave.current && blocker.state === "blocked") blocker.reset();
          confirmedLeave.current = false;
        }}
        title="고친 분류 정책을 버릴까요?"
        description="저장하지 않은 내용은 사라져요."
        confirmLabel={blocker.state === "blocked" ? "버리고 이동" : "버리기"}
        cancelLabel="계속 고치기"
        destructive
        onConfirm={() => {
          confirmedLeave.current = true;
          setEdits(new Map());
          setShowErrors(false);
          setProblem(null);
          if (blocker.state === "blocked") blocker.proceed();
          else setDiscarded(true);
        }}
        restoreFocus={
          discarded
            ? () => {
                setDiscarded(false);
                introRef.current?.focus();
              }
            : undefined
        }
      />
    </>
  );
}
