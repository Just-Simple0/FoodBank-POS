import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import {
  createCustomer,
  customersKey,
  deleteCustomer,
  STATUSES,
  updateCustomer,
  useCustomer,
  type Applied,
  type CustomerDetail,
  type CustomerFields,
} from "../../api/customers";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { Note } from "../../components/Note";
import { toastSuccess } from "../../components/toast";
import { formatDay, todayKst } from "../../lib/format";
import { Field, inputClass } from "../../components/Field";
import { Choice } from "./Choice";
import { emptyForm, formOf, validate, type CustomerForm, type FormErrors } from "./form";

export type EditorTarget = { kind: "new" } | { kind: "edit"; id: number };

const REQUESTED = "승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.";

type Problem =
  | { kind: "duplicate"; ids: number[]; fields: CustomerFields }
  | { kind: "stale" }
  | { kind: "error"; message: string };

/** 고객 추가·고치기 창. 담당자가 저장하면 승인 요청이 된다. */
export function CustomerEditor({
  target,
  manager,
  onClose,
  onOpen,
  restoreFocus,
}: {
  target: EditorTarget | null;
  manager: boolean;
  onClose: () => void;
  /** 다른 고객의 고치기 창으로 바꾼다(중복 안내에서). */
  onOpen: (id: number) => void;
  /** 닫힌 뒤 초점을 둘 곳(전체 찾기에서 열었을 때 원래 칸으로). 없으면 연 버튼으로. */
  restoreFocus?: () => void;
}) {
  const qc = useQueryClient();
  const editId = target?.kind === "edit" ? target.id : null;
  const detail = useCustomer(editId);
  const [form, setForm] = useState<CustomerForm>(emptyForm);
  /** 입력칸을 채운 때의 값과 판(version). 저장은 이 판으로 한다(그사이 다른 자리에서 고쳤으면 STALE). */
  const [base, setBase] = useState<{ form: CustomerForm; version: string | null } | null>(null);
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [pending, setPending] = useState(false);
  // 저장 중에는 입력을 받지 않는다. 늦게 온 답(중복 안내·저장 완료)이 화면과 다른 값에 대한 것이 되지 않게.
  const saving = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  // 새 정보를 받아 오는 동안에는 입력·저장을 막는다. 받아 온 값으로 채울 때 그사이 적은 값이 사라지지 않게.
  const reloading = useRef(false);
  const [reloadPending, setReloadPending] = useState(false);
  const currentKey = useRef<string | null>(null);

  function seed(key: string, c: CustomerDetail | null) {
    const f = c ? formOf(c) : emptyForm();
    setForm(f);
    setBase({ form: f, version: c?.version ?? null });
    setLoadedFrom(key);
    setErrors({});
    setProblem(null);
  }

  // 창을 열 때, 고객을 바꿀 때만 입력칸을 새로 채운다. 창을 연 동안 고객 정보를 다시 받아 와도 고친 내용을 덮지 않는다.
  // 캐시에 남은 옛 정보로 채우지 않게, 이 창에서 새로 받아 오기에 성공한 뒤에 처음 채운다(실패하면 다시 받을 때까지 기다린다).
  const editKey = target?.kind === "edit" ? `edit:${target.id}` : null;
  currentKey.current = editKey;
  const freshDetail = detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching;
  const sourceKey = target ? (target.kind === "new" ? "new" : loadedFrom === editKey || freshDetail ? editKey : null) : null;
  useEffect(() => {
    if (!sourceKey || sourceKey === loadedFrom) return;
    seed(sourceKey, target?.kind === "edit" ? (detail.data ?? null) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, loadedFrom]);
  useEffect(() => {
    if (!target) {
      setLoadedFrom(null);
      setBase(null);
    }
  }, [target]);

  const dirty = base !== null && loadedFrom !== null && JSON.stringify(form) !== JSON.stringify(base.form);
  const set = <K extends keyof CustomerForm>(k: K, v: CustomerForm[K]) => {
    if (saving.current || reloading.current) return;
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
    // 중복 안내는 그때 값에 대한 것이라, 고치면 지운다(다시 저장하면 지금 값으로 다시 확인).
    setProblem((p) => (p?.kind === "duplicate" ? null : p));
  };

  function finish(r: Applied<unknown>, doneMessage: string) {
    void qc.invalidateQueries({ queryKey: customersKey });
    toastSuccess(r.kind === "requested" ? REQUESTED : doneMessage);
    onClose();
  }

  async function save(allowDuplicate = false, fieldsOverride?: CustomerFields) {
    if (pending || reloading.current || !target) return;
    let fields = fieldsOverride;
    if (!fields) {
      const v = validate(form, todayKst());
      setErrors(v.errors);
      if (!v.fields) {
        const first = Object.keys(v.errors)[0];
        if (first) document.getElementById(`customer-${first}`)?.focus();
        return;
      }
      fields = v.fields;
    }
    saving.current = true;
    setPending(true);
    setProblem(null);
    try {
      if (target.kind === "new") {
        finish(await createCustomer(fields, allowDuplicate), "고객을 추가했어요.");
      } else {
        if (!base?.version) return;
        finish(await updateCustomer(target.id, base.version, fields, allowDuplicate), "고객 정보를 저장했어요.");
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "DUPLICATE") {
        const ids = Array.isArray(err.details?.customerIds) ? (err.details.customerIds as number[]) : [];
        setProblem({ kind: "duplicate", ids, fields });
      } else if (err instanceof ApiError && err.code === "STALE") {
        setProblem({ kind: "stale" });
      } else if (err instanceof ApiError && err.code === "NO_CHANGES") {
        toastSuccess("바뀐 내용이 없어요.");
        onClose();
      } else {
        setProblem({ kind: "error", message: err instanceof ApiError ? err.message : "저장하지 못했어요. 잠시 뒤 다시 시도하세요." });
      }
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  async function reload() {
    if (target?.kind !== "edit" || reloading.current) return;
    const key = `edit:${target.id}`;
    reloading.current = true;
    setReloadPending(true);
    try {
      const r = await detail.refetch();
      // 그사이 창을 닫거나 다른 고객으로 바꿨으면 채우지 않는다.
      if (currentKey.current !== key) return;
      // 다시 받아 오기에 실패하면 남아 있는 옛 캐시로 채우지 않는다(적던 내용을 지우고 옛 판으로 돌아가므로).
      if (r.status === "success" && r.data) {
        seed(key, r.data);
        requestAnimationFrame(() => nameRef.current?.focus());
      } else setProblem({ kind: "error", message: "고객 정보를 불러오지 못했어요. 잠시 뒤 다시 시도하세요." });
    } finally {
      reloading.current = false;
      setReloadPending(false);
    }
  }

  function requestClose() {
    if (pending) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  const open = target !== null;
  const isNew = target?.kind === "new";
  // 채운 뒤에 다시 받아 오기가 실패해도 고치던 입력은 그대로 둔다.
  const loadFailed = !isNew && loadedFrom !== editKey && detail.isError;
  const loading = !isNew && loadedFrom !== editKey && !detail.isError;
  const title = isNew ? "고객 추가" : "고객 정보";
  const saveLabel = manager ? (isNew ? "추가" : "저장") : "승인 요청";

  return (
    <>
      <Modal
        open={open}
        onOpenChange={(o) => !o && requestClose()}
        title={title}
        description={manager ? undefined : "저장하면 책임자에게 승인 요청이 가요."}
        className="w-[min(94vw,42rem)]"
        initialFocus={() => nameRef.current}
        restoreFocus={restoreFocus}
        footer={
          !loading &&
          !loadFailed && (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div>
                {!isNew && (
                  <Button variant="quiet" className="text-red hover:bg-redbg hover:text-red2" disabled={reloadPending} onClick={() => setConfirmDelete(true)}>
                    {manager ? "고객 지우기" : "삭제 요청"}
                  </Button>
                )}
              </div>
              <div className="flex gap-2">
                <Button onClick={requestClose}>취소</Button>
                <Button variant="primary" pending={pending} disabled={reloadPending} onClick={() => void save()}>
                  {saveLabel}
                </Button>
              </div>
            </div>
          )
        }
      >
        {loading ? (
          <p role="status" className="py-10 text-center text-mut">
            불러오는 중…
          </p>
        ) : loadFailed ? (
          <Note tone="red" role="alert">
            {detail.error instanceof ApiError ? detail.error.message : "고객 정보를 불러오지 못했어요."}
          </Note>
        ) : (
          <form
            noValidate
            aria-busy={pending || undefined}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            className="grid gap-4 sm:grid-cols-2"
          >
            <ProblemBox
              problem={problem}
              manager={manager}
              pending={pending}
              onOpen={onOpen}
              onAllow={(fields) => void save(true, fields)}
              reloading={reloadPending}
              onReload={() => void reload()}
            />
            <fieldset disabled={reloadPending} className="contents">
            <Field id="customer-name" label="이름" error={errors.name}>
              <input
                ref={nameRef}
                id="customer-name"
                name="name"
                autoComplete="off"
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                aria-invalid={!!errors.name}
                aria-describedby={errors.name ? "customer-name-error" : undefined}
                className={inputClass(!!errors.name)}
              />
            </Field>
            <Field id="customer-birth" label="생년월일" hint="예: 1948-03-12" error={errors.birth}>
              <input
                id="customer-birth"
                name="birth"
                autoComplete="off"
                inputMode="numeric"
                placeholder="1948-03-12"
                value={form.birth}
                onChange={(e) => set("birth", e.target.value)}
                aria-invalid={!!errors.birth}
                aria-describedby={errors.birth ? "customer-birth-error" : undefined}
                className={inputClass(!!errors.birth, "num")}
              />
            </Field>
            <Choice
              label="성별"
              value={form.gender}
              onChange={(v) => set("gender", v)}
              options={[
                { value: "", label: "모름" },
                { value: "남", label: "남" },
                { value: "여", label: "여" },
              ]}
            />
            {manager && (
              <Choice label="상태" value={form.status} onChange={(v) => set("status", v)} options={STATUSES.map((s) => ({ value: s, label: s }))} />
            )}
            <TextField id="customer-region1" label="행정구역" value={form.region1} onChange={(v) => set("region1", v)} error={errors.region1} placeholder="가나동" />
            <TextField id="customer-address" label="주소" value={form.address} onChange={(v) => set("address", v)} error={errors.address} wide={!manager} />
            <TextField
              id="customer-phonePrimary"
              label="전화번호"
              type="tel"
              value={form.phonePrimary}
              onChange={(v) => set("phonePrimary", v)}
              error={errors.phonePrimary}
              placeholder="010-0000-0000"
            />
            <TextField
              id="customer-phoneSecondary"
              label="보조 전화번호"
              type="tel"
              value={form.phoneSecondary}
              onChange={(v) => set("phoneSecondary", v)}
              error={errors.phoneSecondary}
            />
            {manager && (
              <>
                <TextField id="customer-userType" label="이용자구분" value={form.userType} onChange={(v) => set("userType", v)} error={errors.userType} />
                <TextField id="customer-category" label="이용자분류" value={form.category} onChange={(v) => set("category", v)} error={errors.category} />
              </>
            )}
            <div className="sm:col-span-2">
              <Field id="customer-note" label="비고" error={errors.note}>
                <textarea
                  id="customer-note"
                  name="note"
                  rows={2}
                  value={form.note}
                  onChange={(e) => set("note", e.target.value)}
                  aria-invalid={!!errors.note}
                  className={inputClass(!!errors.note, "h-auto min-h-16 py-2")}
                />
              </Field>
            </div>
            {!isNew && detail.data && (
              <p className="text-sm text-mut sm:col-span-2">최근 방문: {detail.data.lastVisit ? formatDay(detail.data.lastVisit) : "기록 없음"}</p>
            )}
            </fieldset>
            {/* Enter로 저장 */}
            <button type="submit" hidden tabIndex={-1} aria-hidden />
          </form>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="고친 내용을 버릴까요?"
        description="저장하지 않은 내용은 사라져요."
        confirmLabel="버리고 닫기"
        cancelLabel="계속 고치기"
        destructive
        onConfirm={() => onClose()}
      />

      {target?.kind === "edit" && detail.data && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={manager ? `${detail.data.name} 고객을 지울까요?` : `${detail.data.name} 고객 삭제를 요청할까요?`}
          description={
            manager
              ? "고객 정보만 지워지고 제공·방문 기록은 남아요. 지운 고객은 되돌릴 수 없어요."
              : "책임자가 승인하면 고객 정보가 지워져요. 제공·방문 기록은 남아요."
          }
          confirmLabel={manager ? "고객 지우기" : "삭제 요청"}
          destructive
          onConfirm={async () => {
            const r = await deleteCustomer(target.id, base?.version ?? detail.data!.version);
            finish(r, "고객을 지웠어요.");
          }}
        />
      )}
    </>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  error,
  placeholder,
  type = "text",
  wide = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  placeholder?: string;
  type?: "text" | "tel";
  wide?: boolean;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : undefined}>
      <Field id={id} label={label} error={error}>
        <input
          id={id}
          name={id.replace("customer-", "")}
          type={type}
          autoComplete="off"
          inputMode={type === "tel" ? "tel" : undefined}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className={inputClass(!!error, type === "tel" ? "num" : undefined)}
        />
      </Field>
    </div>
  );
}

function ProblemBox({
  problem,
  manager,
  pending,
  reloading,
  onOpen,
  onAllow,
  onReload,
}: {
  problem: Problem | null;
  manager: boolean;
  pending: boolean;
  reloading: boolean;
  onOpen: (id: number) => void;
  onAllow: (fields: CustomerFields) => void;
  onReload: () => void;
}) {
  return (
    <div role="alert" className="empty:hidden sm:col-span-2">
      {problem?.kind === "duplicate" && (
        <div className="rounded-ctl border border-warn/25 bg-warnbg px-4 py-3 text-warn">
          <p className="font-semibold">이름과 생년월일이 같은 고객이 이미 있어요.</p>
          <p className="mt-1 text-sm">같은 분이면 있는 고객을 고쳐 주세요. 다른 분이 맞으면 그대로 저장할 수 있어요.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {problem.ids[0] !== undefined && (
              <Button size="sm" onClick={() => onOpen(problem.ids[0]!)}>
                있는 고객 열기
              </Button>
            )}
            <Button size="sm" pending={pending} onClick={() => onAllow(problem.fields)}>
              {manager ? "다른 분이라 그대로 저장" : "다른 분이라 그대로 요청"}
            </Button>
          </div>
        </div>
      )}
      {problem?.kind === "stale" && (
        <div className="rounded-ctl bg-redbg px-4 py-3 text-red2">
          <p className="font-semibold">다른 자리에서 이 고객을 먼저 고쳤어요.</p>
          <p className="mt-1 text-sm">새 정보를 불러온 뒤 다시 고쳐 주세요. 지금 적은 내용은 사라져요.</p>
          <Button size="sm" className="mt-3" pending={reloading} onClick={onReload}>
            {reloading ? "불러오는 중…" : "새 정보 불러오기"}
          </Button>
        </div>
      )}
      {problem?.kind === "error" && <p className="rounded-ctl bg-redbg px-3 py-2 font-medium text-red2">{problem.message}</p>}
    </div>
  );
}
