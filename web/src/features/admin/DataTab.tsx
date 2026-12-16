import { useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useEffect, useState, type FormEvent } from "react";
import {
  backupVisits,
  exportBackup,
  purgeOldCustomers,
  purgeOldRecords,
  refreshAdmin,
  useOldCustomers,
  useOldRecords,
  type OldCustomer,
  type RecordCounts,
} from "../../api/admin";
import { exportProvisions, refreshAfterProvisionChange } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatCount, formatDay, todayKst } from "../../lib/format";
import { Field, inputClass } from "../provision/Field";
import { download } from "../stats/exports";
import { QUICK_RANGES, quickRange } from "../stats/periods";
import { defaultBackupRange, lastYearRange, provisionBackupSheet, visitBackupSheet } from "./backupSheets";
import { formatBytes, RECORD_LABEL, sumCounts } from "./labels";
import { Panel } from "./ui";

/** 예전 앱의 데이터 관리 탭: 기간 엑셀 백업, 그리고 오래된 데이터 정리. 전체 백업 파일은 새로 더했다. */
export function DataTab() {
  return (
    <div className="space-y-6">
      <ExcelBackup />
      <FullBackup />
      <OldRecords />
      <OldCustomers />
    </div>
  );
}

function ExcelBackup() {
  const [range, setRange] = useState(() => defaultBackupRange());
  const [busy, setBusy] = useState<"provisions" | "visits" | null>(null);
  const missing = !range.from || !range.to;
  const reversed = !missing && range.from > range.to;
  const invalid = missing || reversed;
  const presets = [
    ...QUICK_RANGES.map((r) => ({ label: r.label, get: () => quickRange(r.id) })),
    { label: "1년", get: () => lastYearRange() },
    { label: "기본(작년 3월~올해 2월)", get: () => defaultBackupRange() },
  ];

  async function run(kind: "provisions" | "visits") {
    if (invalid) return;
    setBusy(kind);
    try {
      if (kind === "provisions") {
        const rows = await exportProvisions({ ...range, q: "", field: "", fq: "", exact: false, sort: "date", dir: "asc" });
        if (rows.length === 0) return toastInfo("이 기간에는 제공 내역이 없어요.");
        await download(provisionBackupSheet(rows, range.from, range.to));
        toastSuccess(`제공 내역 ${formatCount(rows.length)}건을 엑셀로 내려받았어요.`);
      } else {
        const rows = await backupVisits(range.from, range.to);
        if (rows.length === 0) return toastInfo("이 기간에는 방문 기록이 없어요.");
        await download(visitBackupSheet(rows, range.from, range.to));
        toastSuccess(`방문 기록 ${formatCount(rows.length)}건을 엑셀로 내려받았어요.`);
      }
    } catch (err) {
      toastError(err, "엑셀을 만들지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Panel title="기간 엑셀 백업" description="고른 기간의 물품 제공 내역과 방문 기록을 엑셀로 내려받아요. 끝일도 포함해요.">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="기간 바로 고르기">
        {presets.map((p) => (
          <Button key={p.label} size="sm" variant="ghost" onClick={() => setRange(p.get())}>
            {p.label}
          </Button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Field id="backup-from" label="시작일">
            <input
              id="backup-from"
              type="date"
              className={inputClass(reversed)}
              value={range.from}
              max={todayKst()}
              onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))}
            />
          </Field>
        </div>
        <div className="w-44">
          <Field id="backup-to" label="끝일">
            <input
              id="backup-to"
              type="date"
              className={inputClass(reversed)}
              value={range.to}
              max={todayKst()}
              onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))}
            />
          </Field>
        </div>
        <div className="flex gap-2">
          <Button pending={busy === "provisions"} disabled={invalid || (busy !== null && busy !== "provisions")} onClick={() => run("provisions")}>
            제공 내역 백업
          </Button>
          <Button pending={busy === "visits"} disabled={invalid || (busy !== null && busy !== "visits")} onClick={() => run("visits")}>
            방문 기록 백업
          </Button>
        </div>
      </div>
      {reversed && (
        <p role="alert" className="mt-2 text-sm font-medium text-danger">
          시작일과 끝일을 확인하세요. 시작일이 끝일보다 늦을 수 없어요.
        </p>
      )}
    </Panel>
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
    if (short) return document.getElementById("backup-password")?.focus();
    if (mismatch) return document.getElementById("backup-password-again")?.focus();
    if (busy) return;
    setBusy(true);
    try {
      const { blob, filename } = await exportBackup(password);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setPassword("");
      setAgain("");
      setTried(false);
      toastSuccess(`전체 백업 파일(${formatBytes(blob.size)})을 내려받았어요. 암호는 따로 잘 적어 두세요.`);
    } catch (err) {
      toastError(err, "백업 파일을 만들지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="전체 백업 파일"
      description="모든 데이터를 암호로 잠근 파일 하나로 내려받아요. 서버 PC가 고장 났을 때 되살리는 데 써요."
    >
      <form onSubmit={submit} noValidate className="flex flex-wrap items-start gap-3">
        <div className="w-56">
          <Field id="backup-password" label="암호" hint={`${MIN_PASSWORD}자 이상`} error={tried && short ? `암호는 ${MIN_PASSWORD}자 이상으로 정하세요.` : undefined}>
            <input
              id="backup-password"
              name="backup-password"
              type="password"
              autoComplete="new-password"
              className={inputClass(tried && short)}
              value={password}
              readOnly={busy}
              aria-invalid={(tried && short) || undefined}
              aria-describedby={tried && short ? "backup-password-error" : undefined}
              onChange={(e) => setPassword(e.target.value)}
            />
          </Field>
        </div>
        <div className="w-56">
          <Field id="backup-password-again" label="암호 다시" error={tried && !short && mismatch ? "두 암호가 달라요." : undefined}>
            <input
              id="backup-password-again"
              name="backup-password-again"
              type="password"
              autoComplete="new-password"
              className={inputClass(tried && !short && mismatch)}
              value={again}
              readOnly={busy}
              aria-invalid={(tried && !short && mismatch) || undefined}
              aria-describedby={tried && !short && mismatch ? "backup-password-again-error" : undefined}
              onChange={(e) => setAgain(e.target.value)}
            />
          </Field>
        </div>
        <Button type="submit" variant="primary" pending={busy} className="mt-7">
          백업 파일 내려받기
        </Button>
      </form>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-ink-soft">
        <li>암호를 잊으면 아무도 파일을 열 수 없어요. 암호는 파일과 따로 보관하세요.</li>
        <li>
          되살릴 때는 서버 PC에서 <code translate="no" className="rounded bg-husk px-1">pos decrypt-backup 파일이름</code>으로 풀고, 풀어 낸 파일을 pg_restore로 되살려요.
        </li>
        <li>데이터가 많으면 만드는 데 몇 분 걸릴 수 있어요. 그동안 이 화면을 닫지 마세요. 받는 동안에는 암호를 바꿀 수 없어요(처음 적은 암호로 잠가요).</li>
      </ul>
    </Panel>
  );
}

function OldRecords() {
  const qc = useQueryClient();
  const q = useOldRecords();
  const [phrase, setPhrase] = useState("");
  const [open, setOpen] = useState(false);
  /** 확인 창을 열 때의 기준일·건수. 창이 열린 동안 목록이 새로 와도 이것을 보낸다(날이 바뀌었으면 서버가 막는다). */
  const [asked, setAsked] = useState<{ cutoff: string; total: number } | null>(null);
  const data = q.data;
  const total = data ? sumCounts(data.counts) : 0;
  const ok = !!data && phrase.trim() === data.phrase;
  // 기준일이 바뀌면 적어 둔 확인 문구를 지워 새 건수를 보고 다시 적게 한다.
  const cutoff = data?.cutoff;
  useEffect(() => setPhrase(""), [cutoff]);

  return (
    <Panel
      tone="danger"
      title="3년 지난 기록 정리"
      description="기록은 3년까지 보관해요. 그보다 오래된 제공 내역·방문 기록·감사 기록 등을 지울 수 있어요. 앱이 저절로 지우지는 않아요."
    >
      {!data ? (
        q.isError ? (
          <p role="alert" className="text-danger">
            정리할 기록을 세지 못했어요. 잠시 뒤 다시 열어 보세요.
          </p>
        ) : (
          <p className="text-ink-soft">세는 중…</p>
        )
      ) : total === 0 ? (
        <p id="old-records-status" tabIndex={-1} className="text-ink-soft outline-none">
          {formatDay(data.cutoff)} 이전 기록이 없어 정리할 것이 없어요.
        </p>
      ) : (
        <>
          <p>
            <strong>{formatDay(data.cutoff)}</strong> 이전 기록 <strong className="num">{formatCount(total)}</strong>건
          </p>
          <dl className="mt-2 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
            {(Object.keys(RECORD_LABEL) as (keyof RecordCounts)[])
              .filter((k) => data.counts[k] > 0)
              .map((k) => (
                <div key={k} className="flex justify-between gap-3">
                  <dt className="text-ink-soft">{RECORD_LABEL[k]}</dt>
                  <dd className="num font-semibold">{formatCount(data.counts[k])}건</dd>
                </div>
              ))}
          </dl>
          <p className="mt-4 text-sm font-semibold text-danger-strong">지운 기록은 되돌릴 수 없어요. 먼저 엑셀 백업이나 전체 백업 파일을 받아 두세요.</p>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div className="w-64">
              <Field id="purge-phrase" label={`확인 문구 ${data.phrase} 입력`}>
                <input
                  id="purge-phrase"
                  autoComplete="off"
                  spellCheck={false}
                  translate="no"
                  placeholder={data.phrase}
                  className={inputClass(false)}
                  value={phrase}
                  onChange={(e) => setPhrase(e.target.value)}
                />
              </Field>
            </div>
            <Button
              variant="danger"
              disabled={!ok}
              onClick={() => {
                setAsked({ cutoff: data.cutoff, total });
                setOpen(true);
              }}
            >
              기록 정리
            </Button>
          </div>
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="3년 지난 기록 정리"
            description={asked ? `${formatDay(asked.cutoff)} 이전 기록 ${formatCount(asked.total)}건을 영구히 지워요. 되돌릴 수 없어요.` : ""}
            confirmLabel="영구 삭제"
            destructive
            // 실패하면(날짜가 바뀌어 기준일이 달라진 경우 등) 창 안에 이유가 뜨고, 새로 센 숫자가 뒤에 보인다.
            onConfirm={async () => {
              try {
                const r = await purgeOldRecords(asked!.cutoff, phrase.trim());
                setPhrase("");
                toastSuccess(`정리했어요: 제공 ${formatCount(r.deleted.provisions)}건, 방문 ${formatCount(r.deleted.visits)}건 등 모두 ${formatCount(sumCounts(r.deleted))}건`);
              } finally {
                await Promise.all([refreshAdmin(qc), refreshAfterProvisionChange(qc)]);
              }
            }}
            restoreFocus={() => focusFirst("purge-phrase", "old-records-status")}
          />
        </>
      )}
    </Panel>
  );
}

const MAX_PICK = 500;

/** 확인 창에 이름을 몇 명까지 보여 준다. */
function namesOf(list: OldCustomer[]): string {
  const head = list.slice(0, 3).map((c) => c.name);
  return list.length > 3 ? `${head.join(", ")} 외 ${formatCount(list.length - 3)}명(모두 ${formatCount(list.length)}명)` : head.join(", ");
}

/** 있는 것 중 처음 것에 초점을 둔다(확인 창을 연 버튼이 사라졌을 때). */
function focusFirst(...ids: string[]) {
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el && !(el as HTMLButtonElement).disabled) return el.focus();
  }
}

