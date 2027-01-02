import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { mergeCategories, policiesKey, policyBoardKey, productsKey, savePolicies, usePolicyBoard, type PolicyBoard } from "../../api/products";
import { Button } from "../../components/Button";
import { CategoryTag } from "../../components/CategoryTag";
import { Checkbox, Switch } from "../../components/Check";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { EmptyState } from "../../components/EmptyState";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { Segmented } from "../../components/Segmented";
import { Tag } from "../../components/Tag";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { markSpaces, tidyCategory } from "../../lib/category";
import { josa } from "../../lib/josa";
import type { CategoryPolicy } from "../../lib/points";
import { inputClass } from "../../components/Field";
import { ErrorBox } from "../../components/ErrorBox";
import { MergeDialog, TidyCard, useTidy } from "./CategoryTidy";
import { StateCard } from "./StateCard";
import { usePageKeys } from "./usePageKeys";
import { useLeaveBlocker } from "../../lib/useLeaveBlocker";
import { useUnloadAsk } from "../../lib/useUnloadAsk";

type Mode = CategoryPolicy["mode"];
interface Row {
  mode: Mode;
  limit: string;
  active: boolean;
}
/** 고친 분류만 담는다. "removed"는 저장할 때 정책을 뺀다. */
type Draft = Row | "removed";

const LIMIT_MAX = 999;
const LIMIT_ERROR = `한도를 1부터 ${LIMIT_MAX}까지 적어 주세요.`;
const MODES: { value: Mode; label: string }[] = [
  { value: "category", label: "분류당" },
  { value: "price", label: "점수당" },
];

const baseRow = (c: PolicyBoard["categories"][number]): Row | null =>
  c.policy ? { mode: c.policy.mode, limit: String(c.policy.limit), active: c.policy.active } : null;
/** 정책이 없는 분류가 처음 보이는 모습. 켰다 다시 끄면 이것과 같아 고친 것이 아니다. */
const NO_POLICY: Row = { mode: "category", limit: "1", active: false };
const shownRow = (c: PolicyBoard["categories"][number]) => baseRow(c) ?? NO_POLICY;
const sameRow = (a: Row, b: Row) => a.mode === b.mode && a.limit === b.limit && a.active === b.active;
const limitError = (r: Row) => {
  const n = Number(r.limit);
  return r.limit !== "" && Number.isInteger(n) && n >= 1 && n <= LIMIT_MAX ? null : LIMIT_ERROR;
};

/**
 * 분류마다 한 번에 줄 수 있는 개수. 예전 앱처럼 담당자도 고칠 수 있고, 누가 바꿨는지 기록이 남는다.
 * 고친 내용은 저장을 누를 때 한꺼번에 반영한다. 책임자는 분류를 합치거나 이름을 바꿀 수도 있다(#113, CategoryTidy.tsx).
 */
