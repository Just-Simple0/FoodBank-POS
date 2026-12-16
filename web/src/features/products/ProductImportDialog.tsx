import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { commitProductImport, MAX_PRODUCT_IMPORT_ROWS, policyBoardKey, previewProductImport, productsKey, type ProductImportPreview, type ProductInput } from "../../api/products";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { Tag } from "../../components/Tag";
import { toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount } from "../../lib/format";
import { formatPoints } from "../../lib/points";
import type { ParsedProducts } from "./importFile";

// 엑셀 읽기·쓰기(fflate)는 이 창에서만 쓰니 필요할 때 불러온다.
const loadImportFile = () => import("./importFile");
const isXlsxError = (e: unknown): e is Error => e instanceof Error && e.name === "XlsxError";

const LABEL: Record<keyof ProductInput, string> = { name: "이름", category: "분류", price: "점수", barcode: "바코드" };

type Step = { kind: "pick" } | { kind: "preview"; file: string; parsed: ParsedProducts; preview: ProductImportPreview };

/** 엑셀로 상품을 한꺼번에 넣고 고친다. 바코드가 같으면(바코드가 없으면 이름이 같으면) 있던 상품을 고친다. */
export function ProductImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [busy, setBusy] = useState<"read" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 미리 보기를 아래로 내린 뒤에 난 오류도 보이게 오류 줄로 올린다.
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [error]);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileId = useId();
  // 읽는 중에 창을 닫거나 다른 파일을 고르면, 늦게 끝난 앞의 결과는 버린다.
  const readSeq = useRef(0);

  function reset() {
    readSeq.current++;
    setStep({ kind: "pick" });
    setError(null);
    setBusy(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function onFile(file: File) {
    const seq = ++readSeq.current;
    const current = () => seq === readSeq.current;
    setError(null);
    setBusy("read");
    try {
      const { parseProductFile } = await loadImportFile();
      const parsed = await parseProductFile(file);
      if (!current()) return;
      if (parsed.rows.length === 0) {
        setError("상품이 적힌 줄이 없어요. 첫 시트의 상품명 칸 아래에 상품을 적었는지 확인하세요.");
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      if (parsed.rows.length > MAX_PRODUCT_IMPORT_ROWS) {
        setError(`한 번에 ${formatCount(MAX_PRODUCT_IMPORT_ROWS)}줄까지 올릴 수 있어요(이 파일은 ${formatCount(parsed.rows.length)}줄). 파일을 나눠 올려 주세요.`);
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      const preview = await previewProductImport(parsed.rows);
      if (!current()) return;
      setStep({ kind: "preview", file: file.name, parsed, preview });
    } catch (err) {
      if (!current()) return;
      setError(isXlsxError(err) || err instanceof ApiError ? err.message : "파일을 읽지 못했어요. 엑셀에서 다시 저장해 보세요.");
      if (fileRef.current) fileRef.current.value = "";
    } finally {
      if (current()) setBusy(null);
    }
  }

  function close() {
    if (busy === "commit") return;
    onOpenChange(false);
    reset();
  }

  async function commit() {
    if (step.kind !== "preview" || busy) return;
    const seq = readSeq.current;
    const current = () => seq === readSeq.current;
    setBusy("commit");
    setError(null);
    try {
      const r = await commitProductImport(step.parsed.rows, step.preview.summary);
      if (!current()) return;
      void qc.invalidateQueries({ queryKey: productsKey });
      void qc.invalidateQueries({ queryKey: policyBoardKey });
      toastSuccess(`새 상품 ${formatCount(r.created)}개, 고친 상품 ${formatCount(r.updated)}개를 반영했어요.`);
      onOpenChange(false);
      reset();
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.code === "PREVIEW_STALE") {
        try {
          const preview = await previewProductImport(step.parsed.rows);
          if (!current()) return;
          setStep({ ...step, preview });
          setError("미리 본 뒤 상품 정보가 바뀌어 결과를 새로 불러왔어요. 다시 확인하고 올려 주세요.");
        } catch {
          if (current()) setError(err.message);
        }
      } else setError(err instanceof ApiError ? err.message : "올리지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      if (current()) setBusy(null);
    }
  }

  const s = step.kind === "preview" ? step.preview.summary : null;
  const changes = s ? s.new + s.update : 0;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (o) onOpenChange(true);
        else close();
      }}
      title="엑셀로 상품 올리기"
      className="w-[min(96vw,56rem)]"
      footer={
        step.kind === "pick" ? (
          <Button onClick={close}>닫기</Button>
        ) : (
          <>
            <Button onClick={reset} disabled={busy === "commit"}>
              다른 파일 고르기
            </Button>
            <Button variant="primary" pending={busy === "commit"} disabled={changes === 0} onClick={() => void commit()}>
              {formatCount(changes)}개 반영하기
            </Button>
          </>
        )
      }
    >
      <p ref={errorRef} role="alert" className="empty:hidden mb-4 rounded-ctl bg-danger-soft px-3 py-2 font-medium text-danger-strong">
        {error}
      </p>

      {step.kind === "pick" ? (
        <div className="grid gap-5">
          <p className="text-ink-soft">
            첫 시트의 상품 목록을 읽어요. 바코드가 같은 상품은 있던 상품으로 보고 파일대로 고쳐요. 바코드가 없는 줄은 이름이 같은 상품(바코드 없는 것)을
            고쳐요. 오류가 있는 줄은 빼고 올려요.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={fileRef}
              id={fileId}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onFile(f);
              }}
            />
            <Button variant="primary" pending={busy === "read"} onClick={() => fileRef.current?.click()}>
              엑셀 파일 고르기
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                try {
                  const [{ templateFile }, { downloadBytes }] = await Promise.all([loadImportFile(), import("../../lib/xlsx")]);
                  downloadBytes(templateFile(), "상품_양식.xlsx");
                } catch {
                  setError("양식을 만들지 못했어요. 화면을 새로 고친 뒤 다시 시도하세요.");
                }
              }}
            >
              빈 양식 내려받기
            </Button>
          </div>
          <p className="text-sm text-ink-soft">
            칸 이름은 상품명·분류·점수·바코드예요. 분류 칸이 없으면 있던 분류를 그대로 두고, 점수 칸이 비면 있던 점수를 그대로 둬요. 내보낸 파일을 고쳐서
            다시 올려도 돼요. .xlsx 파일만 돼요.
          </p>
        </div>
      ) : (
        <Preview step={step} />
      )}
    </Modal>
  );
}