function OldCustomers() {
  const qc = useQueryClient();
  const q = useOldCustomers();
  /** 고른 고객과 고를 때의 판. 목록이 새로 와서 판이 달라진 고객은 고르지 않은 것으로 본다(다시 확인하고 고르게). */
  const [selected, setSelected] = useState<Map<number, string>>(new Map());
  const [open, setOpen] = useState(false);
  /** 확인 창을 열 때 고른 고객과 기준일. 창에 보인 그대로 보낸다. */
  const [asked, setAsked] = useState<{ cutoff: string; customers: OldCustomer[] } | null>(null);
  const data = q.data;
  const rows = data?.customers ?? [];
  const isPicked = (c: OldCustomer) => selected.get(c.id) === c.version;
  const picked = rows.filter(isPicked);
  const allPicked = rows.length > 0 && rows.slice(0, MAX_PICK).every(isPicked);
  // 고른 뒤 정보가 바뀌었거나 명단에서 빠진 고객(고르기가 풀림).
  const dropped = selected.size - picked.length;

  const columns: ColumnDef<OldCustomer>[] = [
    {
      id: "pick",
      enableSorting: false,
      meta: { className: "w-10" },
      header: () => (
        <input
          type="checkbox"
          aria-label={rows.length > MAX_PICK ? `목록 앞 ${MAX_PICK}명 고르기` : "고객 모두 고르기"}
          className="size-4 accent-leaf"
          checked={allPicked}
          disabled={rows.length === 0}
          onChange={(e) => setSelected(e.target.checked ? new Map(rows.slice(0, MAX_PICK).map((c) => [c.id, c.version])) : new Map())}
        />
      ),
      cell: ({ row }) => (
        <input
          type="checkbox"
          aria-label={`${row.original.name} 고르기`}
          className="size-4 accent-leaf"
          checked={isPicked(row.original)}
          disabled={!isPicked(row.original) && picked.length >= MAX_PICK}
          onChange={(e) =>
            setSelected((s) => {
              // 판이 달라진 채 남은 것은 여기서 털어 낸다.
              const n = new Map([...s].filter(([id, v]) => rows.some((c) => c.id === id && c.version === v)));
              if (e.target.checked) n.set(row.original.id, row.original.version);
              else n.delete(row.original.id);
              return n;
            })
          }
        />
      ),
    },
    // 정렬하지 않는다: '목록 앞 500명 고르기'가 보이는 순서(서버 순서, 오래된 것부터)와 같아야 한다.
    { id: "name", header: "이름", enableSorting: false, cell: ({ row }) => <span className="font-semibold">{row.original.name}</span> },
    { id: "birth", header: "생년월일", enableSorting: false, cell: ({ row }) => <span className="num">{formatDay(row.original.birth)}</span> },
    { id: "status", header: "상태", enableSorting: false, cell: ({ row }) => row.original.status },
    {
      id: "lastVisit",
      enableSorting: false,
      header: "마지막 방문·제공",
      cell: ({ row }) => <span className="num">{row.original.lastVisit ? formatDay(row.original.lastVisit) : "기록 없음"}</span>,
    },
  ];

  return (
    <Panel
      tone="danger"
      title="오래된 비활성 고객 정리"
      description="중단·제외·사망 상태로, 마지막 방문·제공(둘 다 없으면 등록일)이 3년 넘은 고객이에요. 지우면 고객 정보는 사라지고, 그 고객의 제공 내역은 이름·생년월일만 남은 채 그대로 있어요."
    >
      {!data ? (
        q.isError ? (
          <p role="alert" className="text-danger">
            고객 목록을 불러오지 못했어요. 잠시 뒤 다시 열어 보세요.
          </p>
        ) : (
          <p className="text-ink-soft">불러오는 중…</p>
        )
      ) : data.total === 0 ? (
        <p id="old-customers-status" tabIndex={-1} className="text-ink-soft outline-none">
          정리할 고객이 없어요.
        </p>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <p id="old-customers-status" tabIndex={-1} className="mr-auto outline-none">
              <strong className="num">{formatCount(data.total)}</strong>명
              {data.total > rows.length && <span className="text-ink-soft"> (먼저 {formatCount(rows.length)}명만 보여요)</span>}
              {dropped > 0 && (
                <span role="status" className="block text-sm text-danger">
                  고른 뒤 정보가 바뀌었거나 명단에서 빠진 {formatCount(dropped)}명은 고르기를 풀었어요. 다시 확인하고 고르세요.
                </span>
              )}
            </p>
            {picked.length > 0 && (
              <Button
                variant="danger"
                size="sm"
                onClick={() => {
                  setAsked({ cutoff: data.cutoff, customers: picked });
                  setOpen(true);
                }}
              >
                고른 {formatCount(picked.length)}명 삭제
              </Button>
            )}
          </div>
          <DataTable label="오래된 비활성 고객" columns={columns} data={rows} getRowId={(c) => String(c.id)} refreshing={q.isFetching} />
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            title="고객 삭제"
            description={asked ? `${namesOf(asked.customers)}을(를) 지워요. 되돌릴 수 없어요.` : ""}
            confirmLabel="삭제"
            destructive
            onConfirm={async () => {
              try {
                const r = await purgeOldCustomers(
                  asked!.cutoff,
                  asked!.customers.map((c) => ({ id: c.id, version: c.version })),
                );
                setSelected(new Map());
                toastSuccess(
                  r.skipped > 0
                    ? `${formatCount(r.deleted)}명을 지웠어요. ${formatCount(r.skipped)}명은 그사이 방문했거나 정보가 바뀌어 남겼어요.`
                    : `${formatCount(r.deleted)}명을 지웠어요.`,
                );
              } finally {
                await Promise.all([refreshAdmin(qc), refreshAfterProvisionChange(qc)]);
              }
            }}
            restoreFocus={() => focusFirst("old-customers-status")}
          />
        </>
      )}
    </Panel>
  );
}
