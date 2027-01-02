import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { useStoreBarcodes, type Product } from "../../api/products";
import { Button, IconButton } from "../../components/Button";
import { Checkbox } from "../../components/Check";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBox } from "../../components/ErrorBox";
import { inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Note } from "../../components/Note";
import { chosungRegex, plainName, useSettledQuery } from "../../lib/chosung";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { useHoldRenew } from "../../lib/useHoldRenew";
import { useSlashFocus } from "../../lib/useSlashFocus";
import { eanPath } from "./ean";
import { StateCard } from "./StateCard";
import { SubPageHead } from "./SubPageHead";
import { usePageKeys } from "./usePageKeys";
import { usePortalHost } from "../../components/PortalHost";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** A4 한 장에 3×8칸. */
export const PER_SHEET = 24;
const NONE: Product[] = [];

/** 가게용 바코드(2로 시작)가 붙은 상품을 골라 A4에 모아 찍는다. 인쇄했다는 기록은 남기지 않는다. */
export function BarcodePrintPage({ onClose, onAdd }: { onClose: () => void; onAdd: () => void }) {
  const list = useStoreBarcodes();
  const products = list.data?.products ?? NONE;
  const duplicates = list.data?.duplicates ?? 0;
  /** 고른 순서대로의 상품 번호. 처음(null)은 모두 고름. */
  const [picked, setPicked] = useState<number[] | null>(null);
  useHoldRenew(picked !== null);
  const [q, setQ] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [activeId, setActiveId] = useState<number | null>(null);
  useSlashFocus(searchRef);
  // 모두 골라져 있으니 목록이 오면 커서는 「인쇄」에.
  const printRef = useRef<HTMLButtonElement>(null);
  useChangeEffect(() => {
    if (list.isSuccess) printRef.current?.focus();
  }, [list.isSuccess]);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  // 그사이 지워진 상품은 고른 것에서도 빠진다.
  const chosen = useMemo(() => (picked === null ? products : picked.flatMap((id) => byId.get(id) ?? [])), [picked, products, byId]);
  const chosenIds = useMemo(() => new Set(chosen.map((p) => p.id)), [chosen]);
  const asked = useSettledQuery(q);
  const shown = useMemo(() => {
    const words = asked.toLowerCase().split(/\s+/).filter(Boolean).map((w) => ({ w, initials: chosungRegex(w) }));
    return products.filter((p) =>
      words.every(({ w, initials }) => p.name.toLowerCase().includes(w) || initials?.test(plainName(p.name)) || p.category.toLowerCase().includes(w) || p.barcode!.includes(w)),
    );
  }, [products, asked]);
  const allShown = shown.length > 0 && shown.every((p) => chosenIds.has(p.id));

  const toggle = (ids: number[], on: boolean) => {
    const now = chosen.map((p) => p.id);
    setPicked(on ? [...now, ...ids.filter((id) => !chosenIds.has(id))] : now.filter((id) => !ids.includes(id)));
  };

  const sheets = useMemo(() => {
    const out: Product[][] = [];
    for (let i = 0; i < chosen.length; i += PER_SHEET) out.push(chosen.slice(i, i + PER_SHEET));
    return out;
  }, [chosen]);

  const print = () => {
    if (chosen.length > 0) window.print();
  };
  usePageKeys({ onEscape: onClose, onPrint: print });
  const host = usePortalHost();

  // 목록은 Tab으로 한 번만 들어오고, 안에서는 ↑↓로 옮긴다. Space는 네모가 스스로 듣는다.
  const boxes = () => [...(listRef.current?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])];
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1, Home: -Infinity, End: Infinity }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const all = boxes();
    const at = all.indexOf(e.target as HTMLInputElement);
    if (at === 0 && e.key === "ArrowUp") searchRef.current?.focus();
    else all[Math.min(all.length - 1, Math.max(0, at + step))]?.focus();
  };
  const tabStop = shown.find((p) => p.id === activeId)?.id ?? shown[0]?.id;

  const head = (
    <SubPageHead title="바코드 인쇄" onBack={onClose}>
      <p className="text-[14px] text-mut">가게 안에서만 쓰는 바코드(2로 시작)를 모아 한 장에 찍어요</p>
    </SubPageHead>
  );

  const dupNote = duplicates > 0 && (
    <Note tone="yellow" className="shrink-0">
      다른 상품과 바코드가 겹치는 상품 {formatCount(duplicates)}개는 뺐어요. 찍으면 다른 상품이 담길 수 있어요.{" "}
      <Link to="/products?dup=1" className="font-bold underline underline-offset-2">
        겹친 상품 정리하기
      </Link>
    </Note>
  );

  if (list.isError || (list.isSuccess && products.length === 0))
    return (
      <>
        {head}
        {dupNote}
        <StateCard>
          {list.isError ? (
            <ErrorBox title="가게용 바코드를 불러오지 못했어요" onRetry={() => void list.refetch()} retrying={list.isFetching} />
          ) : (
            <EmptyState
              title={duplicates > 0 ? "인쇄할 수 있는 바코드가 없어요" : "아직 만든 바코드가 없어요"}
              action={
                <Button size="sm" variant="primary" icon="plus" autoFocus onClick={onAdd}>
                  상품 추가
                </Button>
              }
            >
              바코드가 없는 상품은 상품 추가에서 ‘바코드 만들기’를 누르면 가게용 바코드가 생겨요. 만든 바코드는 여기서 모아 인쇄해요.
            </EmptyState>
          )}
        </StateCard>
      </>
    );

  return (
    <>
      {head}
      {dupNote}
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,300px)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-5 min-[1200px]:grid-cols-[minmax(0,460px)_minmax(0,1fr)]">
        <section aria-label="인쇄할 상품 고르기" className="flex min-h-0 flex-col gap-3 rounded-panel bg-surface p-[22px] shadow-card max-[1199px]:p-4">
          <div className="relative shrink-0">
            <Icon name="search" className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-mut" />
            <input
              ref={searchRef}
              type="search"
              aria-label="상품 찾기"
              aria-keyshortcuts="/"
              placeholder="상품 검색하기"
              autoComplete="off"
              spellCheck={false}
              maxLength={60}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "ArrowDown" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                boxes()[0]?.focus();
              }}
              className={inputClass(false, "pr-11 pl-[41px] [&::-webkit-search-cancel-button]:hidden")}
            />
            {q && (
              <IconButton
                icon="x"
                label="찾는 말 지우기"
                size="sm"
                className="absolute top-1/2 right-2 -translate-y-1/2"
                onClick={() => {
                  setQ("");
                  searchRef.current?.focus();
                }}
              />
            )}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p role="status" className="text-[13.5px] text-mut">
              가게용 바코드 {formatCount(products.length)}개 · 고른 것 {formatCount(chosen.length)}개
            </p>
            {/* 찾기로 거른 동안에는 보이는 것만 고르고 뺀다. */}
            <Checkbox
              checked={allShown}
              some={!allShown && shown.some((p) => chosenIds.has(p.id))}
              disabled={shown.length === 0}
              onChange={(e) =>
                toggle(
                  shown.map((p) => p.id),
                  e.target.checked,
                )
              }
            >
              모두 고르기
            </Checkbox>
          </div>
          <div ref={listRef} role="group" aria-label="가게용 바코드 상품" onKeyDown={onListKey} className="-m-1.5 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain p-1.5">
            {list.isPending &&
              [0, 1, 2, 3, 4].map((i) => <span key={i} aria-hidden className="h-[54px] shrink-0 animate-pulse rounded-[10px] bg-fillh" />)}
            {shown.map((p) => (
              <Checkbox
                key={p.id}
                checked={chosenIds.has(p.id)}
                tabIndex={p.id === tabStop ? 0 : -1}
                onFocus={() => setActiveId(p.id)}
                onChange={(e) => toggle([p.id], e.target.checked)}
                className="shrink-0 gap-3! rounded-[10px] px-3 py-2 transition-[background-color] duration-150 ease-out hover:bg-off has-checked:bg-bg has-focus-visible:outline-[2.5px] has-focus-visible:outline-offset-1 has-focus-visible:outline-pine [&_input]:outline-none"
              >
                <span className="min-w-0">
                  <span className="block text-[14px] font-bold">{p.name}</span>{" "}
                  <span className="num block text-[12.5px] text-mut" translate="no">
                    {p.barcode}
                  </span>
                </span>
              </Checkbox>
            ))}
            {list.isSuccess && shown.length === 0 && <p className="py-8 text-center text-[14px] text-mut">맞는 상품이 없어요.</p>}
          </div>
        </section>
        <div className="flex min-h-0 flex-col gap-3.5">
          <section
            aria-label="인쇄 미리 보기"
            tabIndex={sheets.length > 1 ? 0 : undefined}
            // 종이 폭을 판 폭에 맞추므로, 여러 장이면 스크롤 막대 자리를 처음부터 빼 둔다(가로 막대가 생기지 않게).
            className={cn("sheet-preview flex min-h-0 flex-1 flex-col items-center gap-4 overflow-x-hidden overscroll-contain rounded-panel bg-fillh p-4", sheets.length > 1 ? "overflow-y-scroll" : "overflow-y-hidden")}
          >
            {(sheets.length > 0 ? sheets : [NONE]).map((items, i) => (
              <Sheet key={i} items={items} label={`${i + 1}번째 장`} />
            ))}
          </section>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p className="text-[14px] text-mut">
              {chosen.length > 0
                ? `고른 바코드 ${formatCount(chosen.length)}개 · A4 ${formatCount(sheets.length)}장 · 한 장에 24칸(3×8)`
                : "인쇄할 바코드를 왼쪽에서 골라 주세요."}
            </p>
            <span className="ml-auto flex gap-2">
              <Button keys={["Esc"]} onClick={onClose}>
                닫기
              </Button>
              <Button variant="primary" icon="print" keys={["Ctrl", "P"]} disabled={chosen.length === 0} onClick={print} ref={printRef}>
                인쇄
              </Button>
            </span>
          </div>
        </div>
      </div>
      {/* 종이에 찍히는 것. 화면에서는 숨기고, 인쇄할 때는 이것만 보인다(styles.css의 print-sheets). */}
      {chosen.length > 0 &&
        createPortal(
          <div className="print-sheets" aria-hidden>
            {sheets.map((items, i) => (
              <Sheet key={i} items={items} />
            ))}
          </div>,
          host ?? document.body,
        )}
    </>
  );
}

