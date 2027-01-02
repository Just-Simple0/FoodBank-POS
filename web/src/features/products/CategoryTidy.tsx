import { useState } from "react";
import type { PolicyBoard, PolicyRule } from "../../api/products";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Field, inputClass } from "../../components/Field";
import { Segmented } from "../../components/Segmented";
import { Tag } from "../../components/Tag";
import { alikeGroups, tidyCategory } from "../../lib/category";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { josa } from "../../lib/josa";

type Row = PolicyBoard["categories"][number];

/** 띄어쓰기만 다른 이름을 알아보게 빈칸을 ␣로 그린다. */
function Spaced({ name }: { name: string }) {
  return /\s/.test(name) ? (
    <>
      <span aria-hidden>{name.replace(/\s/g, "␣")}</span>
      <span className="sr-only">{name}</span>
    </>
  ) : (
    name
  );
}

/** 「다른 분류예요」로 숨긴 묶음. 옆 줄·글자 크기처럼 이 브라우저에만 둔다. 묶음에 새 이름이 더해지면 다시 보인다. */
const HIDDEN_KEY = "fbpos.categoryApart";
const HIDDEN_MAX = 100;
const groupKey = (names: readonly string[]) => JSON.stringify([...names].sort());

function readHidden(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** 정리할 분류: 비슷한 이름끼리 모은 묶음과, 상품이 없는 분류. */
export function useTidy(rows: readonly Row[]) {
  const [hidden, setHidden] = useState(readHidden);
  // 모두 상품이 없으면 합칠 것이 아니라 뺄 것이라 묶지 않는다.
  const groups = alikeGroups(
    rows.map((c) => c.category),
    (name) => rows.some((c) => c.category === name && c.products > 0),
  )
    .map((names) => names.map((n) => rows.find((c) => c.category === n)!))
    .filter((g) => !hidden.includes(groupKey(g.map((c) => c.category))));
  // 한도는 '라면'에 걸려 있는데 상품은 모두 '라 면'일 수 있다. 묶음에 든 분류는 빼지 말고 합치게 한다.
  const empty = rows.filter((c) => c.products === 0 && !groups.some((g) => g.includes(c)));
  function hide(group: readonly Row[]) {
    const next = [...hidden, groupKey(group.map((c) => c.category))].slice(-HIDDEN_MAX);
    setHidden(next);
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      // 저장이 막힌 브라우저에서도 이번 화면에서는 숨긴다.
    }
  }
  return { groups, empty, hide };
}

/** 분류 정책 맨 위의 「정리할 분류」(#113). 책임자에게, 정리할 것이 있을 때만 보인다. */
export function TidyCard({
  tidy: { groups, empty, hide },
  blocked,
  onMerge,
  onClear,
  onHidden,
}: {
  tidy: ReturnType<typeof useTidy>;
  /** 저장하지 않은 내용이 있어 지금은 누를 수 없다. */
  blocked: boolean;
  onMerge: (names: string[]) => void;
  onClear: () => void;
  /** 누른 단추가 사라진다. 초점을 둘 곳은 부르는 쪽이 정한다. */
  onHidden: () => void;
}) {
  if (groups.length + empty.length === 0) return null;
  const line = "flex flex-wrap items-center gap-2 rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14px]";
  return (
    <section aria-label="정리할 분류" className="flex max-h-[40vh] shrink-0 flex-col gap-2.5 overflow-y-auto rounded-panel bg-surface px-5 py-4 shadow-card">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-[16px] font-extrabold text-forest">정리할 분류</h2>
        {blocked && <span className="text-[13.5px] text-mut">고친 내용을 저장하거나 버린 뒤에 정리할 수 있어요.</span>}
      </div>
      {groups.map((g) => {
        const names = g.map((c) => c.category);
        return (
          <div key={groupKey(names)} className={line}>
            {g.map((c) => (
              <span key={c.category} className="num inline-flex max-w-full items-center gap-1.5 rounded-key bg-surface px-2 py-1 font-bold shadow-[inset_0_0_0_1px_var(--line)]">
                <span className="truncate">
                  <Spaced name={c.category} />
                </span>
                <span className="font-medium whitespace-nowrap text-mut">{formatCount(c.products)}개</span>
              </span>
            ))}
            <span className="ml-auto flex gap-1.5">
              <Button
                size="sm"
                variant="quiet"
                aria-label={`${names.join(", ")} 다른 분류예요`}
                onClick={() => {
                  hide(g);
                  onHidden();
                }}
              >
                다른 분류예요
              </Button>
              <Button size="sm" disabled={blocked} aria-label={`${names.join(", ")} 합치기`} onClick={() => onMerge(names)}>
                합치기
              </Button>
            </span>
          </div>
        );
      })}
      {empty.length > 0 && (
        <div className={line}>
          <Tag tone="yellow">상품 없음</Tag>
          <span className="min-w-0 break-words">
            {empty.map((c, i) => (
              <span key={c.category}>
                {i > 0 && ", "}
                <Spaced name={c.category} />
              </span>
            ))}
          </span>
          <Button size="sm" disabled={blocked} className="ml-auto" onClick={onClear}>
            {empty.length === 1 ? "빼기" : `${formatCount(empty.length)}개 모두 빼기`}
          </Button>
        </div>
      )}
    </section>
  );
}

