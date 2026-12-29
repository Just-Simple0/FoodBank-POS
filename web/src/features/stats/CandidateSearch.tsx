import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useCandidates, type Candidate, type SwapTarget } from "../../api/stats";
import { IconButton } from "../../components/Button";
import { inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { cn } from "../../lib/cn";
import { formatDay, formatPhone } from "../../lib/format";
import { josa } from "../../lib/josa";
import { itemsBrief, shortWhen } from "../admin/labels";
import { points } from "./messages";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 서버가 한 번에 주는 최대 수. */
const MAX = 20;

/**
 * 이 제공을 옮겨 줄 고객 찾기: 이름을 치면 칸 아래에 목록. ↑↓ 옮기기, Enter 고르기, Esc 닫기.
 * 이 제공의 달에 이미 받은 고객은 옮길 수 없는 대신, 그달에 받은 제공과 고객을 맞바꿀 수 있다(#21). 맞바꿀 제공마다 한 줄.
 * 맞바꿀 제공도 없으면 흐린 줄에 까닭을 적고 고를 수 없다.
 */
export function CandidateSearch({
  provisionId,
  labelledBy,
  inputRef,
  disabled,
  onPick,
}: {
  provisionId: number;
  labelledBy: string;
  inputRef: RefObject<HTMLInputElement | null>;
  disabled: boolean;
  onPick: (c: Candidate, swap: SwapTarget | null) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const term = text.trim();
  useEffect(() => {
    const t = setTimeout(() => setQ(term), 200);
    return () => clearTimeout(t);
  }, [term]);

  const res = useCandidates(provisionId, q);
  // 글자를 막 바꾼 뒤에는 앞 검색어의 결과를 고르지 않는다.
  const hits = q === term ? (res.data ?? []) : [];
  const rows = hits.flatMap((c): Row[] =>
    c.receivedOn === null
      ? [{ key: `${c.id}`, c, swap: null, pickable: true }]
      : c.swaps.length
        ? c.swaps.map((swap) => ({ key: `${c.id}-${swap.id}`, c, swap, pickable: true }))
        : [{ key: `${c.id}`, c, swap: null, pickable: false }],
  );
  const pickable = rows.flatMap((r, i) => (r.pickable ? [i] : []));
  // 옮길 수 있는 고객이 있으면 거기서 시작한다. 이어 누른 Enter가 맞바꾸기를 고르지 않게.
  const first = pickable.find((i) => rows[i]!.swap === null) ?? pickable[0] ?? null;
  const active = at !== null && pickable.includes(at) ? at : first;
  const shown = open && term !== "" && !disabled;

  useChangeEffect(() => {
    if (shown && active !== null) document.getElementById(`${id}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [shown, active, id]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || !shown || e.ctrlKey || e.metaKey || e.altKey) {
      if (!e.nativeEvent.isComposing && e.key === "ArrowDown" && term !== "") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!pickable.length) return;
      const i = active === null ? -1 : pickable.indexOf(active);
      setAt(pickable[(i + (e.key === "ArrowDown" ? 1 : -1) + pickable.length) % pickable.length]!);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = active === null ? undefined : rows[active];
      if (r) onPick(r.c, r.swap);
    } else if (e.key === "Escape") {
      // 판까지 닫히지 않게 여기서 멈춘다.
      e.preventDefault();
      setOpen(false);
    }
  };

  const quoted = `‘${term}’`;
  return (
    <div
      ref={boxRef}
      className="relative"
      onBlur={(e) => {
        if (!boxRef.current?.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-labelledby={labelledBy}
        aria-describedby={`${id}-count`}
        aria-expanded={shown}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={shown && active !== null ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={30}
        disabled={disabled}
        placeholder="고객 검색하기"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setAt(null);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        className={inputClass(false, "pr-11 pl-[42px]")}
      />
      {text !== "" && (
        <IconButton
          icon="x"
          size="sm"
          label="고객 검색 지우기"
          className="absolute top-1/2 right-2.5 -translate-y-1/2"
          onClick={() => {
            setText("");
            inputRef.current?.focus();
          }}
        />
      )}
      {shown && (
        <div className="absolute inset-x-0 top-[calc(100%+8px)] z-20 flex flex-col rounded-ctl-lg bg-surface p-1.5 text-[14.5px] shadow-float">
          <p id={`${id}-count`} role="status" className="px-3 pt-1.5 pb-1 text-[13px] font-bold text-mut">
            {q !== term || res.isPending
              ? "찾는 중…"
              : res.isError
                ? "고객을 찾지 못했어요. 잠시 뒤 다시 찾아 주세요."
                : hits.length === 0
                  ? `${josa(quoted, "(으)로")} 시작하는 지원 고객이 없어요`
                  : hits.length === MAX
                    ? `${josa(quoted, "(으)로")} 시작하는 지원 고객이 많아요. 이름을 더 적어 주세요(${MAX}명까지만 보여요)`
                    : `${josa(quoted, "(으)로")} 시작하는 지원 고객 ${hits.length}명`}
          </p>
          <ul id={`${id}-list`} role="listbox" aria-label="고객 목록" className="max-h-[250px] overflow-y-auto overscroll-contain">
            {rows.map(({ key, c, swap, pickable: can }, i) => (
              <li
                key={key}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                aria-disabled={!can || undefined}
                // 누르는 동안 찾기 칸의 초점을 지킨다.
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => can && setAt(i)}
                onClick={() => can && onPick(c, swap)}
                className={cn(
                  "flex items-center justify-between gap-3 rounded-[10px] px-3 py-2.5",
                  can ? "cursor-pointer" : "cursor-not-allowed text-mut",
                  i === active && "bg-mint",
                )}
              >
                <span className="min-w-0 break-words">
                  <Marked name={c.name} q={term} />
                  <span className="num ml-1.5 text-[13px] text-mut">
                    {[c.gender, formatDay(c.birth), can ? (c.phone ? formatPhone(c.phone) : "전화번호 없음") : null].filter(Boolean).join(" · ")}
                  </span>
                  {swap && (
                    <span className="num block text-[13px] text-mut">
                      {`${swapWhen(swap, c.swaps)}에 받음 · ${itemsBrief(swap.items)} · ${points(swap.total)}`}
                    </span>
                  )}
                </span>
                {swap ? (
                  <span className="flex shrink-0 items-center gap-2 text-[12.5px] font-bold text-forest">
                    맞바꾸기
                    {i === active && <Kbd keys={["Enter"]} />}
                  </span>
                ) : c.receivedOn !== null ? (
                  <span className="shrink-0 text-[12.5px]">{Number(c.receivedOn.slice(5, 7))}월에 이미 받았어요</span>
                ) : (
                  i === active && <Kbd keys={["Enter"]} />
                )}
              </li>
            ))}
          </ul>
          <p aria-hidden className="mt-1 flex touch:hidden gap-[18px] border-t border-line2 px-3 pt-2 pb-1 text-[12px] text-mut">
            <span className="inline-flex items-center gap-1">
              <Kbd keys={["↑", "↓"]} />
              옮기기
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd keys={["Enter"]} />
              고르기
            </span>
            <span className="inline-flex items-center gap-1">
              <Kbd keys={["Esc"]} />
              닫기
            </span>
          </p>
        </div>
      )}
    </div>
  );
}

/** 맞바꿀 제공의 시각. 하루에 두 번 받은 고객도 가리게 분까지, 같은 분이면 몇 번째인지도 적는다. */
export function swapWhen(swap: SwapTarget, all: readonly SwapTarget[]): string {
  const when = shortWhen(swap.providedAt);
  const same = all.filter((s) => shortWhen(s.providedAt) === when);
  return same.length > 1 ? `${when}(${same.findIndex((s) => s.id === swap.id) + 1}번째)` : when;
}

interface Row {
  key: string;
  c: Candidate;
  /** 있으면 이 줄은 옮기기가 아니라 이 제공과 고객 맞바꾸기다. */
  swap: SwapTarget | null;
  pickable: boolean;
}

function Marked({ name, q }: { name: string; q: string }) {
  if (!name.startsWith(q)) return <span>{name}</span>;
  return (
    <span>
      <b className="font-extrabold text-forest">{q}</b>
      {name.slice(q.length)}
    </span>
  );
}