export function PoliciesTab({ manager, onProducts }: { manager: boolean; onProducts: () => void }) {
  const qc = useQueryClient();
  const board = usePolicyBoard();
  const [edits, setEdits] = useState<Map<string, Draft>>(new Map());
  const [pending, setPending] = useState(false);
  /** 저장하려는데 다른 자리에서 먼저 바꿨다. */
  const [stale, setStale] = useState(false);
  const confirmedLeave = useRef(false);
  // 저장·버리기로 아래 저장 줄이 사라지면 초점을 둘 곳.
  const introRef = useRef<HTMLDivElement>(null);
  /** 마지막으로 초점이 있던 표의 칸. 버릴지 묻는 창에서 「계속 고치기」를 누르면 돌아간다. */
  const lastField = useRef<HTMLElement | null>(null);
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
    return d === "removed" ? c.policy !== null : !sameRow(d, shownRow(c));
  });
  const dirty = changed.length > 0;
  const outdated = dirty && editVersion !== null && board.data !== undefined && board.data.version !== editVersion;
  const invalid = categories.some((c) => {
    const d = edits.get(c.category);
    return d && d !== "removed" && d.active && limitError(d) !== null;
  });

  // ── 분류 정리(책임자) ──
  const tidy = useTidy(categories);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const picked = categories.filter((c) => ticked.has(c.category)).map((c) => c.category);
  /** 합치거나 이름을 바꿀 분류와, 창을 열 때의 판. */
  const [merge, setMerge] = useState<{ from: string[]; board: PolicyBoard } | null>(null);
  /** 한꺼번에 뺄 상품 없는 분류와, 창을 열 때의 판. */
  const [clearing, setClearing] = useState<{ names: string[]; board: PolicyBoard } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const seeOpener = () => (opener.current = document.activeElement as HTMLElement | null);
  /** 창을 연 단추로. 정리하고 나서 그 단추가 사라졌으면 설명 글로. */
  const backToOpener = () => (opener.current?.isConnected ? opener.current : introRef.current)?.focus();
  const unpick = () => {
    setTicked(new Set());
    introRef.current?.focus();
  };

  /** 정리하고 새 판을 그린다. 그사이 바뀌었으면 창을 닫고 새로 불러온다. */
  async function tidyUp(run: () => Promise<PolicyBoard>, done: string) {
    let next: PolicyBoard;
    try {
      next = await run();
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "STALE")) throw err;
      setTicked(new Set());
      toastInfo("그사이 분류가 바뀌어 새로 불러왔어요. 다시 골라 주세요.");
      void board.refetch();
      return;
    }
    qc.setQueryData(policyBoardKey, next);
    setTicked(new Set());
    void qc.invalidateQueries({ queryKey: policiesKey, exact: true });
    void qc.invalidateQueries({ queryKey: productsKey });
    toastSuccess(done);
  }

  const blocker = useLeaveBlocker(({ currentLocation: a, nextLocation: b }) => dirty && (a.pathname !== b.pathname || a.search !== b.search));
  useUnloadAsk(dirty);

  function edit(category: string, patch: Partial<Row>) {
    if (pending) return;
    const c = categories.find((x) => x.category === category);
    if (!c) return;
    setEditVersion((v) => v ?? board.data?.version ?? null);
    setEdits((m) => {
      const next = new Map(m);
      const cur = m.get(category);
      const from: Row = cur && cur !== "removed" ? cur : shownRow(c);
      const row = { ...from, ...patch };
      if (sameRow(row, shownRow(c))) next.delete(category);
      else next.set(category, row);
      return next;
    });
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
      if (back && c && sameRow(back, shownRow(c))) back = undefined;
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
      setStale(true);
      return;
    }
    if (invalid) {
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
    try {
      const next = await savePolicies(editVersion ?? board.data.version, policies);
      qc.setQueryData(policyBoardKey, next);
      setEdits(new Map());
      // 제공 화면의 정책 목록도 새로 받는다.
      void qc.invalidateQueries({ queryKey: policiesKey, exact: true });
      toastSuccess("분류 정책을 저장했어요.");
      // 저장 줄이 사라지므로 설명 글로 옮긴다.
      introRef.current?.focus();
    } catch (err) {
      if (err instanceof ApiError && err.code === "STALE") setStale(true);
      else if (err instanceof ApiError && err.code === "NO_CHANGES") {
        setEdits(new Map());
        toastInfo("바뀐 내용이 없어요.");
        introRef.current?.focus();
      } else toastError(err, "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      setPending(false);
    }
  }

  async function reload() {
    setStale(false);
    setEdits(new Map());
    introRef.current?.focus();
    await board.refetch();
  }

  // 저장 줄 안 단추라 눌린 곳이 분명해서 묻지 않는다.
  function discard() {
    if (pending) return;
    setStale(false);
    setEdits(new Map());
    introRef.current?.focus();
  }

  usePageKeys({ onSubmit: dirty ? () => void save() : undefined, onEscape: !dirty && picked.length > 0 ? unpick : undefined });

  const intro = (
    <div ref={introRef} tabIndex={-1} className="shrink-0 rounded-note outline-none">
      <Note>
        켜 둔 분류는 한 번 제공할 때 한도를 넘기면 창구에서 알려 줘요(막지는 않아요). <b className="font-bold">분류당</b>은 그 분류를 모두 합쳐서,{" "}
        <b className="font-bold">점수당</b>은 그 분류에서 점수가 같은 상품끼리 세요.
      </Note>
    </div>
  );

  if (board.isError && !board.data) {
    return (
      <>
        {intro}
        <StateCard>
          <ErrorBox title="분류 정책을 불러오지 못했어요" onRetry={() => void board.refetch()} retrying={board.isFetching} />
        </StateCard>
      </>
    );
  }
  if (board.data && categories.length === 0) {
    return (
      <>
        {intro}
        <StateCard>
          <EmptyState
            title="분류가 있는 상품이 아직 없어요"
            action={
              <Button size="sm" icon="left" onClick={onProducts}>
                상품 탭으로
              </Button>
            }
          >
            상품에 분류를 적으면 여기에 보여요.
          </EmptyState>
        </StateCard>
      </>
    );
  }

  const th = "h-[42px] px-4 text-[13px] font-bold whitespace-nowrap text-mut max-[1199px]:px-3";
  const td = "h-[54px] border-t border-line2 px-4 py-1.5 max-[1199px]:px-3";
  return (
    <>
      {manager && board.data && (
        <TidyCard
          tidy={tidy}
          blocked={dirty || pending}
          onMerge={(from) => {
            seeOpener();
            setMerge({ from, board: board.data });
          }}
          onClear={() => {
            seeOpener();
            setClearing({ names: tidy.empty.map((c) => c.category), board: board.data });
          }}
          onHidden={() => introRef.current?.focus()}
        />
      )}
      {intro}
      {(stale || outdated) && (
        <Note tone="yellow" role="alert" className="shrink-0">
          <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
            다른 자리에서 분류 정책을 먼저 바꿨어요. 새로 불러온 뒤 다시 고쳐 주세요. 지금 고친 내용은 사라져요.
            <Button size="sm" icon="refresh" autoFocus={stale} onClick={() => void reload()}>
              새로 불러오기
            </Button>
          </span>
        </Note>
      )}

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-surface shadow-card">
        <div className="min-h-0 flex-1 overflow-auto overscroll-contain [&_button]:scroll-mt-[54px] [&_input]:scroll-mt-[54px]" onFocus={(e) => (lastField.current = e.target)}>
          <table className="w-full border-collapse text-[14.5px]" aria-label={board.isPending ? "분류 정책 불러오는 중" : "분류 정책"} aria-busy={board.isPending || undefined}>
            <thead className="sticky top-0 z-10">
              <tr className="bg-surface2">
                {manager && (
                  <th scope="col" className={cn(th, "w-10 pr-0!")}>
                    <span className="sr-only">고르기</span>
                  </th>
                )}
                <th scope="col" className={cn(th, "text-left")}>
                  분류
                </th>
                <th scope="col" className={cn(th, "text-right")}>
                  상품
                </th>
                <th scope="col" className={cn(th, "text-left")}>
                  사용
                </th>
                <th scope="col" className={cn(th, "text-left")}>
                  세는 방법
                </th>
                <th scope="col" className={cn(th, "text-left")}>
                  한 번에
                </th>
                {/* 빼기를 누르면 생기는 글의 자리를 미리 잡아, 다른 칸과 누른 단추가 옆으로 움직이지 않게 한다. 좁은 창에서는 그 자리가 없어 흐려진 줄과 단추로만 알린다. */}
                <th scope="col" className={cn(th, "w-[110px] text-left min-[1280px]:w-[300px]")}>
                  <span className="sr-only">빼기</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {board.isPending &&
                Array.from({ length: 5 }, (_, i) => (
                  <tr key={i}>
                    <td colSpan={manager ? 7 : 6} className={td}>
                      <span className="block h-3 w-2/3 animate-pulse rounded-key bg-fillh" />
                    </td>
                  </tr>
                ))}
              {categories.map((c) => {
                const d = edits.get(c.category);
                const removed = d === "removed";
                // 뺄 줄은 고치던 값 그대로 흐리게 둔다.
                const row: Row = (d && d !== "removed" ? d : removed ? beforeRemove.current.get(c.category) : undefined) ?? shownRow(c);
                const isChanged = changed.some(([cat]) => cat === c.category);
                const err = row.active && !removed ? limitError(row) : null;
                const off = !row.active || removed;
                const dim = removed && "opacity-40";
                return (
                  <tr key={c.category} className={cn(isChanged || (manager && ticked.has(c.category)) ? "bg-mint2" : "hover:bg-off")}>
                    {manager && (
                      <td className={cn(td, "pr-0!")} title={dirty ? "고친 내용을 저장하거나 버린 뒤에 고를 수 있어요." : undefined}>
                        <Checkbox
                          aria-label={`${c.category === tidyCategory(c.category) ? c.category : `${tidyCategory(c.category)}(빈칸이 더 있는 이름)`} 고르기`}
                          checked={ticked.has(c.category)}
                          disabled={dirty || pending}
                          onChange={(e) => {
                            const next = new Set(ticked);
                            if (e.target.checked) next.add(c.category);
                            else next.delete(c.category);
                            setTicked(next);
                          }}
                        />
                      </td>
                    )}
                    <th scope="row" className={cn(td, "text-left font-normal", dim)}>
                      <CategoryTag name={markSpaces(c.category)} />
                    </th>
                    <td className={cn(td, "num text-right whitespace-nowrap", dim)}>
                      {c.products === 0 ? <Tag tone="yellow">상품 없음</Tag> : `${formatCount(c.products)}개`}
                    </td>
                    <td className={cn(td, dim)}>
                      <Switch checked={row.active} disabled={removed || pending} onChange={(on) => edit(c.category, { active: on })}>
                        <span className="sr-only">{c.category} 정책 사용</span>
                        <span aria-hidden className="text-[14px] font-semibold">
                          {row.active ? "켬" : "끔"}
                        </span>
                      </Switch>
                    </td>
                    <td className={cn(td, dim)}>
                      <Segmented
                        label={`${c.category} 세는 방법`}
                        hideLabel
                        value={row.mode}
                        options={MODES}
                        disabled={off}
                        onChange={(mode) => edit(c.category, { mode })}
                        className={cn(!row.active && "opacity-45")}
                      />
                    </td>
                    <td className={cn(td, dim)}>
                      <span className={cn("inline-flex items-center gap-2", !row.active && "opacity-45")}>
                        <input
                          data-policy-limit
                          inputMode="numeric"
                          autoComplete="off"
                          aria-label={`${c.category} 한 번에 줄 수 있는 개수`}
                          aria-invalid={!!err || undefined}
                          aria-describedby={err ? "policy-limit-error" : undefined}
                          disabled={off}
                          value={row.limit}
                          onChange={(e) => edit(c.category, { limit: e.target.value.replace(/\D/g, "").slice(0, 3) })}
                          className={inputClass(!!err, "num h-9.5 w-[84px]!")}
                        />
                        <span className="whitespace-nowrap">개까지</span>
                      </span>
                    </td>
                    <td className={td}>
                      {(removed || (c.products === 0 && c.policy !== null)) && (
                        <span className="flex flex-wrap items-center gap-x-2.5">
                          {/* 누른 뒤에도 같은 단추라 초점이 그대로 있다. */}
                          <Button
                            key="remove"
                            size="sm"
                            variant={removed ? "quiet" : "secondary"}
                            onClick={() => remove(c.category, !removed)}
                            aria-label={removed ? `${c.category} 정책 되돌리기` : `${c.category} 정책 빼기`}
                          >
                            {removed ? "되돌리기" : "빼기"}
                          </Button>
                          {removed && <span className="text-mut max-[1279px]:sr-only">저장하면 이 정책을 빼요.</span>}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {/* 고치면 이 줄이 저장 줄로, 고르면 정리 줄로 바뀐다. 단추가 들어갈 높이를 늘 두어, 고치기 시작해도 표가 줄거나 밀리지 않는다. */}
        <div className="flex min-h-[59px] shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line px-4 py-2 text-[13.5px] text-mut">
          {dirty ? (
            <>
              <p>
                <b className="text-[15px] font-bold text-forest">
                  고친 분류 <span className="num">{formatCount(changed.length)}</span>개
                </b>
                <span role="alert" className="ml-1.5 font-semibold text-red">
                  {invalid && (
                    <>
                      <span aria-hidden>· </span>
                      <span id="policy-limit-error">{LIMIT_ERROR}</span>
                    </>
                  )}
                </span>
              </p>
              <span className="flex gap-2">
                <Button onClick={discard} disabled={pending}>
                  고친 내용 버리기
                </Button>
                <Button variant="primary" keys={["Ctrl", "Enter"]} pending={pending} disabled={invalid} onClick={() => void save()}>
                  저장
                </Button>
              </span>
            </>
          ) : picked.length > 0 && board.data ? (
            <>
              <b role="status" className="text-[15px] font-bold text-forest">
                <span className="num">{formatCount(picked.length)}</span>개 고름
              </b>
              <span className="flex gap-2">
                <Button keys={["Esc"]} onClick={unpick}>
                  고르기 풀기
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    seeOpener();
                    setMerge({ from: picked, board: board.data });
                  }}
                >
                  {picked.length === 1 ? "이름 바꾸기" : "하나로 합치기"}
                </Button>
              </span>
            </>
          ) : (
            <>
              <span className="max-xl:hidden touch:hidden">
                <Kbd keys={["Tab"]} /> 다음 칸 · <Kbd keys={["Space"]} /> 켜고 끄기 · <Kbd keys={["←", "→"]} /> 세는 방법
              </span>
              {board.data && <span>분류 {formatCount(categories.length)}개</span>}
            </>
          )}
        </div>
      </div>

      {merge && (
        <MergeDialog
          from={merge.from}
          board={merge.board}
          onClose={() => setMerge(null)}
          restoreFocus={backToOpener}
          onConfirm={(rows, to, policy) =>
            tidyUp(
              () => mergeCategories({ version: merge.board.version, from: rows.map(({ category, products }) => ({ category, products })), to, policy }),
              rows.length > 1 ? `분류 ${formatCount(rows.length)}개를 ‘${to}’ 하나로 합쳤어요.` : `분류 이름을 ${josa(`‘${to}’`, "(으)로")} 바꿨어요.`,
            )
          }
        />
      )}
      <ConfirmDialog
        open={clearing !== null}
        onOpenChange={(o) => !o && setClearing(null)}
        title="상품이 없는 분류의 정책을 뺄까요?"
        description={`${clearing?.names.join(", ")} 정책이 사라져요. 뺀 정책은 되돌릴 수 없어요.`}
        confirmLabel="정책 빼기"
        destructive
        restoreFocus={backToOpener}
        onConfirm={() => {
          const { names, board } = clearing!;
          const rest = board.categories.flatMap((c) => (c.policy && !names.includes(c.category) ? [{ category: c.category, ...c.policy }] : []));
          return tidyUp(() => savePolicies(board.version, rest), `상품이 없는 분류 ${formatCount(names.length)}개의 정책을 뺐어요.`);
        }}
      />
      <ConfirmDialog
        open={blocker.state === "blocked"}
        onOpenChange={(o) => {
          if (o) return;
          if (!confirmedLeave.current && blocker.state === "blocked") blocker.reset();
          confirmedLeave.current = false;
        }}
        title="고친 분류 정책을 버릴까요?"
        description="저장하지 않은 내용은 사라져요."
        confirmLabel="버리고 이동"
        cancelLabel="계속 고치기"
        keepFirst
        restoreFocus={() => (lastField.current?.isConnected ? lastField.current : introRef.current)?.focus()}
        onConfirm={() => {
          confirmedLeave.current = true;
          setEdits(new Map());
          if (blocker.state === "blocked") blocker.proceed();
        }}
      />
    </>
  );
}
