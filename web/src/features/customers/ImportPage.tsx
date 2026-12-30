import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { Tabs } from "radix-ui";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../../api/client";
import {
  commitImport,
  customersKey,
  IMPORT_MODE_TITLE,
  IMPORT_MODES,
  previewImport,
  type CustomerFields,
  type ImportMode,
  type ImportPreview,
} from "../../api/customers";
import { useActiveMe } from "../../app/Gate";
import { TabPanel } from "../../components/Curtain";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { Icon } from "../../components/Icon";
import { Note } from "../../components/Note";
import { PageHeader } from "../../components/PageHeader";
import { PageTab, PageTabList } from "../../components/PageTabs";
import { FillPage } from "../../components/SidePanel";
import { toastError, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, formatPhone } from "../../lib/format";
import { usePressGuard } from "../../lib/pressGuard";
import { useHoldRenew } from "../../lib/useHoldRenew";
import { useNoFileDrop } from "../../lib/useNoFileDrop";
import { usePageKeys } from "../products/usePageKeys";
import { REQUESTED } from "./CustomerEditor";
import { FIELD_LABEL } from "./form";
import type { ParsedFile } from "./importFile";
import { useCustomerNav } from "./useCustomerNav";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { myTurn } from "../../api/turn";

// 엑셀 읽기·쓰기(fflate)는 이 화면에서만 쓰니 필요할 때 불러온다.
const loadImportFile = () => import("./importFile");
const isXlsxError = (e: unknown): e is Error => e instanceof Error && e.name === "XlsxError";

const MAX_ROWS = 5000;

const MODE_DESC: Record<ImportMode, string> = {
  file: "상태 칸이 비어 있으면 새 고객은 지원, 있던 고객은 그대로예요.",
  "all-support": "파일에 있는 고객을 모두 지원으로 둬요.",
  "all-support-stop-others": "새 지원 명단을 받았을 때 써요. 파일에 없는 지원 고객은 중단으로 바뀌어요.",
};

interface PreviewStep {
  file: string;
  parsed: ParsedFile;
  preview: ImportPreview;
  mode: ImportMode;
  /** 미리 본 뒤 고객 정보가 바뀌어 다시 불러온 결과. */
  renewed?: boolean;
}

/** 엑셀로 고객 올리기(4판 CUS-07·08). 파일을 고르면 바로 미리 보고, 확인한 뒤 반영한다. 담당자는 고른 방식 그대로 승인 요청이 된다. */
export function ImportPage() {
  const manager = useActiveMe().user.role === "manager";
  const nav = useCustomerNav();
  const [mode, setMode] = useState<ImportMode>("file");
  const [step, setStep] = useState<PreviewStep | null>(null);
  /** 미리 보기에서 돌아왔으면 초점은 파일 고르기에. */
  const [again, setAgain] = useState(false);
  /** 반영하는 동안에는 되돌아가는 단추를 막는다. */
  const [committing, setCommitting] = useState(false);
  useNoFileDrop();
  useHoldRenew(step !== null);

  return (
    <FillPage>
      <PageHeader title="고객" />
      <div className="mb-4 flex flex-wrap items-center gap-x-3.5 gap-y-2">
        <Button variant="quiet" size="sm" icon="left" disabled={committing} onClick={nav.close}>
          고객 목록
        </Button>
        <h2 className="text-[19px] font-extrabold tracking-[-0.02em] text-forest">엑셀로 고객 올리기</h2>
        <Steps current={step ? 1 : 0} />
      </div>
      {step ? (
        <Preview
          step={step}
          manager={manager}
          onRenew={(preview) => setStep({ ...step, preview, renewed: true })}
          onCommitting={setCommitting}
          onBack={() => {
            setAgain(true);
            setStep(null);
          }}
          onClose={nav.close}
        />
      ) : (
        <PickFile mode={mode} onMode={setMode} manager={manager} focusFile={again} onRead={setStep} onClose={nav.close} />
      )}
    </FillPage>
  );
}

