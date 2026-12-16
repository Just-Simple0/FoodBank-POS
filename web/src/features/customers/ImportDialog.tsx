import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
  commitImport,
  customersKey,
  previewImport,
  type CustomerFields,
  type ImportMode,
  type ImportPreview,
  type ImportRow,
} from "../../api/customers";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { Tag } from "../../components/Tag";
import { toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, formatPhone } from "../../lib/format";
import type { ParsedFile } from "./importFile";

// 엑셀 읽기·쓰기(fflate)는 이 창에서만 쓰니 필요할 때 불러온다.
const loadImportFile = () => import("./importFile");
const isXlsxError = (e: unknown): e is Error => e instanceof Error && e.name === "XlsxError";

const MODE_LABEL: Record<ImportMode, { title: string; desc: string }> = {
  file: { title: "파일의 상태를 따르기", desc: "상태 칸이 비어 있으면 새 고객은 지원, 있던 고객은 그대로예요." },
  "all-support": { title: "모두 지원으로", desc: "파일에 있는 고객을 모두 지원으로 둬요." },
  "all-support-stop-others": {
    title: "모두 지원으로, 명단에 없는 지원 고객은 중단",
    desc: "새 지원 명단을 받았을 때 써요. 파일에 없는 지원 고객은 중단으로 바뀌어요.",
  },
};

const FIELD_LABEL: Partial<Record<keyof CustomerFields, string>> = {
  gender: "성별",
  status: "상태",
  region1: "행정구역",
  address: "주소",
  phonePrimary: "전화번호",
  phoneSecondary: "보조 전화번호",
  userType: "이용자구분",
  category: "이용자분류",
  note: "비고",
};

type Step = { kind: "pick" } | { kind: "preview"; file: string; parsed: ParsedFile; preview: ImportPreview; mode: ImportMode };

