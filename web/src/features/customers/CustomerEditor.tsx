import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { ApiError } from "../../api/client";
import {
  createCustomer,
  customersKey,
  deleteCustomer,
  STATUSES,
  updateCustomer,
  useCustomer,
  type CustomerDetail,
  type CustomerFields,
} from "../../api/customers";
import { Button, IconButton } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBox } from "../../components/ErrorBox";
import { ComboArrow, comboClass, Field, inputClass } from "../../components/Field";
import { Note } from "../../components/Note";
import { Segmented } from "../../components/Segmented";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { cn } from "../../lib/cn";
import { formatDay, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { CATEGORIES, changedKeys, emptyForm, FIELD_LABEL, FIELDS, formOf, nameFields, USER_TYPES, validate, type CustomerForm, type FormErrors } from "./form";

export type EditorTarget = { kind: "new" } | { kind: "edit"; id: number };

export const REQUESTED = "승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.";
const SAVE_FAILED = "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.";

type Problem = { kind: "duplicate"; ids: number[]; fields: CustomerFields } | { kind: "stale" };
type TextKey = "name" | "birth" | "region1" | "address" | "phonePrimary" | "phoneSecondary" | "userType" | "category";

/**
 * 고객 추가·고객 정보 판(4판). 고객 탭에서는 목록 옆에, 전체 찾기에서는 다른 화면 위에(floating) 뜬다.
 * 담당자도 모든 칸을 보고 고친다(#35). 담당자가 고친 비고는 바로 저장되고, 나머지 칸은 승인 요청이 된다(#34).
 */
export function CustomerEditor({
  target,
  manager,
  floating = false,
  onClose,
  onOpen,
  leave = null,
  dirtyRef,
  takeFocusRef,
  focusRef,
  restoreFocus,
  onDeleted,
}: {
  target: EditorTarget;
  manager: boolean;
  floating?: boolean;
  onClose: () => void;
  /** 다른 고객의 판으로 바꾼다(같은 고객 안내에서, 추가한 뒤). */
  onOpen: (id: number) => void;
  /** 고친 채로 다른 곳에 가려다 멈춘 상태(주소가 바뀌는 것을 부르는 쪽이 막았을 때). */
  leave?: { go: () => void; stay: () => void } | null;
  /** 고친 내용이 있는지. 부르는 쪽이 주소가 바뀔 때 본다. */
  dirtyRef?: RefObject<boolean>;
  /** false면 고객이 바뀌어도 초점을 가져오지 않는다(표에서 ↑↓로 넘겨 보는 중). */
  takeFocusRef?: RefObject<boolean>;
  /** 판의 첫 칸으로 초점을 옮기는 함수를 넣어 준다. */
  focusRef?: RefObject<(() => void) | null>;
  /** 닫힌 뒤 초점을 둘 곳. */
  restoreFocus?: () => void;
  /** 지운 뒤 판을 닫기 바로 전. */
  onDeleted?: (id: number) => void;
}) {
  const qc = useQueryClient();
  const uid = useId();
  const fieldId = (k: keyof CustomerForm) => `${uid}-${k}`;
  const isNew = target.kind === "new";
  const editId = target.kind === "edit" ? target.id : null;
  const key = editId === null ? "new" : `edit:${editId}`;
  const detail = useCustomer(editId);

  const [form, setForm] = useState<CustomerForm>(emptyForm);
  /** 입력칸을 채운 때의 값과 판(version). 저장은 이 판으로 한다(그사이 다른 자리에서 고쳤으면 STALE). */
  const [base, setBase] = useState<{ form: CustomerForm; version: string | null }>(() => ({ form: emptyForm(), version: null }));
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [problem, setProblem] = useState<Problem | null>(null);
  const [secondPhone, setSecondPhone] = useState(false);
  // 저장하거나 새로 받아 오는 동안에는 입력을 받지 않는다. 늦게 온 답이 화면과 다른 값에 대한 것이 되지 않게.
  const busy = useRef(false);
  const [pending, setPending] = useState<"save" | "reload" | null>(null);
  /** 고친 것을 버리면 할 일(floating일 때). */
  const [asking, setAsking] = useState<(() => void) | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 지울지 물을 때 보여 준 고객. 묻는 사이 다른 자리에서 고쳐도 물었던 판으로 보내, 못 본 내용까지 지우지 않고 서버가 막게 한다. */
  const [asked, setAsked] = useState<{ name: string; version: string } | null>(null);
  const deleted = useRef(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const wantFocus = useRef(false);

  /** 지금 화면의 판. 판이 닫히거나 고객이 바뀐 뒤 늦게 온 답은 화면을 건드리지 않는다. */
  const currentKey = useRef<string | null>(null);
  useEffect(() => {
    currentKey.current = key;
    return () => {
      currentKey.current = null;
    };
  }, [key]);

  const ready = loadedFrom === key;
  const changed = ready ? changedKeys(form, base.form) : [];
  const dirty = changed.length > 0;
  useEffect(() => {
    if (!dirtyRef) return;
    dirtyRef.current = dirty;
    return () => {
      dirtyRef.current = false;
    };
  }, [dirty, dirtyRef]);

  const focusField = (k: keyof CustomerForm) => {
    const el = document.getElementById(fieldId(k));
    // 고르기 줄(성별·상태)은 고른 라디오에.
    (el?.querySelector<HTMLElement>("input:checked") ?? el)?.focus();
  };

  function seed(k: string, c: CustomerDetail | null, focus: boolean) {
    const f = c ? formOf(c) : emptyForm();
    setForm(f);
    setBase({ form: f, version: c?.version ?? null });
    setSecondPhone(f.phoneSecondary !== "");
    setLoadedFrom(k);
    setErrors({});
    setProblem(null);
    if (focus) wantFocus.current = true;
  }

  // 판을 열 때, 고객을 바꿀 때만 입력칸을 새로 채운다. 캐시에 남은 옛 정보로 채우지 않게 이 판에서 새로 받은 뒤에 채운다
  // (받기에 실패하면 다시 받을 때까지 기다린다). 고친 것이 없을 때 새 정보가 오면 그것으로 바꾸고, 고친 것이 있으면 덮지 않는다.
  const fresh = detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching ? detail.data : null;
  useEffect(() => {
    if (busy.current) return;
    if (isNew) {
      if (!ready) seed(key, null, takeFocusRef?.current ?? true);
    } else if (fresh && fresh.id === editId) {
      if (!ready) seed(key, fresh, takeFocusRef?.current ?? true);
      else if (!dirty && fresh.version !== base.version) seed(key, fresh, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready, fresh, dirty, base.version, pending]);

  // 채워진 칸이 그려진 뒤에 초점을 옮긴다.
  useEffect(() => {
    if (!ready || !wantFocus.current) return;
    wantFocus.current = false;
    focusField("name");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, base]);

  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = () => {
      if (document.getElementById(fieldId("name"))) focusField("name");
      else wantFocus.current = true;
    };
    return () => {
      focusRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRef, uid]);

  const set = <K extends keyof CustomerForm>(k: K, v: CustomerForm[K]) => {
    if (busy.current) return;
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
    // 같은 고객 안내는 그때 값에 대한 것이라, 고치면 지운다(다시 저장하면 지금 값으로 다시 확인).
    setProblem((p) => (p?.kind === "duplicate" ? null : p));
  };

  /** 저장이 끝났거나 버리기로 해서, 남은 값이 있어도 더 묻지 않게 한다. */
  function settle() {
    setBase((b) => ({ ...b, form }));
    if (dirtyRef) dirtyRef.current = false;
  }

  /** 고친 것이 있으면 묻고 나서 한다. 목록 옆 판은 주소가 바뀔 때 부르는 쪽이 막고 묻는다(leave). */
  function leaveThen(run: () => void) {
    if (floating && dirty) setAsking(() => run);
    else run();
  }

  const discard = leave ?? (asking ? { go: asking, stay: () => setAsking(null) } : null);
  // 저장하는 동안 다른 곳에 가려다 멈췄는데 저장이 잘 끝났으면, 더 물을 것이 없으니 가던 곳으로 보낸다(한 번만).
  const gone = useRef(false);
  useEffect(() => {
    if (!leave) gone.current = false;
    else if (!gone.current && ready && !dirty && !pending) {
      gone.current = true;
      leave.go();
    }
  }, [leave, ready, dirty, pending]);
  const stay = () => {
    discard?.stay();
    focusField(changed[0] ?? "name");
  };

  function requestClose() {
    if (discard) return stay();
    if (problem?.kind === "duplicate") {
      if (busy.current) return;
      setProblem(null);
      focusField("name");
      return;
    }
    if (pending !== "save") leaveThen(onClose);
  }

  /** 저장·새로 받기 하나. 하는 동안 입력과 다른 저장을 막는다. */
  async function lock(kind: "save" | "reload", run: () => Promise<void>) {
    busy.current = true;
    setPending(kind);
    try {
      await run();
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  /** 지금 고객을 새로 받아 채운다. 받지 못하면 false. */
  async function refill(focus: boolean): Promise<boolean> {
    const r = await detail.refetch();
    // 그사이 판을 닫거나 다른 고객으로 바꿨으면 채우지 않는다.
    if (currentKey.current !== key) return true;
    if (r.status !== "success" || !r.data) return false;
    seed(key, r.data, focus);
    return true;
  }

  const refreshOthers = () => qc.invalidateQueries({ queryKey: customersKey, predicate: (q) => editId === null || q.queryKey[1] !== editId });

  async function save(allowDuplicate = false, again?: CustomerFields) {
    if (busy.current || !ready || discard || problem?.kind === "stale") return;
    if (!isNew && !dirty) {
      toastInfo("바뀐 내용이 없어요.");
      return;
    }
    let fields = again;
    if (!fields) {
      const v = validate(form, todayKst());
      setErrors(v.errors);
      if (!v.fields) {
        const first = FIELDS.find((k) => v.errors[k]);
        if (first) focusField(first);
        return;
      }
      fields = v.fields;
    }
    const body = fields;
    // 같은 고객 안내 띠는 답이 올 때까지 둔다(누른 단추와 초점이 사라지지 않게).
    await lock("save", async () => {
      try {
        if (editId === null) {
          const r = await createCustomer(body, allowDuplicate);
          void refreshOthers();
          toastSuccess(r.kind === "requested" ? REQUESTED : "고객을 추가했어요.");
          if (currentKey.current !== key) return;
          settle();
          if (r.kind === "requested" || floating) onClose();
          else onOpen(r.value.customer.id);
          return;
        }
        const r = await updateCustomer(editId, base.version!, body, changed, allowDuplicate);
        void refreshOthers();
        if (r.kind === "done") toastSuccess(manager ? "고객 정보를 저장했어요." : "비고를 저장했어요.");
        else {
          const asked = changed.filter((k) => k !== "note");
          toastSuccess(r.noteSaved && asked.length ? `비고를 저장했어요. ${josa(nameFields(asked), "은/는")} 승인 요청을 보냈어요.` : REQUESTED);
        }
        if (currentKey.current !== key) return;
        settle();
        if (floating) onClose();
        // 판은 열린 채 두고, 저장된 값(승인 요청한 칸은 예전 값)과 새 판으로 다시 채운다. 받지 못하면 불러오지 못한 화면으로 바꾼다.
        else if (!(await refill(again !== undefined))) setLoadedFrom(null);
      } catch (err) {
        if (currentKey.current !== key) {
          toastError(err, SAVE_FAILED);
          return;
        }
        if (err instanceof ApiError && err.code === "DUPLICATE") {
          const ids = Array.isArray(err.details?.customerIds) ? (err.details.customerIds as number[]) : [];
          setProblem({ kind: "duplicate", ids, fields: body });
        } else if (err instanceof ApiError && err.code === "STALE") setProblem({ kind: "stale" });
        else if (err instanceof ApiError && err.code === "NO_CHANGES") toastInfo("바뀐 내용이 없어요.");
        else toastError(err, SAVE_FAILED);
      }
    });
  }

  async function reload() {
    if (busy.current) return;
    await lock("reload", async () => {
      // 다시 받지 못하면 적던 내용을 지우지 않고 그대로 둔다.
      if (!(await refill(true))) toastError(null, "고객 정보를 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    });
  }

  async function remove() {
    if (editId === null || !asked) return;
    try {
      const r = await deleteCustomer(editId, asked.version);
      if (r.kind === "done") onDeleted?.(editId);
      void refreshOthers();
      toastSuccess(r.kind === "requested" ? REQUESTED : "고객을 지웠어요.");
      deleted.current = true;
      if (currentKey.current !== key) return;
      settle();
      onClose();
    } catch (err) {
      // 서버가 까닭을 알려 준 것(다른 자리에서 먼저 고침 등)은 그대로, 그 밖에는 할 일을 적는다.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) throw err;
      throw new ApiError(0, "DELETE_FAILED", "지우지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    }
  }

  const failed = !ready && !isNew && detail.isError;
  const missing = detail.error instanceof ApiError && detail.error.status === 404;
  const current = detail.data?.id === editId ? detail.data : null;
  const lastVisit = isNew || !current ? null : `최근 방문 ${current.lastVisit ? formatDay(current.lastVisit) : "기록 없음"}`;
  const description = isNew
    ? `${manager ? "" : "추가는 책임자가 승인하면 반영돼요. "}이름과 생년월일만 꼭 적어요.`
    : [lastVisit, manager ? null : "비고는 바로 저장되고, 다른 칸은 책임자가 승인하면 반영돼요."].filter(Boolean).join(" · ") || "\u00a0";

  const staffEdit = !manager && !isNew;
  const noteChanged = changed.includes("note");
  const others = changed.filter((k) => k !== "note");
  const saveLabel = isNew
    ? manager
      ? "추가"
      : "승인 요청"
    : manager || others.length === 0
      ? "저장"
      : noteChanged
        ? "저장하고 승인 요청"
        : "승인 요청";
  /** 담당자가 고친 칸 옆에, 저장하면 무엇이 될지. */
  const chip = (k: keyof CustomerForm) =>
    staffEdit && changed.includes(k) ? (
      <span
        id={`${fieldId(k)}-chip`}
        className={cn("rounded-key px-[7px] py-0.5 text-[11.5px] leading-snug font-bold", k === "note" ? "bg-mint text-pine" : "bg-warnbg text-warn")}
      >
        {k === "note" ? "바로 저장" : "승인 요청"}
      </span>
    ) : undefined;
  const describedBy = (k: keyof CustomerForm) =>
    [errors[k] && `${fieldId(k)}-error`, staffEdit && changed.includes(k) && `${fieldId(k)}-chip`].filter(Boolean).join(" ") || undefined;

  const text = (k: TextKey, o: { placeholder?: string; options?: string; tail?: ReactNode } = {}) => {
    const phone = k === "phonePrimary" || k === "phoneSecondary";
    return (
      <Field id={fieldId(k)} label={FIELD_LABEL[k]} extra={chip(k)} error={errors[k]}>
        <div className="relative">
          <input
            id={fieldId(k)}
            name={k}
            type={phone ? "tel" : "text"}
            inputMode={k === "birth" ? "numeric" : phone ? "tel" : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={o.placeholder}
            list={o.options}
            value={form[k]}
            onChange={(e) => set(k, e.target.value)}
            aria-required={k === "name" || k === "birth" || undefined}
            aria-invalid={!!errors[k]}
            aria-describedby={describedBy(k)}
            className={inputClass(!!errors[k], cn((phone || k === "birth") && "num", o.options ? comboClass : o.tail ? "pr-11" : undefined))}
          />
          {o.options && <ComboArrow />}
          {o.tail}
        </div>
      </Field>
    );
  };

  const bar = !ready ? null : discard ? (
    <PanelBar
      title={isNew ? "적은 내용을 버릴까요?" : "고친 내용을 버릴까요?"}
      items={[isNew ? "저장하지 않으면 사라져요." : `${josa(nameFields(changed), "을/를")} 고쳤어요. 저장하지 않으면 사라져요.`]}
    >
      <Button
        variant="danger-soft"
        onClick={() => {
          // 누르던 단추가 사라지니, 다른 고객을 여는 길이면 초점은 새 판이 받는다.
          if (takeFocusRef) takeFocusRef.current = true;
          if (asking) {
            setAsking(null);
            settle();
          }
          discard.go();
        }}
      >
        버리고 닫기
      </Button>
      <Button variant="primary" keys={["Esc"]} autoFocus onClick={stay}>
        계속 고치기
      </Button>
    </PanelBar>
  ) : problem?.kind === "duplicate" ? (
    <PanelBar title="이름과 생년월일이 같은 고객이 이미 있어요" items={[<SameCustomer key="who" ids={problem.ids} />, "같은 분이면 있는 고객을 열어 고쳐 주세요."]}>
      <Button pending={pending === "save"} onClick={() => void save(true, problem.fields)}>
        {manager ? "다른 분이라 그대로 저장" : "다른 분이라 그대로 요청"}
      </Button>
      {problem.ids[0] !== undefined && (
        <Button
          variant="primary"
          keys={["Enter"]}
          autoFocus
          onClick={() => {
            if (busy.current) return;
            const id = problem.ids[0]!;
            if (takeFocusRef) takeFocusRef.current = true;
            // 추가하던 판에서는 있는 고객을 여는 것이 곧 그만 적겠다는 뜻이라 다시 묻지 않는다.
            if (isNew) {
              settle();
              onOpen(id);
            } else leaveThen(() => onOpen(id));
          }}
        >
          있는 고객 열기
        </Button>
      )}
    </PanelBar>
  ) : null;

  const stale = ready && problem?.kind === "stale";
  return (
    <>
      <SidePanel
        title={isNew ? "고객 추가" : "고객 정보"}
        description={description}
        floating={floating}
        restoreFocus={restoreFocus}
        onClose={requestClose}
        onSubmit={() => void save()}
        top={
          stale && (
            <>
              <Note tone="red" role="alert">
                {"다른 자리에서 이 고객을 먼저 고쳤어요. 새 정보를 불러온 뒤 다시 고쳐 주세요. \n지금 적은 내용은 사라져요."}
              </Note>
              <Button size="sm" icon="refresh" autoFocus pending={pending === "reload"} onClick={() => void reload()} className="self-start">
                새 정보 불러오기
              </Button>
            </>
          )
        }
        info={
          staffEdit && noteChanged && others.length > 0 ? (
            <Note role="status">{`비고는 바로 저장돼요. ${josa(nameFields(others), "은/는")} 책임자가 승인하면 반영돼요.`}</Note>
          ) : undefined
        }
        bar={bar}
        footer={
          failed ? undefined : (
            <>
              {isNew ? (
                <span />
              ) : (
                <Button ref={deleteButton} variant="danger-soft" size="sm" onClick={() => {
                  if (!ready || busy.current) return;
                  setAsked({ name: base.form.name, version: base.version! });
                  setConfirmDelete(true);
                }}>
                  {manager ? "고객 지우기" : "삭제 요청"}
                </Button>
              )}
              <span className="flex flex-wrap items-center gap-2">
                <Button keys={["Esc"]} onClick={requestClose}>
                  취소
                </Button>
                <Button type="submit" variant="primary" keys={["Ctrl", "Enter"]} pending={pending === "save"} disabled={stale}>
                  {saveLabel}
                </Button>
              </span>
            </>
          )
        }
      >
        {failed ? (
          <div className="flex flex-1 items-center">
            <ErrorBox title="고객 정보를 불러오지 못했어요" onRetry={missing ? undefined : () => void detail.refetch()} retrying={detail.isFetching}>
              {missing ? "이미 지워졌거나 볼 수 없는 고객이에요." : undefined}
            </ErrorBox>
          </div>
        ) : !ready ? (
          <Loading />
        ) : (
          <>
            <Row>
              {text("name")}
              {text("birth", { placeholder: "예: 1948-03-12" })}
            </Row>
            <Row className="grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
              <div id={fieldId("gender")} className="contents">
                <Segmented
                  full
                  label={FIELD_LABEL.gender}
                  labelExtra={chip("gender")}
                  value={form.gender}
                  onChange={(v) => set("gender", v)}
                  options={[
                    { value: "", label: "모름" },
                    { value: "남", label: "남" },
                    { value: "여", label: "여" },
                  ]}
                />
              </div>
              <div id={fieldId("status")} className="contents">
                <Segmented
                  full
                  label={FIELD_LABEL.status}
                  labelExtra={chip("status")}
                  value={form.status}
                  onChange={(v) => set("status", v)}
                  options={STATUSES.map((s) => ({ value: s, label: s }))}
                />
              </div>
            </Row>
            <Row className="grid-cols-[minmax(0,0.75fr)_minmax(0,1.6fr)]">
              {text("region1", { placeholder: "예: 가나동" })}
              {text("address", { placeholder: "도로명 주소" })}
            </Row>
            {/* 전화번호 칸은 번호가 하나든 둘이든 같은 칸이라, 추가·빼기 때 다시 만들지 않는다. */}
            <Row className={secondPhone ? undefined : "grid-cols-[minmax(0,1fr)_auto]"}>
              {text("phonePrimary", { placeholder: "010-0000-0000" })}
              {secondPhone ? (
                text("phoneSecondary", {
                  placeholder: "010-0000-0000",
                  tail: (
                    <IconButton
                      icon="x"
                      size="sm"
                      label="이 번호 빼기"
                      className="absolute top-1/2 right-2 -translate-y-1/2"
                      onClick={() => {
                        if (busy.current) return;
                        set("phoneSecondary", "");
                        setSecondPhone(false);
                        focusField("phonePrimary");
                      }}
                    />
                  ),
                })
              ) : (
                <Button
                  icon="plus"
                  className="mt-[26px] h-11.5"
                  onClick={() => {
                    if (busy.current) return;
                    setSecondPhone(true);
                    // 새 칸이 그려진 뒤 그 칸으로.
                    requestAnimationFrame(() => focusField("phoneSecondary"));
                  }}
                >
                  전화번호 추가
                </Button>
              )}
            </Row>
            <Row>
              {text("userType", { placeholder: "고르거나 적어요", options: `${uid}-types` })}
              {text("category", { placeholder: "고르거나 적어요", options: `${uid}-categories` })}
            </Row>
            <Field id={fieldId("note")} label={FIELD_LABEL.note} extra={chip("note")} error={errors.note}>
              <textarea
                id={fieldId("note")}
                name="note"
                placeholder="예: 오전에만 방문 가능"
                value={form.note}
                onChange={(e) => set("note", e.target.value)}
                aria-invalid={!!errors.note}
                aria-describedby={describedBy("note")}
                className={inputClass(!!errors.note, "h-24 resize-none py-3")}
              />
            </Field>
            <Options id={`${uid}-types`} values={USER_TYPES} />
            <Options id={`${uid}-categories`} values={CATEGORIES} />
          </>
        )}
      </SidePanel>

      {!isNew && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={manager ? `${asked?.name ?? base.form.name} 고객을 지울까요?` : `${asked?.name ?? base.form.name} 고객 삭제를 요청할까요?`}
          description={
            <span className="keep-lines">
              {manager
                ? "고객 정보만 지워지고 제공·방문 기록은 남아요. \n지운 고객은 되돌릴 수 없어요."
                : "책임자가 승인하면 고객 정보가 지워져요. \n제공·방문 기록은 남아요."}
            </span>
          }
          confirmLabel={manager ? "고객 지우기" : "삭제 요청"}
          destructive
          restoreFocus={() => (deleted.current ? restoreFocus?.() : deleteButton.current?.focus())}
          onConfirm={remove}
        />
      )}
    </>
  );
}

function Row({ children, className = "grid-cols-2" }: { children: ReactNode; className?: string }) {
  return <div className={cn("grid gap-3.5", className)}>{children}</div>;
}

function Options({ id, values }: { id: string; values: readonly string[] }) {
  return (
    <datalist id={id}>
      {values.map((v) => (
        <option key={v} value={v} />
      ))}
    </datalist>
  );
}

/** 불러오는 중의 옅은 자리표시. 금방 오면 보이지 않게 조금 늦게 나타난다(↑↓로 넘길 때 깜빡이지 않게). */
function Loading() {
  return (
    <div role="status" className="grid [animation:overlay-in_120ms_150ms_both] grid-cols-2 gap-x-3.5 gap-y-4">
      <span className="sr-only">불러오는 중…</span>
      {Array.from({ length: 11 }, (_, i) => (
        <span key={i} aria-hidden className={cn("flex animate-pulse flex-col gap-1.5", i === 10 && "col-span-2")}>
          <span className="h-5 w-16 rounded-key bg-fill" />
          <span className={cn("rounded-ctl bg-fill", i === 10 ? "h-24" : "h-11.5")} />
        </span>
      ))}
    </div>
  );
}

/** 이름·생년월일이 같은, 이미 있는 고객 한 줄. */
function SameCustomer({ ids }: { ids: readonly number[] }) {
  const { data: c, isError } = useCustomer(ids[0] ?? null);
  if (!c) return <>{isError ? "있는 고객의 정보를 불러오지 못했어요." : "있는 고객의 정보를 불러오는 중이에요…"}</>;
  return (
    <>
      {[c.name, c.birth && formatDay(c.birth), c.region1, `최근 방문 ${c.lastVisit ? formatDay(c.lastVisit) : "기록 없음"}`].filter(Boolean).join(" · ")}
      {ids.length > 1 && ` 외 ${ids.length - 1}명`}
    </>
  );
}
