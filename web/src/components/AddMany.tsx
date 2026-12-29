import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/cn";
import { countResults, type CheckResult, type Many } from "../lib/addMany";
import { formatCount } from "../lib/format";
import { josa } from "../lib/josa";
import { Button, IconButton } from "./Button";
import { EmptyState } from "./EmptyState";
import { Icon } from "./Icon";
import { Kbd } from "./Kbd";
import { MotionItem, MotionList } from "./Motion";
import { PanelBar, SidePanel } from "./SidePanel";
import { useChangeEffect } from "../lib/useChangeEffect";

/** 이어 쓰는 칸의 이름표 옆 꼬리표. */
export function KeptTag({ id }: { id?: string }) {
  return (
    <span id={id} className="rounded-key bg-line2 px-[7px] py-0.5 text-[11.5px] leading-snug font-bold text-mut">
      앞과 같게
    </span>
  );
}

const plainKey = (e: KeyboardEvent) => !(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.nativeEvent.isComposing);

/**
 * 적어 둔 줄(PRD-12·CUS-09): 아직 저장 전인 것을 적은 순서대로 알약으로. 누르면(Enter) 칸에 불러오고, ×나 Delete·Backspace로 바로 뺀다.
 * Tab으로는 한 번만 들어오고(처음엔 마지막에 적은 것) 안에서는 ←→로 옮긴다.
 */
export function JotTray<F extends object>({ many, asking, onLoad, onRemove }: { many: Many<F>; /** 불러올지 묻는 중인 것. */ asking?: number; onLoad: (key: number) => void; onRemove: (key: number) => void }) {
  const { jots, words, nameOf } = many;
  const [active, setActive] = useState<number | null>(null);
  const stop = jots.find((j) => j.key === active)?.key ?? jots.at(-1)?.key;
  const box = useRef<HTMLUListElement>(null);
  const place = jots.map((j) => j.key).join();
  const title = `적어 둔 ${formatCount(jots.length)}${words.unit}`;
  const move = (i: number) => {
    const j = jots[i];
    if (j) box.current?.querySelector<HTMLElement>(`[data-jot="${j.key}"]`)?.focus();
  };
  return (
    <div className="flex items-start gap-3 rounded-note bg-bg px-3.5 py-2.5">
      <b className="shrink-0 pt-[5px] text-[13.5px] text-forest" role="status">
        {title}
      </b>
      {/* 많이 쌓이면 세 줄까지만 보이고 안에서 넘긴다. 바깥 여백은 초점 테두리가 잘리지 않을 만큼. */}
      <ul ref={box} aria-label={title} className="relative -m-1 flex max-h-[108px] min-w-0 flex-1 flex-wrap gap-1.5 overflow-y-auto overscroll-contain p-1">
        <MotionList>
          {jots.map((j, i) => {
            const name = nameOf(j.form);
            const on = many.loaded?.key === j.key || asking === j.key;
            return (
              <MotionItem
                key={j.key}
                place={place}
                className={cn(
                  "group relative inline-flex max-w-full items-center rounded-[8px] bg-surface text-[13px] font-semibold has-[button:focus-visible]:outline-[2.5px] has-[button:focus-visible]:outline-offset-1 has-[button:focus-visible]:outline-pine",
                  on && "shadow-[0_0_0_2px_var(--pine)]",
                )}
              >
                <button
                  type="button"
                  data-jot={j.key}
                  tabIndex={j.key === stop ? 0 : -1}
                  aria-current={on || undefined}
                  aria-keyshortcuts="Enter Delete"
                  title={name}
                  onFocus={() => setActive(j.key)}
                  onClick={() => onLoad(j.key)}
                  onKeyDown={(e) => {
                    if (!plainKey(e)) return;
                    const to = e.key === "ArrowLeft" ? i - 1 : e.key === "ArrowRight" ? i + 1 : e.key === "Home" ? 0 : e.key === "End" ? jots.length - 1 : null;
                    if (to !== null) {
                      e.preventDefault();
                      move(to);
                    } else if (e.key === "Delete" || e.key === "Backspace") {
                      e.preventDefault();
                      if (!e.repeat) onRemove(j.key);
                    }
                  }}
                  className="flex h-7 touch:h-11 min-w-0 items-center gap-1.5 rounded-[8px] pr-7 touch:pr-11 pl-1 touch:pl-3 outline-none"
                >
                  <span className="num flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-mint px-1 text-[11px] font-extrabold text-pine">{i + 1}</span>
                  <span className="max-w-40 truncate">{name}</span>
                </button>
                {/* 마우스를 올리거나 초점이 갈 때만 보인다. 자리는 늘 있어 알약 폭이 바뀌지 않는다. 보이는 원보다 넓게(28px) 눌린다. 키보드로는 Delete. */}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`${name} 빼기`}
                  title="빼기"
                  onClick={() => onRemove(j.key)}
                  className="absolute top-1/2 right-1 touch:right-3 flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-line2 text-mut opacity-0 before:absolute before:-inset-1 touch:before:-inset-3 group-hover:opacity-100 group-has-[button:focus-visible]:opacity-100 hover:bg-line3 hover:text-forest focus-visible:opacity-100 pointer-coarse:opacity-100"
                >
                  <Icon name="x" size={12} />
                </button>
              </MotionItem>
            );
          })}
        </MotionList>
      </ul>
    </div>
  );
}