/** 엑셀로 고객을 한꺼번에 넣고 고친다. 먼저 미리 보고, 확인한 뒤 올린다. */
export function ImportDialog({ open, onOpenChange, manager }: { open: boolean; onOpenChange: (o: boolean) => void; manager: boolean }) {
  const qc = useQueryClient();
  const [step, setStep] = useState<Step>({ kind: "pick" });
  const [mode, setMode] = useState<ImportMode>("file");
  const [busy, setBusy] = useState<"read" | "commit" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileId = useId();

  // 파일을 읽는 중에 창을 닫거나 다른 파일을 고르면, 늦게 끝난 앞의 읽기 결과는 버린다.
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
      const { parseCustomerFile } = await loadImportFile();
      const parsed = await parseCustomerFile(file);
      if (!current()) return;
      if (parsed.rows.length === 0) {
        setError("이름이 적힌 줄이 없어요.");
        if (fileRef.current) fileRef.current.value = "";
        return;
      }
      const preview = await previewImport(parsed.rows, mode);
      if (!current()) return;
      setStep({ kind: "preview", file: file.name, parsed, preview, mode });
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
      const r = await commitImport(step.parsed.rows, step.mode, step.preview.summary);
      if (!current()) return;
      void qc.invalidateQueries({ queryKey: customersKey });
      if (r.kind === "requested") toastSuccess("승인 요청을 보냈어요. 관리직이 승인하면 반영돼요.");
      else {
        const { created, updated, stopped } = r.value.result;
        toastSuccess(`새 고객 ${formatCount(created)}명, 고친 고객 ${formatCount(updated)}명${stopped ? `, 중단 ${formatCount(stopped)}명` : ""}을 반영했어요.`);
      }
      onOpenChange(false);
      reset();
    } catch (err) {
      if (!current()) return;
      if (err instanceof ApiError && err.code === "PREVIEW_STALE") {
        // 그사이 바뀐 결과로 다시 보여 준다.
        try {
          const preview = await previewImport(step.parsed.rows, step.mode);
          if (!current()) return;
          setStep({ ...step, preview });
          setError("미리 본 뒤 고객 정보가 바뀌어 결과를 새로 불러왔어요. 다시 확인하고 올려 주세요.");
        } catch {
          setError(err.message);
        }
      } else setError(err instanceof ApiError ? err.message : "올리지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      if (current()) setBusy(null);
    }
  }

  const s = step.kind === "preview" ? step.preview.summary : null;
  const changes = s ? s.new + s.update + s.stop : 0;
  const blocked = step.kind === "preview" && step.mode === "all-support-stop-others" && s!.error > 0;

  return (
    <Modal
      open={open}
      onOpenChange={(o) => {
        if (o) onOpenChange(true);
        else close();
      }}
      title="엑셀로 고객 올리기"
      className="w-[min(96vw,60rem)]"
      footer={
        step.kind === "pick" ? (
          <Button onClick={close}>닫기</Button>
        ) : (
          <>
            <Button onClick={reset} disabled={busy === "commit"}>
              다른 파일 고르기
            </Button>
            <Button variant="primary" pending={busy === "commit"} disabled={changes === 0 || blocked} onClick={() => void commit()}>
              {manager ? `${formatCount(changes)}명 반영하기` : `${formatCount(changes)}명 승인 요청`}
            </Button>
          </>
        )
      }
    >
      <p role="alert" className="empty:hidden mb-4 rounded-ctl bg-danger-soft px-3 py-2 font-medium text-danger-strong">
        {error}
      </p>

      {step.kind === "pick" ? (
        <div className="grid gap-5">
          <p className="text-ink-soft">
            첫 시트의 고객 명단을 읽어요. 이름·생년월일이 같은 고객은 있던 고객으로 보고 빈 칸이 아닌 값만 고쳐요.
            {manager ? "" : " 올리면 관리직에게 승인 요청이 가요."}
          </p>
          {manager && (
            // 읽는 중에는 고르지 못하게 한다(미리 보기는 읽기 시작할 때 고른 방식으로 만든다).
            <fieldset disabled={busy === "read"} className="disabled:opacity-60">
              <legend className="mb-2 text-sm font-semibold">상태 처리</legend>
              <div className="grid gap-2">
                {(Object.keys(MODE_LABEL) as ImportMode[]).map((m) => (
                  <label
                    key={m}
                    className={cn(
                      "flex cursor-pointer gap-3 rounded-ctl border px-3.5 py-3 transition-[border-color,background-color] duration-150 ease-out",
                      mode === m ? "border-leaf bg-leaf-soft/60" : "border-line hover:border-ink-faint",
                    )}
                  >
                    <input type="radio" name="import-mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="mt-1 accent-leaf" />
                    <span>
                      <span className="block font-semibold">{MODE_LABEL[m].title}</span>
                      <span className="block text-sm text-ink-soft">{MODE_LABEL[m].desc}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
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
                  downloadBytes(templateFile(manager), "고객_양식.xlsx");
                } catch {
                  setError("양식을 만들지 못했어요. 화면을 새로 고친 뒤 다시 시도하세요.");
                }
              }}
            >
              빈 양식 내려받기
            </Button>
          </div>
          <p className="text-sm text-ink-soft">
            주민번호 칸이 있으면 이 PC에서 생년월일·성별만 읽고, 주민번호는 서버로 보내지도 저장하지도 않아요. .xlsx 파일만 돼요.
          </p>
        </div>
      ) : (
        <Preview step={step} manager={manager} blocked={blocked} />
      )}
    </Modal>
  );
}

function Preview({ step, manager, blocked }: { step: Extract<Step, { kind: "preview" }>; manager: boolean; blocked: boolean }) {
  const { preview, parsed } = step;
  const s = preview.summary;
  const byRow = new Map(parsed.rows.map((r) => [r.row, r]));
  const groups: { key: "error" | "new" | "update"; title: string; tone: "danger" | "leaf" | "grain" }[] = [
    { key: "error", title: "오류(올리지 않아요)", tone: "danger" },
    { key: "new", title: "새 고객", tone: "leaf" },
    { key: "update", title: "고칠 고객", tone: "grain" },
  ];
  return (
    <div className="grid gap-5">
      <div>
        <p className="text-sm text-ink-soft">
          <span translate="no">{step.file}</span> · {formatCount(s.total)}줄 · {MODE_LABEL[step.mode].title}
          {parsed.fromRrn > 0 && ` · ${formatCount(parsed.fromRrn)}줄은 주민번호로 생년월일·성별을 채움`}
        </p>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Count label="새 고객" value={s.new} />
          <Count label="고칠 고객" value={s.update} />
          <Count label="바뀜 없음" value={s.same} />
          <Count label="오류" value={s.error} danger={s.error > 0} />
          {step.mode === "all-support-stop-others" && <Count label="중단될 고객" value={s.stop} danger={s.stop > 0} />}
        </dl>
      </div>
      {blocked && (
        <p className="rounded-ctl bg-danger-soft px-3 py-2 font-medium text-danger-strong">
          오류 줄이 있으면 명단에 없는 고객을 중단할 수 없어요. 파일을 고친 뒤 다시 올려 주세요.
        </p>
      )}
      {s.new + s.update + s.stop === 0 && s.error === 0 && (
        <p className="rounded-ctl bg-husk px-3 py-2 font-medium text-ink-soft">새로 넣거나 고칠 고객이 없어요.</p>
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
                      이름
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-semibold text-ink-soft">
                      생년월일
                    </th>
                    <th scope="col" className="px-3 py-2 text-left font-semibold text-ink-soft">
                      {g.key === "error" ? "고칠 점" : g.key === "new" ? "넣을 내용" : "바뀌는 내용"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 500).map((r) => {
                    const src = byRow.get(r.row);
                    return (
                      <tr key={r.row} className="border-t border-line align-top">
                        <td className="num px-3 py-2 text-right text-ink-soft">{r.row}</td>
                        <td className="px-3 py-2 font-semibold break-words">{r.values.name ?? src?.name ?? ""}</td>
                        <td className="num px-3 py-2 whitespace-nowrap">{r.values.birth ? formatDay(r.values.birth) : (src?.birth ?? "")}</td>
                        <td className="px-3 py-2">
                          {g.key === "error" ? (
                            <ul className="text-danger-strong">
                              {r.errors.map((e) => (
                                <li key={e}>{e}</li>
                              ))}
                            </ul>
                          ) : (
                            <Values values={r.values} src={src} isNew={g.key === "new"} manager={manager} />
                          )}
                          {r.warnings.length > 0 && <p className="mt-0.5 text-sm text-grain-ink">{r.warnings.join(" ")}</p>}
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

      {preview.stop.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-2 font-bold">
            중단될 고객 <Tag tone="danger">{formatCount(preview.stop.length)}</Tag>
          </h3>
          <p className="mb-2 text-sm text-ink-soft">파일에 없는 지원 고객이에요. 반영하면 상태가 중단으로 바뀌어요.</p>
          <ul className="max-h-48 overflow-auto rounded-ctl border border-line px-3 py-2 text-[14px] sm:columns-3">
            {preview.stop.map((c) => (
              <li key={c.id} className="break-inside-avoid py-0.5">
                {c.name} <span className="num text-ink-soft">{formatDay(c.birth)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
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

function show(k: keyof CustomerFields, v: unknown): string {
  if (v === null || v === "") return "비움";
  if (k === "phonePrimary" || k === "phoneSecondary") return formatPhone(String(v));
  return String(v);
}

function Values({ values, isNew, manager }: { values: Partial<CustomerFields>; src?: ImportRow; isNew: boolean; manager: boolean }) {
  const keys = (Object.keys(FIELD_LABEL) as (keyof CustomerFields)[]).filter((k) => {
    if (!(k in values)) return false;
    // 새 고객의 빈 값은 굳이 보이지 않는다.
    if (isNew && (values[k] === "" || values[k] === null)) return false;
    if (isNew && k === "status" && values[k] === "지원" && !manager) return false;
    return true;
  });
  if (keys.length === 0) return <span className="text-ink-soft">{isNew ? "이름·생년월일만" : "-"}</span>;
  return (
    <span className="break-words">
      {keys.map((k, i) => (
        <span key={k}>
          {i > 0 && <span className="text-ink-faint"> · </span>}
          <span className="text-ink-soft">{FIELD_LABEL[k]}</span> {show(k, values[k])}
        </span>
      ))}
    </span>
  );
}
