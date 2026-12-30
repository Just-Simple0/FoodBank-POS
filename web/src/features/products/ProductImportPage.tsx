import type { ColumnDef } from "@tanstack/react-table";
import { useQueryClient } from "@tanstack/react-query";
import { Tabs } from "radix-ui";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { ApiError } from "../../api/client";
import {
  commitProductImport,
  MAX_PRODUCT_IMPORT_ROWS,
  policyBoardKey,
  previewProductImport,
  productsKey,
  type ProductImportPreview,
  type ProductInput,
} from "../../api/products";
import { TabPanel } from "../../components/Curtain";
import { Button, Spinner } from "../../components/Button";
import { DataTable } from "../../components/DataTable";
import { Icon } from "../../components/Icon";
import { Note } from "../../components/Note";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { formatPoints } from "../../lib/points";
import { useHoldRenew } from "../../lib/useHoldRenew";
import { useNoFileDrop } from "../../lib/useNoFileDrop";
import type { ParsedProducts } from "./importFile";
import { SubPageHead } from "./SubPageHead";
import { usePageKeys } from "./usePageKeys";
import { myTurn } from "../../api/turn";

// 엑셀 읽기·쓰기(fflate)는 이 화면에서만 쓰니 필요할 때 불러온다.
const loadImportFile = () => import("./importFile");
const isXlsxError = (e: unknown): e is Error => e instanceof Error && e.name === "XlsxError";

const LABEL: Record<keyof ProductInput, string> = { name: "상품 이름", category: "분류", price: "점수", barcode: "바코드" };
/** 미리 보기 표에 보이는 줄 수. */
const PREVIEW_ROWS = 500;

const RULES = [
  ["바코드가 같은 상품", "있던 상품으로 보고 파일대로 고쳐요."],
  ["바코드가 없는 줄", "오류로 빼요. 바코드가 없는 상품은 상품 추가에서 바코드를 만들어 넣어 주세요."],
  ["분류 칸이 없거나 점수 칸이 빈 줄", "있던 분류·점수를 그대로 둬요."],
  ["오류가 있는 줄", "빼고 올려요. 미리 보기에서 어느 줄이 왜 틀렸는지 보여요."],
] as const;

type Step = { kind: "pick" } | { kind: "preview"; file: string; parsed: ParsedProducts; preview: ProductImportPreview };

