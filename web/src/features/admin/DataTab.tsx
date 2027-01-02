import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { backupVisits, changeBackupTime, exportBackup, purgeOldData, refreshAdmin, useAutoBackup, useOldData, type OldCustomer, type OldData, type RecordCounts } from "../../api/admin";
import { ApiError } from "../../api/client";
import { myTurn } from "../../api/turn";
import { exportProvisions, refreshAfterProvisionChange } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DateRangePicker } from "../../components/DateRangePicker";
import { ErrorBox } from "../../components/ErrorBox";
import { Field, inputClass } from "../../components/Field";
import { Segmented } from "../../components/Segmented";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatCount, formatDay } from "../../lib/format";
import { saveBlob } from "../../lib/saveBlob";
import { useToday } from "../../lib/useToday";
import { download } from "../stats/exports";
import { FISCAL_RANGES, QUICK_RANGES, quickRange, visitRange, type FiscalRange } from "../stats/periods";
import { firstBackupPreset, lastYearRange, provisionBackupSheet, visitBackupSheet } from "./backupSheets";
import { BackupLine } from "./BackupLine";
import { CleanupDetail } from "./CleanupDetail";
import { backupTimeSaved, formatBytes, RECORD_LABEL, sumCounts } from "./labels";
import { Card, Hint, Quiet, Skeleton, toastFailed, WarnBox } from "./ui";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 데이터 관리(AD-14~16): 위는 백업(기간 엑셀, 매일 자동 백업, 전체 백업 파일), 아래는 지우는 일(3년 지난 기록과 오래된 비활성 고객). */
export function DataTab() {
  return (
    <div className="-m-1 grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-1 min-[1680px]:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-4">
        <ExcelBackup />
        <AutoBackupCard />
      </div>
      <FullBackup />
      <OldDataCard />
    </div>
  );
}

type Preset = (typeof QUICK_RANGES)[number]["id"] | "year" | FiscalRange;
const PRESETS: { value: Preset; label: string; get: (today: string) => { from: string; to: string } }[] = [
  ...QUICK_RANGES.map((r) => ({ value: r.id, label: r.label, get: (today: string) => quickRange(r.id, today) })),
  { value: "year", label: "1년", get: lastYearRange },
  ...FISCAL_RANGES.map((r) => ({ value: r.id, label: r.label, get: (today: string) => visitRange(r.id, today) })),
];