function Preview({ step }: { step: Extract<Step, { kind: "preview" }> }) {
  const { preview, parsed } = step;
  const s = preview.summary;
  const byRow = new Map(parsed.rows.map((r) => [r.row, r]));
  const groups: { key: "error" | "new" | "update"; title: string; tone: "danger" | "leaf" | "grain" }[] = [
    { key: "error", title: "오류(올리지 않아요)", tone: "danger" },
    { key: "new", title: "새 상품", tone: "leaf" },
    { key: "update", title: "고칠 상품", tone: "grain" },
  ];
  return (
    <div className="grid gap-5">
      <div>
        <p className="text-sm text-ink-soft">
          <span translate="no">{step.file}</span> · {formatCount(s.total)}줄
          {parsed.columns.fields.category === undefined && " · 분류 칸 없음(있던 분류 그대로)"}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Count label="새 상품" value={s.new} />
          <Count label="고칠 상품" value={s.update} />
          <Count label="바뀜 없음" value={s.same} />
          <Count label="오류" value={s.error} danger={s.error > 0} />
        </dl>
      </div>
      {s.new + s.update === 0 && s.error === 0 && (
        <p className="rounded-ctl bg-husk px-3 py-2 font-medium text-ink-soft">새로 넣거나 고칠 상품이 없어요.</p>
      )}

      {groups.map((g) => {
        const rows = preview.rows.filter((r) => r.action === g.key);
        if (rows.length === 0) return null;
        return (
          <section key={g.key}>
            <h3 className="mb-2 flex items-center gap-2 font-bold">
              {g.title} <Tag tone={g.tone}>{formatCount(rows.length)}</Tag>
            </h3>
            <div className="max-h-72 overflow-auto rounded-ctl border border-line">
              <table className="w-full border-collapse text-[14px]" aria-label={g.title}>
                <thead className="sticky top-0 bg-husk">
                  <tr>
                    <th scope="col" className="num w-14 px-3 py-2 text-right font-semibold text-ink-soft">
                      행
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-semibold text-ink-soft">
                      상품 이름
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-semibold text-ink-soft">
                      {g.key === "error" ? "고칠 점" : g.key === "new" ? "넣을 내용" : "바뀌는 내용"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => {
                    const src = byRow.get(r.row);
                    const name = r.before?.name ?? r.values.name ?? src?.name ?? "";
                    return (
                      <tr key={r.row} className="border-t border-line align-top">
                        <td className="num px-3 py-2 text-right text-ink-soft">{r.row}</td>
                        <td className="px-3 py-2 font-semibold break-words">{name || <span className="text-ink-faint">(이름 없음)</span>}</td>
                        <td className="px-3 py-2">
                          {g.key === "error" ? (
                            <ul className="text-danger-strong">
                              {r.errors.map((e) => (
                                <li key={e}>{e}</li>
                              ))}
                            </ul>
                          ) : (
                            <Values values={r.values} before={r.before} isNew={g.key === "new"} />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {rows.length > 500 && <p className="border-t border-line px-3 py-2 text-sm text-ink-soft">처음 500줄만 보여요.</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function Count({ label, value, danger = false }: { label: string; value: number; danger?: boolean }) {
  return (
    <div className={cn("rounded-ctl border px-3 py-2", danger ? "border-danger/30 bg-danger-soft" : "border-line bg-rice")}>
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className={cn("num text-xl font-bold", danger && "text-danger-strong")}>{formatCount(value)}</dd>
    </div>
  );
}

function show(k: keyof ProductInput, v: unknown): string {
  if (v === null || v === undefined || v === "") return "없음";
  if (k === "price") return `${formatPoints(Number(v))}점`;
  return String(v);
}

function Values({ values, before, isNew }: { values: Partial<ProductInput>; before?: Partial<ProductInput>; isNew: boolean }) {
  // 새 상품은 이름 칸에 이름이 보이니 나머지만.
  const keys = (Object.keys(LABEL) as (keyof ProductInput)[]).filter((k) => k in values && !(isNew && k === "name"));
  return (
    <span className="break-words">
      {keys.map((k, i) => (
        <span key={k}>
          {i > 0 && <span className="text-ink-faint"> · </span>}
          <span className="text-ink-soft">{LABEL[k]}</span>{" "}
          {!isNew && before && k in before ? (
            <>
              <span className="sr-only">지금 </span>
              <span className="text-ink-soft line-through decoration-ink-faint">{show(k, before[k])}</span>
              <span aria-hidden> → </span>
              <span className="sr-only">, 새 값 </span>
              {show(k, values[k])}
            </>
          ) : (
            show(k, values[k])
          )}
        </span>
      ))}
    </span>
  );
}