/** 종이 한 장. 크기는 모두 --u(종이의 1mm)로 적어, 미리 보기와 종이가 같은 비율로 그려진다. */
const u = (mm: number) => `calc(var(--u) * ${mm})`;
const BAR = { width: 48, height: 14, drop: 1.8 } as const;
const LABEL_STYLE: CSSProperties = { borderRadius: u(1.2), padding: `${u(1)} ${u(2)}`, gap: u(0.8), color: "var(--print-ink)" };

function Sheet({ items, label }: { items: readonly Product[]; label?: string }) {
  const cells = Array.from({ length: PER_SHEET }, (_, i) => items[i]);
  return (
    <div
      role={label ? "group" : undefined}
      aria-label={label}
      className="print-sheet grid shrink-0 bg-surface"
      style={{ width: u(210), height: u(297), padding: `${u(9)} ${u(7)}`, gap: u(1.6), gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gridTemplateRows: "repeat(8, minmax(0, 1fr))" }}
    >
      {cells.map((p, i) =>
        p ? (
          <div key={i} className="print-label flex flex-col items-center justify-center overflow-hidden border border-dashed border-btnp" style={LABEL_STYLE}>
            <b className="line-clamp-2 max-w-full text-center font-bold" style={{ fontSize: u(4), lineHeight: 1.15 }}>
              {p.name}
            </b>
            <svg
              role="img"
              aria-label={`바코드 ${p.barcode}`}
              viewBox="0 0 95 28"
              preserveAspectRatio="none"
              shapeRendering="crispEdges"
              className="shrink-0"
              style={{ width: u(BAR.width), height: u(BAR.height), fill: "var(--print-ink)" }}
            >
              <path d={eanPath(p.barcode!, 28 - (BAR.drop * 28) / BAR.height, 28)} />
            </svg>
            <span className="num shrink-0" style={{ fontSize: u(3.6), lineHeight: 1.1, letterSpacing: "0.06em" }}>
              {p.barcode}
            </span>
          </div>
        ) : (
          <div key={i} aria-hidden className="print-label border border-dashed border-line2" style={LABEL_STYLE} />
        ),
      )}
    </div>
  );
}