const ruleKey = (p: PolicyRule | null) => (p ? `${p.mode}:${p.limit}:${p.active}` : "none");
function ruleLabel(p: PolicyRule | null): string {
  if (!p) return "한도 없음";
  const limit = `${p.mode === "price" ? "점수당" : "분류당"} ${formatCount(p.limit)}개`;
  return p.active ? `${limit}까지` : `꺼 둠(${limit})`;
}

const NAME_MAX = 30;

/**
 * 합치기·이름 바꾸기 창. 새 이름이 이미 있는 분류면 그 분류까지 합치는 것이라고 알리고, 그 분류의 한도도 함께 고르게 한다.
 * board는 창을 열 때의 판이다. 그사이 바뀌었으면 서버가 막는다.
 */
export function MergeDialog({
  from,
  board,
  onClose,
  onConfirm,
  restoreFocus,
}: {
  from: readonly string[];
  board: PolicyBoard;
  onClose: () => void;
  onConfirm: (rows: Row[], to: string, policy: PolicyRule | null) => Promise<unknown>;
  restoreFocus: () => void;
}) {
  const picked = board.categories.filter((c) => from.includes(c.category));
  const [name, setName] = useState(() => tidyCategory([...picked].sort((a, b) => b.products - a.products)[0]!.category));
  const [rule, setRule] = useState<string | null>(null);

  const to = tidyCategory(name);
  const there = board.categories.find((c) => c.category === to && !from.includes(to));
  const rows = there ? [...picked, there] : picked;
  const merging = rows.length > 1;
  const rules = [...new Map(rows.map((c) => [ruleKey(c.policy), c.policy])).entries()];
  const chosen = rules.length === 1 ? rules[0] : rules.find(([k]) => k === rule);
  const moved = rows.reduce((n, c) => n + (c.category === to ? 0 : c.products), 0);
  const tooLong = to.length > NAME_MAX;
  const quick = [...new Set(picked.map((c) => tidyCategory(c.category)))];

  return (
    <ConfirmDialog
      open
      wide
      submitKey
      initialFocus="content"
      onOpenChange={(o) => !o && onClose()}
      title={merging ? `${formatCount(rows.length)}개 분류를 하나로 합칠까요?` : "분류 이름을 바꿀까요?"}
      description={`${moved ? `상품 ${formatCount(moved)}개의 분류가 바뀌어요.` : "분류가 바뀌는 상품은 없어요."} 이미 끝난 제공 기록의 분류 이름은 그대로예요.`}
      confirmLabel={merging ? "합치기" : "이름 바꾸기"}
      confirmDisabled={!to || tooLong || !chosen || (!merging && to === from[0])}
      restoreFocus={restoreFocus}
      onConfirm={() => onConfirm(rows, to, chosen![1])}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <Field id="merge-to" label={from.length > 1 ? "남길 이름" : "새 이름"} error={tooLong ? `분류는 ${NAME_MAX}자까지예요.` : undefined}>
            <input
              id="merge-to"
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={tooLong || undefined}
              aria-describedby={cn(tooLong && "merge-to-error", there && "merge-to-there") || undefined}
              className={inputClass(tooLong)}
            />
          </Field>
          {quick.length > 1 && (
            <span className="flex flex-wrap gap-1.5">
              {quick.map((q) => (
                <Button key={q} size="sm" aria-pressed={q === to} onClick={() => setName(q)}>
                  <Spaced name={q} />
                </Button>
              ))}
            </span>
          )}
          <p id="merge-to-there" role="status" className="text-[13px] font-semibold text-warn empty:hidden">
            {there && `${josa(`‘${to}’`, "은/는")} 이미 있는 분류예요. 그 분류까지 하나로 합쳐져요.`}
          </p>
        </div>
        {rules.length > 1 && (
          <Segmented
            label="쓸 한도"
            full={rules.length <= 4}
            className={cn(rules.length > 4 && "[&>div]:flex-wrap")}
            value={chosen?.[0] ?? null}
            options={rules.map(([k, p]) => ({ value: k, label: ruleLabel(p) }))}
            onChange={setRule}
          />
        )}
      </div>
    </ConfirmDialog>
  );
}