/** 알약을 불러오면 적던 것이 사라질 때 묻는 띠. */
export function LoadBar<F extends object>({ many, target, onLoad, onStay }: { many: Many<F>; target: F; onLoad: () => void; onStay: () => void }) {
  const { loaded, nameOf, currentName } = many;
  return (
    <PanelBar
      title={`${josa(`‘${nameOf(target)}’`, "을/를")} 불러올까요?`}
      items={[loaded ? `아래 칸에서 고치던 ‘${nameOf(loaded.form)}’ 내용이 사라져요.` : `아래 칸에 적던 ‘${currentName}’ 내용이 사라져요.`]}
    >
      <Button variant="danger-soft" onClick={onLoad}>
        지우고 불러오기
      </Button>
      <Button variant="primary" keys={["Esc"]} autoFocus onClick={onStay}>
        {loaded ? "계속 고치기" : "계속 적기"}
      </Button>
    </PanelBar>
  );
}

/** 점검 판의 한 줄. */
export interface CheckRow extends CheckResult {
  key: number;
  name: string;
  meta: ReactNode;
}

interface CheckPanelProps {
  title: string;
  unit: string;
  /** 줄에 붙는 말(aria): "점검할 상품". */
  listLabel: string;
  empty: string;
  rows: readonly CheckRow[];
  /** 등록된 것과 견주는 중(주 단추는 아직 막힌다). */
  checking: boolean;
  /** 견주지 못했을 때. */
  failed?: { onRetry: () => void; retrying: boolean };
  saving: boolean;
  /** 앞서 보낸 것이 저장됐는지 모른다. */
  unsure: boolean;
  /** 승인 요청으로 보낼 때(담당자의 고객). */
  request?: boolean;
  submitLabel: string;
  /** 초점을 옮겨 보여 줄 줄(저장이 막혔을 때). */
  attention: { key: number } | null;
  /** 「N번째 상품 고치기」. */
  editTitle: (n: number) => string;
  /** 펼친 줄의 칸. finish에 '고치기 끝'을 넣어 둔다(틀린 칸이 있으면 false). */
  editor: (key: number, finish: RefObject<(() => boolean) | null>) => ReactNode;
  onRemove: (key: number) => void;
  onBack: () => void;
  onCommit: () => void;
  onClose: () => void;
  /** 버릴지 묻는 띠와, 그때의 Esc. */
  bar?: ReactNode;
  onBarEscape: () => void;
}

/** 단추 자리가 같아 두 번 누른 것이 그대로 저장되지 않게, 점검을 연 뒤 이만큼은 저장을 받지 않는다. */
const ARM_MS = 400;