function Steps({ current }: { current: number }) {
  return (
    <ol className="ml-auto flex items-center gap-2.5 text-[13.5px]">
      {["파일 고르기", "미리 보고 반영"].map((t, i) => (
        <li key={t} aria-current={i === current ? "step" : undefined} className="flex items-center gap-2.5">
          {i > 0 && <span aria-hidden className="h-0.5 w-7 rounded-full bg-line" />}
          <span className={cn("flex items-center gap-[7px]", i === current ? "font-extrabold text-forest" : "font-semibold text-mut")}>
            <span
              className={cn(
                "num flex size-[22px] items-center justify-center rounded-full text-[12px] font-extrabold",
                i === current ? "bg-forest text-on" : i < current ? "bg-mint text-pine" : "bg-fillh",
              )}
            >
              {i < current ? <Icon name="check" size={14} /> : i + 1}
            </span>
            {t}
            {i < current && <span className="sr-only">(마침)</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

const cardClass = "rounded-panel bg-surface shadow-card";
/** 파일 고르기의 두 카드. 넓으면 카드 안에서 넘기고, 좁으면 화면째 넘긴다(그때는 내용보다 낮아지지 않게 min-h-0을 두지 않는다). */
const paneClass = "flex flex-col gap-4 p-6 min-[1100px]:min-h-0 min-[1100px]:overflow-y-auto";

function PickFile({
  mode,
  onMode,
  manager,
  focusFile,
  onRead,
  onClose,
}: {
  mode: ImportMode;
  onMode: (m: ImportMode) => void;
  manager: boolean;
  focusFile: boolean;
  onRead: (s: PreviewStep) => void;
  onClose: () => void;
}) {
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const pickRef = useRef<HTMLButtonElement>(null);
  const modesRef = useRef<HTMLFieldSetElement>(null);
  const titleId = useId();

  // 다른 파일을 고르거나 화면을 떠나면, 늦게 끝난 앞의 읽기 결과는 버린다.
  const readSeq = useRef(0);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  useChangeEffect(() => {
    (focusFile ? pickRef.current : modesRef.current?.querySelector<HTMLInputElement>("input:checked"))?.focus();
  }, [focusFile]);

  usePageKeys({ onEscape: onClose });

  async function read(file: File) {
    const seq = ++readSeq.current;
    const current = () => here.current && seq === readSeq.current;
    const back = myTurn();
    setError(null);
    setReading(true);
    try {
      const { parseCustomerFile } = await loadImportFile();
      // 읽는 사이 화면이 잠겼으면 돌아온 뒤에 이어 간다.
      const parsed = await parseCustomerFile(file).finally(back);
      if (!current()) return;
      if (parsed.rows.length === 0) return fail("이름이 적힌 줄이 없어요.");
      if (parsed.rows.length > MAX_ROWS) return fail("한 번에 5,000줄까지 올릴 수 있어요. 파일을 나눠 주세요.");
      const preview = await previewImport(parsed.rows, mode);
      if (current()) onRead({ file: file.name, parsed, preview, mode });
    } catch (err) {
      if (current()) fail(isXlsxError(err) || err instanceof ApiError ? err.message : "파일을 읽지 못했어요. 엑셀에서 다시 저장해 보세요.");
    } finally {
      if (current()) setReading(false);
    }
  }
  function fail(message: string) {
    setError(message);
    // 같은 파일을 고쳐서 다시 골라도 읽게 비운다.
    if (fileRef.current) fileRef.current.value = "";
    pickRef.current?.focus();
  }

  async function template() {
    try {
      const [{ templateFile }, { downloadBytes }] = await Promise.all([loadImportFile(), import("../../lib/xlsx")]);
      downloadBytes(templateFile(), "고객_양식.xlsx");
    } catch (err) {
      toastError(err, "양식을 만들지 못했어요. 화면을 새로 고친 뒤 다시 눌러 주세요.");
    }
  }

  return (
    <div className="grid min-h-0 flex-1 gap-5 max-[1099px]:overflow-y-auto max-[1099px]:p-1 min-[1100px]:grid-cols-2 min-[1100px]:grid-rows-[minmax(0,1fr)]">
      <section aria-labelledby={titleId} className={cn(cardClass, paneClass)}>
        <h3 id={titleId} className="text-[17px] font-bold text-forest">
          상태는 어떻게 할까요?
        </h3>
        {/* 읽는 중에는 고르지 못하게 한다(미리 보기는 읽기 시작할 때 고른 방식으로 만든다). */}
        <fieldset ref={modesRef} disabled={reading} aria-labelledby={titleId} className="flex min-w-0 flex-col gap-2.5 disabled:opacity-60">
          {IMPORT_MODES.map((m) => (
            <label
              key={m}
              className={cn(
                "relative flex cursor-pointer items-start gap-3 rounded-note px-4 py-[15px] transition-[background-color] duration-150 ease-out",
                "has-focus-visible:outline-[2.5px] has-focus-visible:outline-offset-2 has-focus-visible:outline-pine",
                mode === m ? "bg-mint" : "bg-fill hover:bg-fillh",
              )}
            >
              <input type="radio" name="import-mode" value={m} checked={mode === m} onChange={() => onMode(m)} aria-labelledby={`${titleId}-${m}`} aria-describedby={`${titleId}-${m}-desc`} className="sr-only" />
              <span aria-hidden className={cn("mt-px size-5 shrink-0 rounded-full bg-surface", mode === m ? "border-[6px] border-pine" : "border-2 border-dis2")} />
              <span>
                <span id={`${titleId}-${m}`} className="block font-bold">
                  {IMPORT_MODE_TITLE[m]}
                </span>
                <span id={`${titleId}-${m}-desc`} className="mt-0.5 block text-[13px] text-mut">
                  {MODE_DESC[m]}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {!manager && <Note>올리면 고른 방식 그대로 책임자에게 승인 요청이 가요.</Note>}
        <Note>이름·생년월일이 같은 고객은 있던 고객으로 보고, 빈 칸이 아닌 값만 고쳐요.</Note>
      </section>

      <section aria-label="파일 고르기" className={cn(cardClass, paneClass)}>
        <div
          onClick={() => !reading && fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            if (!reading) setOver(true);
          }}
          onDragLeave={(e) => {
            // 안의 글자·단추 위로 지나갈 때 깜빡이지 않게, 자리 밖으로 나갔을 때만.
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f && !reading) void read(f);
          }}
          className={cn(
            "flex min-h-[220px] flex-1 cursor-pointer flex-col items-center justify-center gap-2 rounded-ctl-lg border-2 px-5 py-10 text-center text-forest transition-[background-color,border-color] duration-150 ease-out",
            over ? "border-pine bg-mint" : "border-line3 bg-bg",
          )}
        >
          <input
            ref={fileRef}
            type="file"
            tabIndex={-1}
            aria-label="엑셀 파일"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void read(f);
            }}
          />
          <Icon name="dl" size={34} className="rotate-180 text-pine" />
          <p role="status" className="font-bold">
            {reading ? "파일을 읽고 있어요…" : "엑셀 파일을 여기에 끌어 놓거나 눌러서 고르세요"}
          </p>
          <p className="mb-1.5 text-[13px] text-mut">.xlsx 파일만, 한 번에 5,000줄까지 · 첫 시트를 읽어요</p>
          <Button
            ref={pickRef}
            variant="primary"
            pending={reading}
            onClick={(e) => {
              e.stopPropagation();
              if (!reading) fileRef.current?.click();
            }}
          >
            엑셀 파일 고르기
          </Button>
        </div>
        {error && (
          <Note tone="red" role="alert">
            {error}
          </Note>
        )}
        <Note tone="green" icon="lock">
          주민번호 칸이 있으면 이 PC에서 생년월일·성별만 읽어요. 주민번호는 메인 PC로 보내지도, 저장하지도 않아요.
        </Note>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-60 text-[13.5px] text-mut">칸 이름은 성명·이용자명, 행정동·주민센터, 핸드폰·연락처처럼 달라도 알아봐요.</p>
          <Button size="sm" icon="dl" onClick={() => void template()}>
            빈 양식 받기
          </Button>
        </div>
      </section>
    </div>
  );
}

type RowGroup = "error" | "new" | "update" | "stop";
interface TableRow {
  id: string;
  row: number | null;
  name: string;
  birth: ReactNode;
  detail: ReactNode;
}

function Preview({
  step,
  manager,
  onRenew,
  onCommitting,
  onBack,
  onClose,
}: {
  step: PreviewStep;
  manager: boolean;
  onRenew: (p: ImportPreview) => void;
  onCommitting: (on: boolean) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { preview, parsed } = step;
  const s = preview.summary;
  const stops = step.mode === "all-support-stop-others";
  const people = s.new + s.update;
  const blocked = stops && s.error > 0;
  const nothing = people + s.stop === 0;
  const count = people > 0 ? `${formatCount(people)}명` : `중단 ${formatCount(s.stop)}명`;

  const [tab, setTab] = useState<RowGroup>(() => (s.error ? "error" : s.update || (!s.new && !s.stop) ? "update" : s.new ? "new" : "stop"));
  const [committing, setCommitting] = useState(false);
  /** 중단될 고객이 있어 한 번 더 묻는 창. 닫히는 동안 글이 바뀌지 않게 물은 숫자를 둔다. */
  const [asked, setAsked] = useState<{ stop: number; people: number } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  usePressGuard(askOpen, asked);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    // 올리는 중에 잠갔다 돌아온 때.
    if (busy.current) onCommitting(true);
    return () => {
      alive.current = false;
      onCommitting(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const commitRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const focusCommit = () => {
    const b = commitRef.current;
    (b && !b.disabled ? b : backRef.current)?.focus();
  };
  useChangeEffect(focusCommit, []);

  /** 책임자의 반영으로 중단될 고객이 있으면 먼저 묻는다. 담당자는 승인 요청이라 책임자가 승인할 때 묻는다. */
  function submit() {
    if (busy.current || blocked || nothing) return;
    if (!manager || s.stop === 0) return void commit();
    setAsked({ stop: s.stop, people });
    setAskOpen(true);
  }

  async function commit() {
    if (busy.current || blocked || nothing) return;
    busy.current = true;
    setCommitting(true);
    onCommitting(true);
    try {
      const r = await commitImport(parsed.rows, step.mode, s, step.file);
      void qc.invalidateQueries({ queryKey: customersKey });
      if (r.kind === "requested") toastSuccess(REQUESTED);
      else {
        const { created, updated, stopped } = r.value.result;
        toastSuccess(`새 고객 ${formatCount(created)}명, 고친 고객 ${formatCount(updated)}명${stopped ? `, 중단 ${formatCount(stopped)}명` : ""}을 반영했어요.`);
      }
      // 그사이 다른 탭으로 갔으면 결과만 알리고 그 자리에 둔다.
      if (alive.current) onClose();
    } catch (err) {
      if (alive.current && err instanceof ApiError && err.code === "PREVIEW_STALE") {
        // 그사이 바뀐 결과로 다시 보여 준다.
        try {
          const again = await previewImport(parsed.rows, step.mode);
          if (alive.current) onRenew(again);
        } catch {
          toastError(err);
        }
      } else toastError(err, "올리지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      busy.current = false;
      if (alive.current) {
        setCommitting(false);
        onCommitting(false);
      }
    }
  }

  // Esc는 닫기, Ctrl+Enter는 반영(중단될 고객이 있으면 먼저 묻기). 다른 창이 떠 있으면 듣지 않는다.
  const latest = useRef({ submit, onClose });
  useEffect(() => {
    latest.current = { submit, onClose };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (e.key === "Escape" && !busy.current) {
        e.preventDefault();
        latest.current.onClose();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        latest.current.submit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const tabs: { key: RowGroup; label: string; n: number }[] = [
    ...(s.error ? [{ key: "error" as const, label: "오류", n: s.error }] : []),
    { key: "new", label: "새 고객", n: s.new },
    { key: "update", label: "고칠 고객", n: s.update },
    ...(stops ? [{ key: "stop" as const, label: "중단될 고객", n: s.stop }] : []),
  ];
  // 결과를 새로 불러와 보던 묶음이 없어졌으면 첫 묶음을 연다.
  const shownTab = tabs.some((t) => t.key === tab) ? tab : tabs[0]!.key;

  return (
    <div className={cn(cardClass, "flex min-h-0 flex-1 flex-col gap-4 p-6")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 basis-80 text-mut">
          <b translate="no" className="text-ink">
            {step.file}
          </b>
          {` · ${formatCount(s.total)}줄 · ${IMPORT_MODE_TITLE[step.mode]}`}
          {parsed.fromRrn > 0 && ` · ${formatCount(parsed.fromRrn)}줄은 주민번호로 생년월일·성별을 채움`}
        </p>
        <Button ref={backRef} size="sm" disabled={committing} onClick={onBack}>
          다른 파일 고르기
        </Button>
      </div>
      {step.renewed && (
        <Note tone="yellow" role="alert">
          미리 본 뒤 고객 정보가 바뀌어 결과를 새로 불러왔어요. 다시 확인하고 올려 주세요.
        </Note>
      )}
      <dl className="grid auto-cols-fr grid-flow-col gap-3">
        <Count label="새 고객" value={s.new} />
        <Count label="고칠 고객" value={s.update} />
        <Count label="바뀜 없음" value={s.same} tone="muted" />
        <Count label="오류" value={s.error} tone="red" />
        {stops && <Count label="중단될 고객" value={s.stop} tone="orange" />}
      </dl>
      <Tabs.Root value={shownTab} onValueChange={(v) => setTab(v as RowGroup)} className="flex min-h-[180px] flex-1 flex-col gap-4">
        <PageTabList aria-label="미리 보기 묶음" className="mx-0! shrink-0 border-b border-line">
          {tabs.map((t) => (
            <PageTab key={t.key} value={t.key}>
              {t.label} <span className="num ml-1">{formatCount(t.n)}</span>
            </PageTab>
          ))}
        </PageTabList>
        <TabPanel value={shownTab} className="flex min-h-0 flex-1 flex-col">
          {tabs.map((t) => t.key === shownTab && <GroupTable key={t.key} group={t.key} label={t.label} step={step} />)}
        </TabPanel>
      </Tabs.Root>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
        <div className="min-w-0 flex-1 basis-80">
          {blocked ? (
            <Note tone="red">오류 줄이 있으면 명단에 없는 고객을 중단할 수 없어요. 파일을 고친 뒤 다시 올려 주세요.</Note>
          ) : nothing ? (
            <Note>새로 넣거나 고칠 고객이 없어요.</Note>
          ) : !manager ? (
            <Note tone="yellow">
              {`올리면 ${people > 0 && s.stop > 0 ? `${formatCount(people)}명과 중단 ${formatCount(s.stop)}명` : count}이 책임자에게 승인 요청으로 가요. 승인하면 반영돼요.`}
            </Note>
          ) : (
            s.stop > 0 && <Note tone="yellow">{`반영하면 파일에 없는 지원 고객 ${formatCount(s.stop)}명이 중단으로 바뀌어요.`}</Note>
          )}
        </div>
        <span className="flex items-center gap-2">
          <Button keys={["Esc"]} disabled={committing} onClick={onClose}>
            닫기
          </Button>
          <Button ref={commitRef} variant="primary" keys={["Ctrl", "Enter"]} pending={committing} disabled={blocked || nothing} onClick={submit}>
            {`${count} ${manager ? "반영하기" : "승인 요청"}`}
          </Button>
        </span>
      </div>
      {asked && (
        <ConfirmDialog
          open={askOpen}
          onOpenChange={setAskOpen}
          title={`지원 고객 ${formatCount(asked.stop)}명을 중단할까요?`}
          description={
            <span className="keep-lines">
              파일에 없는 지원 고객 <b>{formatCount(asked.stop)}명</b>이 중단으로 바뀌어요.
              {asked.people > 0 && ` 새로 넣거나 고칠 고객 ${formatCount(asked.people)}명도 함께 반영돼요.`}
              {" \n"}중단된 고객은 담당자 화면과 창구 찾기에서 빠져요. 일부만 든 파일이면 취소하세요.
            </span>
          }
          confirmLabel={`${formatCount(asked.stop)}명 중단하고 반영`}
          onConfirm={commit}
          restoreFocus={focusCommit}
        />
      )}
    </div>
  );
}

/** 반영되는 숫자만 진하게. 바뀜 없음과 0은 옅게. */
function Count({ label, value, tone }: { label: string; value: number; tone?: "muted" | "red" | "orange" }) {
  const strong = value > 0 ? tone : "muted";
  return (
    <div className={cn("rounded-note px-4 py-3", strong === "red" ? "bg-redbg" : strong === "orange" ? "bg-carrotbg" : "bg-bg")}>
      <dt className="text-[13px] font-semibold text-mut">{label}</dt>
      <dd
        className={cn(
          "num text-[26px] leading-tight font-extrabold tracking-[-0.02em]",
          strong === "red" ? "text-red" : strong === "orange" ? "text-carrotink" : strong === "muted" ? "text-mut" : "text-forest",
        )}
      >
        {formatCount(value)}
        <span className="ml-0.5 text-[14px] font-semibold">명</span>
      </dd>
    </div>
  );
}

const DETAIL_HEAD: Record<RowGroup, string> = { error: "고칠 점", new: "넣을 내용", update: "바뀌는 내용", stop: "바뀌는 내용" };

function GroupTable({ group, label, step }: { group: RowGroup; label: string; step: PreviewStep }) {
  // 쪽을 넘기면 대상 모두를 볼 수 있다(반영은 전체에 하므로 잘라 보이지 않는다).
  const rows = useMemo<TableRow[]>(
    () =>
      group === "stop"
        ? step.preview.stop.map((c) => ({ id: `s${c.id}`, row: null, name: c.name, birth: c.birth ? formatDay(c.birth) : "", detail: "상태 지원 → 중단" }))
        : fileRows(group, step),
    [group, step],
  );
  const columns: ColumnDef<TableRow>[] = [
    ...(group === "stop"
      ? []
      : [
          {
            id: "row",
            header: "행",
            enableSorting: false,
            meta: { align: "right", className: "w-16" },
            cell: ({ row }) => <span className="num text-mut">{row.original.row}</span>,
          } satisfies ColumnDef<TableRow>,
        ]),
    {
      id: "name",
      header: "이름",
      enableSorting: false,
      cell: ({ row }) => (row.original.name ? <span className="font-bold">{row.original.name}</span> : <span className="text-mut">(이름 없음)</span>),
    },
    {
      id: "birth",
      header: "생년월일",
      enableSorting: false,
      cell: ({ row }) => <span className="num">{row.original.birth || <span className="text-mut">비어 있음</span>}</span>,
    },
    { id: "detail", header: DETAIL_HEAD[group], enableSorting: false, meta: { className: "w-3/5" }, cell: ({ row }) => row.original.detail },
  ];
  const hint = group === "error" ? "오류 줄은 올리지 않아요" : undefined;
  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-panel ring-1 ring-line">
      <DataTable fill label={label} unit={group === "error" ? "줄" : "명"} columns={columns} data={rows} getRowId={(r) => r.id} footHint={hint} empty={`${label}이 없어요`} />
    </div>
  );
}

function fileRows(group: "error" | "new" | "update", { preview, parsed }: PreviewStep): TableRow[] {
  const byRow = new Map(parsed.rows.map((r) => [r.row, r]));
  return preview.rows
    .filter((r) => r.action === group)
    .map((r) => {
      const src = byRow.get(r.row);
      return {
        id: `r${r.row}`,
        row: r.row,
        name: r.values.name ?? src?.name ?? "",
        birth: r.values.birth ? formatDay(r.values.birth) : readable(src?.birth ?? ""),
        detail: (
          <span className="block break-words">
            {group === "error" ? (
              <span className="font-semibold text-red">{r.errors.join(" ")}</span>
            ) : group === "new" ? (
              newValues(r.values)
            ) : (
              changedValues(r.values, r.before ?? {})
            )}
            {r.warnings.length > 0 && <span className="mt-0.5 block text-[13px] text-warn">{r.warnings.join(" ")}</span>}
          </span>
        ),
      };
    });
}

/** 파일에 적힌 생년월일이 날짜로 읽히면 다른 줄과 같은 모양으로. */
const readable = (birth: string) => (/^\d{4}-\d{2}-\d{2}$/.test(birth) ? formatDay(birth) : birth);

type DetailField = Exclude<keyof CustomerFields, "name" | "birth">;
const DETAIL_FIELDS: DetailField[] = ["gender", "status", "region1", "address", "phonePrimary", "phoneSecondary", "userType", "category", "note"];
const show = (k: DetailField, v: unknown) => (k === "phonePrimary" || k === "phoneSecondary" ? formatPhone(String(v)) : String(v));
const blank = (v: unknown) => v === null || v === undefined || v === "";

/** 새 고객에 넣을 값. 빈 값은 굳이 보이지 않는다. */
function newValues(values: Partial<CustomerFields>): string {
  return (
    DETAIL_FIELDS.filter((k) => !blank(values[k]))
      .map((k) => `${FIELD_LABEL[k]} ${show(k, values[k])}`)
      .join(" · ") || "이름·생년월일만"
  );
}

/** 바뀌는 칸을 '전 → 뒤'로. 비어 있던 칸은 새로 적는 것으로. */
function changedValues(values: Partial<CustomerFields>, before: Partial<CustomerFields>): string {
  return DETAIL_FIELDS.filter((k) => k in values)
    .map((k) => {
      const [from, to] = [before[k], values[k]];
      if (blank(from)) return `${FIELD_LABEL[k]} 새로 적음: ${show(k, to)}`;
      return `${FIELD_LABEL[k]} ${show(k, from)} → ${blank(to) ? "비움" : show(k, to)}`;
    })
    .join(" · ");
}