function ExcelBackup() {
  const [today, look] = useToday();
  const [{ range, preset }, setPicked] = useState<{ range: { from: string; to: string }; preset: Preset | "" }>(() => {
    const first = firstBackupPreset(today);
    return { range: visitRange(first, today), preset: first };
  });
  /** 바로 고르기에서 고른 것. 날짜를 직접 바꾸거나, 자정을 넘겨 그 이름의 날짜가 달라지면 비워 다시 고를 수 있게 한다. 고른 날짜는 그대로다. */
  const live = preset && PRESETS.find((p) => p.value === preset)!.get(today);
  const shown = live && live.from === range.from && live.to === range.to ? preset : "";
  const [busy, setBusy] = useState<"provisions" | "visits" | null>(null);
  const invalid = range.from > range.to;
  async function run(kind: "provisions" | "visits") {
    if (invalid || busy) return;
    setBusy(kind);
    // 받는 사이 화면이 잠겼으면 결과는 이 직원이 돌아온 뒤에 알린다.
    const back = myTurn();
    try {
      if (kind === "provisions") {
        const rows = await exportProvisions({ ...range, q: "", field: "", exact: false, sort: "date", dir: "asc" });
        if (rows.length === 0) return toastInfo("이 기간에는 제공 내역이 없어요.");
        await download(provisionBackupSheet(rows, range.from, range.to));
        await back();
        toastSuccess(`제공 내역 ${formatCount(rows.length)}건을 엑셀로 내려받았어요.`);
      } else {
        const rows = await backupVisits(range.from, range.to);
        if (rows.length === 0) return toastInfo("이 기간에는 방문 기록이 없어요.");
        await download(visitBackupSheet(rows, range.from, range.to));
        await back();
        toastSuccess(`방문 기록 ${formatCount(rows.length)}건을 엑셀로 내려받았어요.`);
      }
    } catch (err) {
      await back();
      toastError(err, "엑셀을 만들지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card title="기간 엑셀 백업" description="고른 기간의 물품 제공 내역과 방문 기록을 엑셀로 내려받아요. 끝일도 포함해요.">
      {/* 글자를 크게 켜면 한 줄에 다 안 들어갈 수 있어 이 줄만 옆으로 넘긴다. */}
      <div className="-m-1 overflow-x-auto p-1">
        <Segmented<Preset | "">
          label="기간 바로 고르기"
          hideLabel
          value={shown}
          options={PRESETS}
          onChange={(v) => v && setPicked({ range: PRESETS.find((p) => p.value === v)!.get(look()), preset: v })}
        />
      </div>
      <DateRangePicker
        value={range}
        onChange={(r) => setPicked({ range: r, preset: "" })}
      />
      <div className="flex flex-wrap items-center gap-2.5">
        <Button icon="dl" pending={busy === "provisions"} disabled={invalid || busy === "visits"} onClick={() => void run("provisions")}>
          제공 내역 백업
        </Button>
        <Button icon="dl" pending={busy === "visits"} disabled={invalid || busy === "provisions"} onClick={() => void run("visits")}>
          방문 기록 백업
        </Button>
        {/* 오류는 안내가 있던 자리에. 줄을 새로 끼우면 단추가 아래로 밀린다. */}
        {invalid ? (
          <p role="alert" className="text-[13px] font-semibold text-red">
            시작일과 끝일을 확인하세요. 시작일이 끝일보다 늦을 수 없어요.
          </p>
        ) : (
          <Hint>엑셀에는 이번 제공 비고 칸도 들어가요.</Hint>
        )}
      </div>
    </Card>
  );
}

/** 매일 자동 백업의 시각과 마지막 결과(#106). */
function AutoBackupCard() {
  const qc = useQueryClient();
  const q = useAutoBackup();
  const b = q.data;
  /** 고치는 중인 시각. from은 고치기 시작할 때 보던 것이라, 그사이 다른 책임자가 바꿨으면 서버가 막는다. */
  const [edit, setEdit] = useState<{ from: string; at: string } | null>(null);
  const [saving, setSaving] = useState(false);
  /** 고치기를 마치면 초점을 「시각 바꾸기」로 돌려준다. */
  const [back, setBack] = useState(false);
  const close = () => {
    setEdit(null);
    setBack(true);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!edit?.at || edit.at === edit.from || saving) return;
    setSaving(true);
    try {
      toastSuccess(backupTimeSaved(edit.at, await changeBackupTime(qc, edit.from, edit.at)));
      close();
    } catch (err) {
      const stale = err instanceof ApiError && err.code === "STALE";
      toastFailed(err, "시각을 바꾸지 못했어요.", stale);
      if (stale) {
        await q.refetch();
        close();
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card
      title="매일 자동 백업"
      aside={
        b?.at &&
        !edit && (
          <Button size="sm" autoFocus={back} onClick={() => setEdit({ from: b.at!, at: b.at! })}>
            시각 바꾸기
          </Button>
        )
      }
    >
      {!b ? (
        q.isError ? (
          <ErrorBox title="자동 백업을 불러오지 못했어요" onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : (
          <Skeleton rows={2} />
        )
      ) : (
        <>
          {edit ? (
            <form
              noValidate
              className="flex flex-wrap items-end gap-2"
              onSubmit={(e) => void save(e)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && !saving) close();
              }}
            >
              <Field id="backup-at" label="백업할 시각">
                <input
                  id="backup-at"
                  name="backup-at"
                  type="time"
                  autoFocus
                  className={inputClass(false, "num w-[150px]!")}
                  value={edit.at}
                  readOnly={saving}
                  onChange={(e) => setEdit({ ...edit, at: e.target.value })}
                />
              </Field>
              <Button className="h-11.5!" disabled={saving} onClick={close}>
                취소
              </Button>
              <Button type="submit" variant="primary" className="h-11.5!" disabled={!edit.at || edit.at === edit.from} pending={saving}>
                저장
              </Button>
            </form>
          ) : (
            b.at && (
              <p className="num text-[15px]">
                매일 <b className="text-[26px] tracking-[-0.02em] text-forest">{b.at}</b>에 메인 PC가 백업해요.
              </p>
            )
          )}
          <BackupLine b={b} />
          {/* 새로 받지 못했으면 위의 줄은 지난번에 본 것이다. 오늘 화면처럼 그대로 두고 알린다. */}
          {q.isError && (
            <p role="alert" className="-mt-1 flex flex-wrap items-center gap-1 text-[13.5px] text-red">
              지금 상태를 불러오지 못했어요. 위는 지난번에 본 것이에요.
              <Button size="sm" variant="quiet" icon="refresh" pending={q.isFetching} onClick={() => void q.refetch()}>
                다시 불러오기
              </Button>
            </p>
          )}
          <Hint>
            {b.at
              ? "그 시각에 메인 PC가 켜져 있어야 해요. 꺼져 있었으면 켠 뒤에 한 번 해요. \n자동 백업은 최근 30일 치를 모두 두고, 그 전은 1년까지 매달 하나씩만 남겨요. 직접 받은 백업은 지우지 않아요."
              : "메인 PC의 설정 파일(pos.env)에 백업 폴더(BACKUP_DIR)와 암호(BACKUP_PASSWORD)를 적고 앱을 다시 시작하면 켜져요."}
          </Hint>
        </>
      )}
    </Card>
  );
}

const MIN_PASSWORD = 8;

function FullBackup() {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const short = password.length < MIN_PASSWORD;
  const mismatch = again !== password;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    // 틀린 첫 칸으로 초점을 옮긴다.
    if (busy) return;
    if (short) return document.getElementById("backup-password")?.focus();
    if (mismatch) return document.getElementById("backup-password-again")?.focus();
    setBusy(true);
    // 받는 데 몇 분이 걸려 그사이 잠기기도 한다. 파일은 바로 내려받고, 결과는 이 직원이 돌아온 뒤에 알린다.
    const back = myTurn();
    try {
      const { blob, filename } = await exportBackup(password);
      saveBlob(blob, filename);
      setPassword("");
      setAgain("");
      setTried(false);
      await back();
      toastSuccess(`전체 백업 파일(${formatBytes(blob.size)})을 내려받았어요. 암호는 따로 잘 적어 두세요.`);
    } catch (err) {
      await back();
      toastError(err, "백업 파일을 만들지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setBusy(false);
    }
  }

  const shortError = tried && short ? `암호는 ${MIN_PASSWORD}자 이상으로 정하세요.` : undefined;
  const againError = tried && !short && mismatch ? "두 암호가 달라요." : undefined;
  const field = (id: string, label: string, hint: string | undefined, value: string, set: (v: string) => void, error: string | undefined) => (
    <Field id={id} label={label} hint={hint} error={error}>
      <input
        id={id}
        name={id}
        type="password"
        autoComplete="new-password"
        className={inputClass(!!error)}
        value={value}
        readOnly={busy}
        aria-invalid={!!error || undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );

  return (
    <Card title="전체 백업 파일" description="모든 데이터를 암호로 잠근 파일 하나로 내려받아요. 메인 PC가 고장 났을 때 되살리는 데 써요.">
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-3">
        <div className="grid grid-cols-2 items-start gap-3">
          {field("backup-password", "암호", `${MIN_PASSWORD}자 이상`, password, setPassword, shortError)}
          {field("backup-password-again", "암호 다시", undefined, again, setAgain, againError)}
        </div>
        <ul className="list-disc pl-[18px] text-[13.5px] leading-[1.6] text-mut">
          <li>암호를 잊으면 아무도 파일을 열 수 없어요. 암호는 파일과 따로 보관하세요.</li>
          <li>
            되살리기는 메인 PC에서{" "}
            <code translate="no" className="rounded-key bg-chip px-1.5 py-px">
              pos decrypt-backup 파일이름
            </code>
            으로 푼 뒤 pg_restore로 해요. 앱 화면에는 없어요.
          </li>
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" variant="primary" icon="dl" pending={busy}>
            백업 파일 내려받기
          </Button>
          {busy && <Hint>데이터가 많으면 몇 분 걸릴 수 있어요. 그동안 이 화면을 닫지 마세요.</Hint>}
        </div>
      </form>
    </Card>
  );
}

const PHRASE_ID = "purge-phrase";
const NONE_ID = "old-data-none";

/** 큰 종류 두 개의 수. 예: "물품 제공 내역 812건, 방문 기록 377건 등 " */
function topKinds(counts: RecordCounts): string {
  const some = (Object.keys(RECORD_LABEL) as (keyof RecordCounts)[]).filter((k) => counts[k] > 0).sort((a, b) => counts[b] - counts[a]);
  const text = some.slice(0, 2).map((k) => `${RECORD_LABEL[k]} ${formatCount(counts[k])}건`).join(", ");
  return some.length > 2 ? `${text} 등 ` : `${text}, 모두 `;
}

/** "유하람, 진새벽 외 3명" */
function namesOf(first: readonly OldCustomer[], total: number): string {
  const head = first.slice(0, 2).map((c) => c.name);
  return `${head.join(", ")}${total > head.length ? ` 외 ${formatCount(total - head.length)}명` : ""}`;
}

const and = (records: number, customers: number, sep: string) =>
  [records > 0 && `기록 ${formatCount(records)}건`, customers > 0 && `고객 ${formatCount(customers)}명`].filter(Boolean).join(sep);
/** 기록 없이 고객만 있으면 '이전'은 말이 되지 않는다. */
const since = (cutoff: string, records: number) => `${formatDay(cutoff)} ${records > 0 ? "이전" : "기준"}`;

/** 3년 지난 기록과, 3년간 오지 않은 중단·제외·사망 고객을 함께 지운다(#45). 지원 중인 고객은 남고, 저절로 지우지 않는다. */
function OldDataCard() {
  const qc = useQueryClient();
  const q = useOldData();
  const data = q.data;
  const [phrase, setPhrase] = useState("");
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState(false);
  /** 확인 창을 열 때 본 것. 창이 열린 동안 목록이 새로 와도 이것을 보낸다(날이 바뀌었거나 고객이 달라졌으면 서버가 막거나 남긴다). */
  const [asked, setAsked] = useState<OldData | null>(null);
  // 기준일이 바뀌면 적어 둔 확인 문구를 지워 새 건수를 보고 다시 적게 한다.
  const cutoff = data?.cutoff;
  useChangeEffect(() => setPhrase(""), [cutoff]);

  const records = data ? sumCounts(data.counts) : 0;
  const customers = data?.customers.total ?? 0;

  const matches = !!data && phrase.trim() === data.phrase;

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!data || !matches) return;
    setAsked(data);
    setOpen(true);
  }

  async function purge() {
    try {
      const r = await purgeOldData(asked!.cutoff, phrase.trim(), asked!.customers.targets);
      setPhrase("");
      const { deleted, skipped } = r.customers;
      const done = `정리했어요: 기록 ${formatCount(sumCounts(r.deleted))}건, 고객 ${formatCount(deleted)}명`;
      toastSuccess(skipped > 0 ? `${done}. ${formatCount(skipped)}명은 그사이 방문했거나 정보가 바뀌어 남겼어요.` : done);
    } catch (err) {
      toastFailed(err, "정리하지 못했어요.");
    } finally {
      await Promise.all([refreshAdmin(qc), refreshAfterProvisionChange(qc)]);
    }
  }

  const askedRecords = asked ? sumCounts(asked.counts) : 0;
  const askedCustomers = asked?.customers.total ?? 0;
  return (
    <Card
      title="3년 지난 기록 정리"
      description={
        "기록은 3년까지 보관해요. 그보다 오래된 기록과, 중단 · 제외 · 사망 상태로 3년간 방문이 없는 고객을 함께 지울 수 있어요. \n지원 중인 고객은 방문이 없어도 남아요. 앱이 저절로 지우지는 않아요."
      }
      className="min-[1680px]:col-span-2"
    >
      {!data ? (
        q.isError ? (
          <ErrorBox title="정리할 기록을 세지 못했어요" onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : (
          <Skeleton rows={3} />
        )
      ) : records === 0 && customers === 0 ? (
        <Quiet id={NONE_ID} icon="check">
          {formatDay(data.cutoff)} 이전 기록과 정리할 고객이 없어요.
        </Quiet>
      ) : (
        <div className="grid items-start gap-x-7 gap-y-4 min-[1440px]:grid-cols-[minmax(0,1fr)_minmax(0,520px)]">
          <div className="flex min-w-0 flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b className="num text-[17px] text-forest">
                {since(data.cutoff, records)} {and(records, customers, " · ")}
              </b>
              <Button size="sm" onClick={() => setDetail(true)}>
                자세히 보기
              </Button>
            </div>
            <dl className="grid grid-cols-3 gap-x-3.5 gap-y-1.5 text-[13.5px] text-mut [&_dd]:num [&_dd]:font-bold [&>div]:flex [&>div]:flex-wrap [&>div]:gap-x-1.5">
              {(Object.keys(RECORD_LABEL) as (keyof RecordCounts)[])
                .filter((k) => data.counts[k] > 0)
                .map((k) => (
                  <div key={k}>
                    <dt>{RECORD_LABEL[k]}</dt>
                    <dd className="text-ink">{formatCount(data.counts[k])}</dd>
                  </div>
                ))}
              {customers > 0 && (
                <div className="text-red">
                  <dt>지울 고객</dt>
                  <dd>{formatCount(customers)}명</dd>
                </div>
              )}
            </dl>
            {customers > 0 && (
              <ul aria-label="지울 고객" className="mt-1 flex flex-wrap gap-2 text-[13.5px] text-ink2">
                {data.customers.first.map((c) => (
                  <li key={c.id} className="num rounded-ctl-sm bg-redbg2 px-2.5 py-[5px]">
                    <b>{c.name}</b> {c.birth ? formatDay(c.birth) : "생년월일 없음"} · {c.status}
                  </li>
                ))}
                {customers > data.customers.first.length && <li className="px-1 py-[5px] text-mut">외 {formatCount(customers - data.customers.first.length)}명</li>}
              </ul>
            )}
            {!!data.customers.more && (
              <p className="num text-[13.5px] text-mut">한 번에 {formatCount(customers)}명까지 지워요. 남은 {formatCount(data.customers.more)}명과 그 기록은 정리한 뒤 이어서 지울 수 있어요.</p>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-3.5">
            <WarnBox>{"지운 기록과 고객은 되돌릴 수 없어요. \n먼저 엑셀 백업이나 전체 백업 파일을 받아 두세요."}</WarnBox>
            <form onSubmit={submit} noValidate className="flex flex-col gap-1.5">
              <Field id={PHRASE_ID} label="확인 문구">
                <div className="flex items-center gap-2">
                  <input
                    id={PHRASE_ID}
                    name={PHRASE_ID}
                    autoComplete="off"
                    spellCheck={false}
                    translate="no"
                    className={inputClass(false)}
                    value={phrase}
                    aria-describedby={`${PHRASE_ID}-hint`}
                    onChange={(e) => setPhrase(e.target.value)}
                  />
                  <Button type="submit" variant="danger" className="h-11.5!" disabled={!matches}>
                    기록 정리
                  </Button>
                </div>
              </Field>
              <div id={`${PHRASE_ID}-hint`}>
                <Hint>칸에 {data.phrase}를 적어야 단추가 눌려요.</Hint>
              </div>
            </form>
          </div>
        </div>
      )}
      {asked && (
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          wide
          destructive
          title={`${since(asked.cutoff, askedRecords)} ${and(askedRecords, askedCustomers, "과 ")}을 영구히 지울까요?`}
          description={
            <span className="keep-lines">
              {[
                askedRecords > 0 && `${topKinds(asked.counts)}기록 ${formatCount(askedRecords)}건`,
                askedCustomers > 0 && `3년간 방문이 없는 중단 · 제외 · 사망 고객 ${formatCount(askedCustomers)}명(${namesOf(asked.customers.first, askedCustomers)})`,
              ]
                .filter(Boolean)
                .join("과, \n")}
              이에요.
            </span>
          }
          confirmLabel="영구 삭제"
          onConfirm={purge}
          // 정리하고 나면 문구 칸과 단추가 사라지므로 남은 안내로.
          restoreFocus={() => (document.getElementById(PHRASE_ID) ?? document.getElementById(NONE_ID))?.focus()}
        >
          <WarnBox>되돌릴 수 없어요. 지원 중인 고객은 지우지 않아요.</WarnBox>
        </ConfirmDialog>
      )}
      {data && <CleanupDetail open={detail} onOpenChange={setDetail} data={data} />}
    </Card>
  );
}