/**
 * 저장 전 점검(PRD-13·CUS-10): 추가 판과 같은 자리·같은 크기. 세는 줄과 단추 줄은 그대로 있고 목록만 넘긴다.
 * 줄은 ↑↓로 옮기고 Enter로 그 자리에서 펼쳐 고치고 Delete로 뺀다.
 */
export function CheckPanel(p: CheckPanelProps) {
  const { rows, unit, saving, unsure } = p;
  /** 저장하는 동안과, 저장됐는지 모르는 동안에는 줄을 바꾸지 않는다(결과부터 확인). */
  const locked = saving || unsure;
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(t);
  }, []);
  const finish = useRef<(() => boolean) | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);

  const editing = openKey !== null && rows.some((r) => r.key === openKey);
  const n = countResults(rows);
  // 저장됐는지 모르는 동안에는 앞서 보낸 것을 그대로 다시 보내 확인할 뿐이라, 늦게 온 견준 결과로 막지 않는다.
  const waiting = !armed || (p.checking && !unsure);
  const blocked = rows.length === 0 || editing || (!unsure && (n.error > 0 || !!p.failed));
  const firstError = rows.find((r) => r.state === "error");
  const stop = rows.find((r) => r.key === active)?.key ?? firstError?.key ?? rows[0]?.key;

  const rowEl = (key: number) => list.current?.querySelector<HTMLElement>(`[data-jot="${key}"]`);
  /**
   * 다음에 그려진 뒤 초점을 둘 곳. "auto"는 점검이 끝나기를 기다렸다가, 오류가 있으면 첫 오류 줄, 없으면 주 단추.
   * 그사이 사람이 줄을 옮기거나 판 밖으로 나갔으면 빼앗지 않는다.
   */
  const want = useRef<"auto" | number | null>("auto");
  const resting = useRef<number | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    // 물음을 거두면 누르던 단추가 사라지니, 고치던 줄이나 다음에 할 일로 초점을 돌려준다.
    if (asked.current && !p.bar) {
      if (editing) list.current?.querySelector<HTMLElement>("input")?.focus();
      else want.current = "auto";
    }
    asked.current = !!p.bar;
    if (want.current === null || editing || p.bar || rows.length === 0) return;
    const here = document.activeElement;
    const lost = !here || here === document.body;
    if (typeof want.current === "number") {
      rowEl(want.current)?.focus();
      want.current = null;
      return;
    }
    // 등록된 것과 견준 뒤에 정한다(앞쪽 줄에서 오류가 더 나올 수 있다).
    if (waiting) {
      if (lost && resting.current !== null) rowEl(resting.current)?.focus();
      return;
    }
    want.current = null;
    if (!lost && !submit.current?.closest("aside")?.contains(here)) return;
    if (firstError) rowEl(firstError.key)?.focus();
    else submit.current?.focus();
  });
  useChangeEffect(() => {
    if (rows.length === 0 && !p.bar) back.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows.length === 0, !p.bar]);
  useChangeEffect(() => {
    if (p.attention) rowEl(p.attention.key)?.focus();
  }, [p.attention]);

  /** 펼친 줄을 닫는다. 틀린 칸이 있으면 그대로 두고 false. */
  function finishEdit(): boolean {
    if (!editing) return true;
    if (!finish.current?.()) return false;
    resting.current = openKey;
    want.current = "auto";
    setActive(null);
    setOpenKey(null);
    return true;
  }
  function edit(key: number) {
    if (locked || !finishEdit()) return;
    want.current = null;
    setActive(key);
    setOpenKey(key);
  }
  function cancelEdit() {
    want.current = openKey;
    setOpenKey(null);
  }
  function remove(key: number) {
    if (locked) return;
    want.current = null;
    p.onRemove(key);
  }

  const act = p.request ? "요청할" : "추가할";
  const [message, tone] = editing
    ? [`고치는 줄을 닫으면 ${act} 수\u00a0있어요.`, "text-mut"]
    : unsure
      ? ["저장됐는지 아직 몰라요. 다시 누르면 앞서 보낸 것부터 확인해요. 고치기와 빼기는 그다음에 할 수 있어요.", "font-semibold text-warn"]
      : n.error
        ? [`오류 ${formatCount(n.error)}${unit}을 고치거나 빼면 ${act} 수\u00a0있어요.`, "font-semibold text-red"]
        : p.failed
          ? ["등록된 것과 견주지 못했어요. 다시 살펴봐 주세요.", "font-semibold text-red"]
          : p.request
            ? ["모두 책임자에게 승인 요청으로 가요. 승인하면 목록에 들어가요.", "font-semibold text-warn"]
            : n.warn
              ? ["살펴볼 것이 있는 줄도 그대로 추가돼요.", "text-mut"]
              : ["", ""];

  return (
    <SidePanel
      title={p.title}
      description={unsure ? "앞서 보낸 것이 저장됐는지 확인하지 못했어요." : "아직 저장 전이에요. 줄을 골라 고치거나 빼요."}
      onClose={p.onClose}
      onEscape={() => {
        if (p.bar) p.onBarEscape();
        else if (locked) return;
        else if (editing) cancelEdit();
        else p.onBack();
      }}
      onSubmit={() => (editing ? void finishEdit() : p.onCommit())}
      initialFocus={() => null}
      top={
        rows.length > 0 && (
          <div className="-mt-0.5 flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <p role="status" className="flex flex-wrap items-center gap-1.5 font-bold">
              <Chip>{`${formatCount(rows.length)}${unit}`}</Chip>
              <Chip className="bg-mint text-pine">{`좋아요 ${formatCount(n.ok)}`}</Chip>
              <Chip className={n.warn ? "bg-warnbg text-warn" : undefined}>{`살펴볼 것 ${formatCount(n.warn)}`}</Chip>
              <Chip className={n.error ? "bg-redbg text-red" : undefined}>{`오류 ${formatCount(n.error)}`}</Chip>
            </p>
            <span className="ml-auto text-mut max-[519px]:hidden touch:hidden">
              <Kbd keys={["↑", "↓"]} /> {unsure ? "옮기기" : <><Kbd keys={["Enter"]} /> 고치기 <Kbd keys={["Delete"]} /> 빼기</>}
            </span>
          </div>
        )
      }
      bar={p.bar}
      footer={
        <>
          <p className={cn("min-w-0 flex-1 text-[13.5px] leading-snug", p.request && !blocked ? "basis-full" : "basis-48", tone)}>
            {message}
            {p.failed && !unsure && !n.error && !editing && (
              <Button size="sm" icon="refresh" pending={p.failed.retrying} onClick={p.failed.onRetry} className="ml-2 align-middle">
                다시 살펴보기
              </Button>
            )}
          </p>
          <span
            className="ml-auto flex items-center gap-2"
            // 모두 좋아요면 초점이 주 단추에 있다. 위에 적힌 ↑↓가 거기서도 듣게 줄로 들어간다.
            onKeyDown={(e) => {
              if (!plainKey(e) || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || rows.length === 0 || editing) return;
              e.preventDefault();
              want.current = null;
              rowEl((e.key === "ArrowDown" ? rows[0]! : rows.at(-1)!).key)?.focus();
            }}
          >
            <Button ref={back} keys={["Esc"]} disabled={unsure} onClick={() => !saving && p.onBack()}>
              적는 곳으로
            </Button>
            {rows.length > 0 && (
              <Button ref={submit} type="submit" variant="primary" keys={["Ctrl", "Enter"]} disabled={blocked} pending={saving || (waiting && !blocked)}>
                {p.submitLabel}
              </Button>
            )}
          </span>
        </>
      }
    >
      {rows.length === 0 ? (
        <div role="status" className="flex flex-1 items-center justify-center">
          <EmptyState title={p.empty} />
        </div>
      ) : (
        <ul ref={list} aria-label={p.listLabel} aria-busy={saving || undefined} className="flex flex-col gap-1.5">
          {rows.map((r, i) =>
            r.key === openKey ? (
              <li key={r.key} className="flex scroll-my-3 flex-col gap-3 rounded-note bg-surface px-4 py-3.5 shadow-[0_0_0_1.5px_var(--pine),0_4px_14px_var(--shadow)]">
                <p className="flex items-center gap-2.5 font-extrabold text-forest">
                  <RowNo n={i + 1} filled />
                  {p.editTitle(i + 1)}
                </p>
                {p.editor(r.key, finish)}
                <span className="flex justify-end gap-2">
                  <Button size="sm" keys={["Esc"]} onClick={cancelEdit}>
                    취소
                  </Button>
                  <Button size="sm" type="submit" variant="primary" keys={["Ctrl", "Enter"]}>
                    고치기 끝
                  </Button>
                </span>
              </li>
            ) : (
              <li
                key={r.key}
                data-jot={r.key}
                tabIndex={r.key === stop ? 0 : -1}
                aria-keyshortcuts={unsure ? undefined : "Enter Delete"}
                onFocus={() => setActive(r.key)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget || !plainKey(e)) return;
                  const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : null;
                  if (to !== null) {
                    e.preventDefault();
                    want.current = null;
                    const next = rows[to];
                    if (next) rowEl(next.key)?.focus();
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    if (!e.repeat) edit(r.key);
                  } else if (e.key === "Delete") {
                    e.preventDefault();
                    if (!e.repeat) remove(r.key);
                  }
                }}
                className={cn(
                  "flex scroll-my-3 items-center gap-3 rounded-note py-2.5 pr-2.5 pl-3 focus-visible:outline-[2.5px] focus-visible:outline-offset-1 focus-visible:outline-pine",
                  r.state === "error" ? "bg-redbg2" : r.state === "warn" ? "bg-warnbg2" : "bg-bg",
                )}
              >
                <RowNo n={i + 1} />
                <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
                  <p className="flex min-w-0 items-baseline gap-2.5">
                    <b className="max-w-[60%] shrink-0 truncate" title={r.name}>
                      {r.name}
                    </b>
                    <span className="min-w-0 truncate text-[13px] text-mut">{r.meta}</span>
                  </p>
                  {r.messages.map((m) => (
                    <p key={m} className={cn("flex items-start gap-1.5 text-[13px] font-semibold", r.state === "error" ? "text-red" : "text-warn")}>
                      <Icon name="alert" size={14} className="mt-[3px]" />
                      <span className="keep-lines min-w-0">
                        <span className="sr-only">{r.state === "error" ? "오류: " : "살펴볼 것: "}</span>
                        {m}
                      </span>
                    </p>
                  ))}
                </div>
                {r.state === "ok" && (
                  <span className="flex shrink-0 text-pine">
                    <Icon name="check" size={16} />
                    <span className="sr-only">좋아요</span>
                  </span>
                )}
                <span className="flex shrink-0 gap-0.5 touch:gap-4">
                  <IconButton icon="edit" label={`${r.name} 고치기`} title="고치기" size="sm" className="relative" disabled={unsure} tabIndex={r.key === stop ? 0 : -1} onClick={() => edit(r.key)} />
                  <IconButton icon="x" label={`${r.name} 빼기`} title="빼기" size="sm" className="relative" disabled={unsure} tabIndex={r.key === stop ? 0 : -1} onClick={() => remove(r.key)} />
                </span>
              </li>
            ),
          )}
        </ul>
      )}
    </SidePanel>
  );
}

function Chip({ children, className = "bg-line2 text-mut" }: { children: ReactNode; className?: string }) {
  return <span className={cn("num rounded-tag px-[9px] py-1 leading-snug", className)}>{children}</span>;
}

function RowNo({ n, filled = false }: { n: number; filled?: boolean }) {
  return (
    <span aria-hidden className={cn("num flex h-[22px] min-w-[22px] shrink-0 items-center justify-center rounded-full px-1 text-[12px] font-extrabold", filled ? "bg-mint text-pine" : "bg-surface text-mut")}>
      {n}
    </span>
  );
}