/** 엑셀로 상품을 한꺼번에 넣고 고친다: 파일 고르기 → 미리 보고 반영. 바코드가 같으면 있던 상품을 고친다. */
export function ProductImportPage({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [busy, setBusy] = useState<"read" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useHoldRenew(step.kind === "preview");
  const fileRef = useRef<HTMLInputElement>(null);
  // 읽는 중에 화면을 떠나거나 다른 파일을 고르면, 늦게 끝난 앞의 결과는 버린다.
  const readSeq = useRef(0);
  // 떠난 뒤 온 답이 알림을 띄우거나 화면을 옮기지 않게.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  function reset() {
    readSeq.current++;
    setStep({ kind: "pick" });
    setError(null);
    setBusy(null);
  }

  async function onFile(file: File) {
    const seq = ++readSeq.current;
    const current = () => here.current && seq === readSeq.current;
    const back = myTurn();
    setError(null);
    setBusy("read");
    try {
      const { parseProductFile } = await loadImportFile();
      // 읽는 사이 화면이 잠겼으면 돌아온 뒤에 이어 간다.
      const parsed = await parseProductFile(file).finally(back);
      if (!current()) return;
      if (parsed.rows.length === 0) {
        setError("상품 이름이 적힌 줄이 없어요.");
        return;
      }
      if (parsed.rows.length > MAX_PRODUCT_IMPORT_ROWS) {
        setError(`한 번에 ${formatCount(MAX_PRODUCT_IMPORT_ROWS)}줄까지 올릴 수 있어요(이 파일은 ${formatCount(parsed.rows.length)}줄). 파일을 나눠 올려 주세요.`);
        return;
      }
      const preview = await previewProductImport(parsed.rows);
      if (!current()) return;
      setStep({ kind: "preview", file: file.name, parsed, preview });
    } catch (err) {
      if (!current()) return;
      setError(isXlsxError(err) || err instanceof ApiError ? err.message : "파일을 읽지 못했어요. 엑셀에서 다시 저장해 보세요.");
    } finally {
      if (current()) setBusy(null);
    }
  }

  const s = step.kind === "preview" ? step.preview.summary : null;
  const changes = s ? s.new + s.update : 0;

  async function commit() {
    if (step.kind !== "preview" || busy || changes === 0) return;
    const seq = readSeq.current;
    const current = () => here.current && seq === readSeq.current;
    setBusy("commit");
    setError(null);
    try {
      const r = await commitProductImport(step.parsed.rows, step.preview.summary);
      void qc.invalidateQueries({ queryKey: productsKey });
      void qc.invalidateQueries({ queryKey: policyBoardKey });
      // 반영은 됐으니, 그사이 화면을 떠났어도 알린다.
      toastSuccess(`새 상품 ${formatCount(r.created)}개, 고친 상품 ${formatCount(r.updated)}개를 반영했어요.`);
      if (current()) onClose();
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.code === "PREVIEW_STALE") {
        try {
          const preview = await previewProductImport(step.parsed.rows);
          if (!current()) return;
          setStep({ ...step, preview });
          setError("미리 본 뒤 상품 정보가 바뀌어 결과를 새로 불러왔어요. 다시 확인하고 반영해 주세요.");
        } catch {
          if (current()) setError(err.message);
        }
      } else setError(err instanceof ApiError ? err.message : "반영하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      if (current()) setBusy(null);
    }
  }

  useNoFileDrop();
  function close() {
    if (busy !== "commit") onClose();
  }
  usePageKeys({ onEscape: close, onSubmit: step.kind === "preview" ? () => void commit() : undefined });

  return (
    <>
      <SubPageHead title="엑셀로 상품 올리기" onBack={close}>
        <Steps at={step.kind === "pick" ? 0 : 1} />
      </SubPageHead>
      {step.kind === "pick" ? (
        <div className="grid min-h-0 flex-1 gap-5 overflow-y-auto min-[900px]:grid-cols-2">
          <section aria-labelledby="import-rules" className="flex flex-col gap-4 rounded-panel bg-surface p-[22px] shadow-card">
            <h3 id="import-rules" className="text-[16px] font-extrabold text-forest">
              이렇게 반영해요
            </h3>
            <dl className="flex flex-col gap-2.5">
              {RULES.map(([t, d]) => (
                <div key={t} className="rounded-note bg-fill px-4 py-[13px]">
                  <dt className="font-bold">{t}</dt>
                  <dd className="mt-0.5 text-[13px] text-mut">{d}</dd>
                </div>
              ))}
            </dl>
            <Note>내보낸 파일을 고쳐서 다시 올려도 돼요. 담당자도 바로 반영돼요.</Note>
          </section>
          <section aria-label="파일 고르기" className="flex flex-col gap-4 rounded-panel bg-surface p-[22px] shadow-card">
            <DropZone reading={busy === "read"} onPick={() => fileRef.current?.click()} onFile={(f) => void onFile(f)} />
            <input
              ref={fileRef}
              type="file"
              tabIndex={-1}
              aria-label="상품 엑셀 파일"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                // 고친 같은 파일을 다시 골라도 바뀐 것으로 알게 비워 둔다.
                e.target.value = "";
                if (f) void onFile(f);
              }}
            />
            {error && (
              <Note tone="red" role="alert">
                {error}
              </Note>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[13.5px] text-mut">칸 이름은 상품명·분류·점수·바코드예요.</span>
              <Button
                size="sm"
                icon="dl"
                onClick={async () => {
                  try {
                    const [{ templateFile }, { downloadBytes }] = await Promise.all([loadImportFile(), import("../../lib/xlsx")]);
                    downloadBytes(templateFile(), "상품_양식.xlsx");
                  } catch {
                    setError("양식을 만들지 못했어요. 화면을 새로 고친 뒤 다시 눌러 주세요.");
                  }
                }}
              >
                빈 양식 받기
              </Button>
            </div>
          </section>
        </div>
      ) : (
        <section aria-label="미리 보고 반영" className="flex min-h-0 flex-1 flex-col gap-4 rounded-panel bg-surface p-[22px] shadow-card">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
            <p className="min-w-0">
              <b translate="no" className="break-all">
                {step.file}
              </b>{" "}
              <span className="text-mut">
                · {formatCount(step.preview.summary.total)}줄
                {step.parsed.columns.fields.category === undefined && " · 분류 칸 없음(있던 분류 그대로)"}
              </span>
            </p>
            <Button size="sm" onClick={reset} disabled={busy === "commit"}>
              다른 파일 고르기
            </Button>
          </div>
          {error && (
            <Note tone="yellow" role="alert">
              {error}
            </Note>
          )}
          {/* 새로 불러온 미리 보기는 처음 열 탭부터 다시. */}
          <Preview key={step.preview.summary.digest} preview={step.preview} parsed={step.parsed} />
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
            {step.preview.summary.error > 0 ? (
              <Note tone="yellow" className="min-w-0 flex-1 basis-72">
                오류 {formatCount(step.preview.summary.error)}줄은 빼고 반영해요. 고치려면 파일을 고친 뒤 다시 올려 주세요.
              </Note>
            ) : (
              <Note className="min-w-0 flex-1 basis-72">
                {changes === 0 ? "새로 넣거나 고칠 상품이 없어요." : "파일에 없는 상품은 그대로 둬요. 지우는 일은 없어요."}
              </Note>
            )}
            <span className="flex gap-2">
              <Button keys={["Esc"]} disabled={busy === "commit"} onClick={close} autoFocus={changes === 0}>
                닫기
              </Button>
              <Button variant="primary" keys={["Ctrl", "Enter"]} pending={busy === "commit"} disabled={changes === 0} autoFocus={changes > 0} onClick={() => void commit()}>
                {formatCount(changes)}개 반영하기
              </Button>
            </span>
          </div>
        </section>
      )}
    </>
  );
}

function Steps({ at }: { at: 0 | 1 }) {
  return (
    <ol className="flex items-center gap-2.5 text-[13.5px] font-semibold text-mut">
      {["파일 고르기", "미리 보고 반영"].map((t, n) => (
        <li key={t} aria-current={n === at ? "step" : undefined} className={cn("flex items-center gap-2.5", n === at && "font-extrabold text-forest")}>
          {n > 0 && <span aria-hidden className="h-0.5 w-7 rounded-full bg-line" />}
          <span className="flex items-center gap-[7px]">
            <span
              aria-hidden
              className={cn(
                "num flex size-[22px] items-center justify-center rounded-full text-[12px] font-extrabold",
                n === at ? "bg-forest text-on" : n < at ? "bg-mint text-pine" : "bg-fillh",
              )}
            >
              {n < at ? <Icon name="check" size={14} /> : n + 1}
            </span>
            {t}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** 끌어 놓거나 눌러서 고르는 자리. 넓은 바탕을 눌러도 되고, 키보드로는 안의 단추로 고른다. */
function DropZone({ reading, onPick, onFile }: { reading: boolean; onPick: () => void; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  const drag = (e: DragEvent, on: boolean) => {
    e.preventDefault();
    setOver(on && !reading);
  };
  return (
    <div
      onClick={() => !reading && onPick()}
      onDragOver={(e) => drag(e, true)}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false)}
      onDrop={(e) => {
        drag(e, false);
        const f = e.dataTransfer.files[0];
        if (f && !reading) onFile(f);
      }}
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-2 rounded-ctl-lg px-5 py-10 text-center text-forest transition-[background-color,box-shadow] duration-150 ease-out",
        reading ? "cursor-default" : "cursor-pointer",
        over ? "bg-mint shadow-[inset_0_0_0_2px_var(--pine)]" : "bg-bg shadow-[inset_0_0_0_2px_var(--line3)]",
      )}
    >
      <Icon name="ul" size={34} className="text-pine" />
      <b className="text-[16px]">엑셀 파일을 여기에 끌어 놓거나 눌러서 고르세요</b>
      <small className="mb-1.5 text-[13px] text-mut">.xlsx 파일만, 한 번에 {formatCount(MAX_PRODUCT_IMPORT_ROWS)}줄까지 · 첫 시트를 읽어요</small>
      {/* 누르면 바깥 상자의 onClick이 이어서 듣는다. */}
      <Button variant="primary" autoFocus aria-disabled={reading || undefined}>
        엑셀 파일 고르기
      </Button>
      <p role="status" className="mt-1 flex min-h-6 items-center gap-2 text-[14px] font-semibold">
        {reading && (
          <>
            <Spinner /> 파일을 읽고 있어요…
          </>
        )}
      </p>
    </div>
  );
}

type PreviewRow = ProductImportPreview["rows"][number] & { name: string; barcode: string };
type Group = "error" | "new" | "update";

function Preview({ preview, parsed }: { preview: ProductImportPreview; parsed: ParsedProducts }) {
  const s = preview.summary;
  const [tab, setTab] = useState<Group>(s.error > 0 ? "error" : s.update > 0 || s.new === 0 ? "update" : "new");
  const groups = useMemo(() => {
    const src = new Map(parsed.rows.map((r) => [r.row, r]));
    const of = (action: Group): PreviewRow[] =>
      preview.rows
        .filter((r) => r.action === action)
        .slice(0, PREVIEW_ROWS)
        .map((r) => ({ ...r, name: r.before?.name ?? r.values.name ?? src.get(r.row)?.name ?? "", barcode: src.get(r.row)?.barcode ?? "" }));
    return { error: of("error"), new: of("new"), update: of("update") };
  }, [preview, parsed]);

  const tabs: { key: Group; label: string; count: number }[] = [
    ...(s.error > 0 ? [{ key: "error" as const, label: "오류", count: s.error }] : []),
    { key: "new", label: "새 상품", count: s.new },
    { key: "update", label: "고칠 상품", count: s.update },
  ];

  return (
    <>
      <dl className="grid shrink-0 grid-cols-2 gap-3 min-[760px]:grid-cols-4">
        <Count label="새 상품" value={s.new} />
        <Count label="고칠 상품" value={s.update} />
        <Count label="바뀜 없음" value={s.same} tone="muted" />
        <Count label="오류" value={s.error} tone={s.error > 0 ? "red" : "muted"} />
      </dl>
      <Tabs.Root value={tab} onValueChange={(v) => setTab(v as Group)} activationMode="manual" className="flex min-h-0 flex-1 flex-col gap-3">
        <PageTabList aria-label="미리 보기 묶음" className="mx-0! shrink-0 border-b border-line">
          {tabs.map((t) => (
            <PageTab key={t.key} value={t.key}>
              {t.label}&nbsp;<span className="num">{formatCount(t.count)}</span>
            </PageTab>
          ))}
        </PageTabList>
        <TabPanel value={tab} className="flex min-h-0 flex-1 flex-col rounded-panel shadow-[0_0_0_1px_var(--line)]">
          {tabs.map(
            (t) =>
              t.key === tab && (
                <DataTable
                  key={t.key}
                  fill
                  label={t.label}
                  unit="개"
                  columns={COLUMNS[t.key]}
                  data={groups[t.key]}
                  getRowId={(r) => String(r.row)}
                  empty={t.key === "new" ? "새로 넣을 상품이 없어요." : "고칠 상품이 없어요."}
                  footHint={t.key === "error" ? "오류 줄은 올리지 않아요" : t.count > PREVIEW_ROWS ? `처음 ${PREVIEW_ROWS}줄까지 보여요` : undefined}
                />
              ),
          )}
        </TabPanel>
      </Tabs.Root>
    </>
  );
}

const previewColumns = (group: Group): ColumnDef<PreviewRow>[] => [
  { id: "row", header: "행", accessorKey: "row", enableSorting: false, meta: { align: "right", className: "w-16" }, cell: ({ row }) => <span className="num text-mut">{row.original.row}</span> },
  {
    id: "name",
    header: "상품 이름",
    accessorKey: "name",
    enableSorting: false,
    cell: ({ row }) => (row.original.name ? <span className="font-bold">{row.original.name}</span> : <span className="text-mut">(이름 없음)</span>),
  },
  {
    id: "barcode",
    header: "바코드",
    accessorKey: "barcode",
    enableSorting: false,
    cell: ({ row }) =>
      row.original.barcode ? (
        <span className="num" translate="no">
          {row.original.barcode}
        </span>
      ) : (
        <span className="text-mut">비어 있음</span>
      ),
  },
  {
    id: "what",
    header: group === "error" ? "고칠 점" : group === "new" ? "넣을 내용" : "바뀌는 내용",
    enableSorting: false,
    cell: ({ row: { original: r } }) =>
      group === "error" ? (
        <ul className="flex flex-col gap-0.5">
          {r.errors.map((e) => (
            <li key={e} className="flex items-start gap-1.5 font-semibold text-red">
              <Icon name="alert" size={14} className="mt-1" />
              {e}
            </li>
          ))}
        </ul>
      ) : (
        <Values values={r.values} before={r.before} isNew={group === "new"} />
      ),
  },
];

const COLUMNS: Record<Group, ColumnDef<PreviewRow>[]> = { error: previewColumns("error"), new: previewColumns("new"), update: previewColumns("update") };

function Count({ label, value, tone }: { label: string; value: number; tone?: "muted" | "red" }) {
  return (
    <div className={cn("rounded-note px-4 py-3", tone === "red" ? "bg-redbg" : "bg-bg")}>
      <dt className="text-[13px] font-semibold text-mut">{label}</dt>
      <dd className={cn("num text-[26px] leading-tight font-extrabold tracking-[-0.02em]", tone === "red" ? "text-red" : tone === "muted" ? "text-mut2" : "text-forest")}>
        {formatCount(value)}
        <span className="ml-0.5 text-[14px] font-semibold tracking-normal">개</span>
      </dd>
    </div>
  );
}

function show(k: keyof ProductInput, v: unknown): string {
  if (v === null || v === undefined || v === "") return "없음";
  if (k === "price") return `${formatPoints(Number(v))}점`;
  return String(v);
}

function Values({ values, before, isNew }: { values: Partial<ProductInput>; before?: Partial<ProductInput>; isNew: boolean }) {
  // 새 상품은 이름·바코드가 옆 칸에 있으니 나머지만.
  const keys = (Object.keys(LABEL) as (keyof ProductInput)[]).filter((k) => k in values && !(isNew && (k === "name" || k === "barcode")));
  return (
    <ul className="flex flex-wrap gap-x-3.5 gap-y-0.5">
      {keys.map((k) => (
        <li key={k}>
          <span className="text-mut">{LABEL[k]}</span>{" "}
          {!isNew && before && k in before ? (
            <>
              <span className="sr-only">지금 </span>
              {show(k, before[k])}
              <span aria-hidden> → </span>
              <span className="sr-only">, 새 값 </span>
              <b className="font-bold">{show(k, values[k])}</b>
            </>
          ) : (
            show(k, values[k])
          )}
        </li>
      ))}
    </ul>
  );
}
