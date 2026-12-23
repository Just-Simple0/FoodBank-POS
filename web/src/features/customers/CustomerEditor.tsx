import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { ApiError } from "../../api/client";
import {
  createCustomer,
  createCustomers,
  customerKey,
  customersKey,
  deleteCustomer,
  updateCustomer,
  useCustomer,
  useCustomersCheck,
  type CustomerDetail,
  type CustomerFields,
} from "../../api/customers";
import { CheckPanel, JotTray, KeptTag, LoadBar } from "../../components/AddMany";
import { Button, IconButton } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBox } from "../../components/ErrorBox";
import { Note } from "../../components/Note";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { useAddMany, useBatchSave } from "../../lib/addMany";
import { cn } from "../../lib/cn";
import { formatCount, formatDay, formatPhone, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { markSaved } from "../../lib/savedRows";
import { askKey, askOf, checkCustomers } from "./check";
import { customerFieldId, customerFields, focusCustomerField, Row } from "./CustomerFields";
import { changedKeys, columnsOf, emptyForm, FIELDS, formOf, nameFields, parseBirth, validate, type CustomerForm, type FormErrors } from "./form";

/** name은 찾던 이름(찾다가 새 고객 추가로 왔을 때). 이름 칸에 미리 적어 둔다. */
export type EditorTarget = { kind: "new"; name?: string } | { kind: "edit"; id: number };

export const REQUESTED = "승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.";
const SAVE_FAILED = "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.";

type Problem = { kind: "duplicate"; ids: number[]; fields: CustomerFields } | { kind: "stale" };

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
  onCreated,
}: {
  target: EditorTarget;
  manager: boolean;
  floating?: boolean;
  onClose: () => void;
  /** 다른 고객의 판으로 바꾼다(같은 고객 안내에서). */
  onOpen: (id: number) => void;
  /** 고친 채로 다른 곳에 가려다 멈춘 상태(주소가 바뀌는 것을 부르는 쪽이 막았을 때). label은 버리는 단추의 글. */
  leave?: { go: () => void; stay: () => void; label: string; /** 가려던 곳. 묻는 사이 다른 곳으로 또 가려 하면 바뀐다. */ at?: unknown } | null;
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
  /** 고객을 추가한 뒤(책임자. 한 명도, 이어서 적은 여러 명도). anyStatus는 지원이 아닌 분도 있는지. 없으면 onClose. */
  onCreated?: (ids: number[], anyStatus: boolean) => void;
}) {
  const qc = useQueryClient();
  const uid = useId();
  const fieldId = (k: keyof CustomerForm) => customerFieldId(uid, k);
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
  /** 고친 것을 버리면 할 일과 그 단추의 글(floating일 때). */
  const [asking, setAsking] = useState<{ go: () => void; label: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 지울지 물을 때 보여 준 고객. 묻는 사이 다른 자리에서 고쳐도 물었던 판으로 보내, 못 본 내용까지 지우지 않고 서버가 막게 한다. */
  const [asked, setAsked] = useState<{ name: string; version: string } | null>(null);
  const deleted = useRef(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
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
  const focusField = (k: keyof CustomerForm) => focusCustomerField(uid, k);

  // ── 여러 명 이어서 추가(#38, CUS-09·10) ──
  const today = todayKst();
  /** 불러오면 아래 칸에 적던 것이 사라진다고 묻는 중인 알약. */
  const [askLoad, setAskLoad] = useState<number | null>(null);
  const many = useAddMany<CustomerForm>({
    words: { unit: "명", nameless: "이름 없는 분" },
    empty: emptyForm,
    carry: ["region1", "userType", "category"],
    nameOf: (f) => f.name,
    changed: changedKeys,
    form,
    refill(f, fixed) {
      setForm(f);
      setSecondPhone((on) => on || f.phoneSecondary !== "");
      setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !fixed.includes(k as keyof CustomerForm))));
    },
    fill(f) {
      setForm(f);
      setBase({ form: f, version: null });
      setSecondPhone(f.phoneSecondary !== "");
      setErrors({});
      setProblem(null);
      setAskLoad(null);
      wantFocus.current = true;
    },
    focusFirst: () => focusField("name"),
  });
  const batch = useBatchSave(many.jots);

  /** 나가면 잃을 것이 있는지(적던 것, 적어 둔 분들). 점검하는 동안에는 적던 것도 적어 둔 분들에 들어 있다. */
  const unsaved = (dirty && !many.checking) || many.jots.length > 0;
  useEffect(() => {
    if (!dirtyRef) return;
    dirtyRef.current = unsaved;
    return () => {
      dirtyRef.current = false;
    };
  }, [unsaved, dirtyRef]);
  // 새로 고치거나 창을 닫으면 적던 것이 사라진다. 브라우저가 묻게 한다.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  function seed(k: string, c: CustomerDetail | null, focus: boolean) {
    const f = c ? formOf(c) : { ...emptyForm(), name: (target.kind === "new" && target.name) || "" };
    setForm(f);
    setBase({ form: f, version: c?.version ?? null });
    setSecondPhone(f.phoneSecondary !== "");
    setLoadedFrom(k);
    setErrors({});
    setProblem(null);
    many.clear();
    setAskLoad(null);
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
    many.touch(k);
    // 같은 고객 안내는 그때 값에 대한 것이라, 고치면 지운다(다시 저장하면 지금 값으로 다시 확인).
    setProblem((p) => (p?.kind === "duplicate" ? null : p));
  };

  /** 저장이 끝났거나 버리기로 해서, 남은 값이 있어도 더 묻지 않게 한다. */
  function settle() {
    setBase((b) => ({ ...b, form }));
    if (dirtyRef) dirtyRef.current = false;
  }

  /** 고친 것이 있으면 묻고 나서 한다. 목록 옆 판은 주소가 바뀔 때 부르는 쪽이 막고 묻는다(leave). */
  function leaveThen(go: () => void, label: string) {
    if (floating && unsaved) setAsking({ go, label });
    else go();
  }

  const discard = leave ?? (asking ? { ...asking, stay: () => setAsking(null) } : null);
  /** 저장·지우기가 끝나 가던 곳으로 보내는 중. */
  const gone = useRef(false);
  // 묻는 사이 고친 것을 손으로 되돌렸으면 버릴 것이 없으니 띠만 거둔다. 답한 적이 없으니 가던 곳으로 저절로 옮기지 않는다.
  useEffect(() => {
    if (!discard) gone.current = false;
    else if (!gone.current && ready && !unsaved && !pending) discard.stay();
  }, [discard, ready, unsaved, pending]);
  const latestLeave = useRef(leave);
  useEffect(() => {
    latestLeave.current = leave;
  });
  const stay = () => {
    discard?.stay();
    // 점검 중이면 초점은 점검 판이 맡는다.
    if (!many.checking) focusField(changed[0] ?? "name");
  };

  function requestClose() {
    if (discard) return stay();
    if (askLoad !== null) return stayOnForm();
    if (problem?.kind === "duplicate") {
      if (busy.current) return;
      setProblem(null);
      focusField("name");
      return;
    }
    if (pending !== "save" && !batch.saving) leaveThen(onClose, "버리고 닫기");
  }
  function stayOnForm() {
    setAskLoad(null);
    focusField(changed[0] ?? "name");
  }
  /** 불러와 고치는 중의 Esc·「고치지 않기」는 그분만 그대로 두고 빈 칸으로 돌아간다. */
  function escape() {
    if (many.loaded && !discard && askLoad === null) many.unload();
    else requestClose();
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

  /** 저장·요청이 끝나면 판을 닫는다. 새로 추가했으면(ids) 목록 맨 위에 보여 준다. 저장하는 사이 다른 데로 가려다 멈췄으면 가던 곳으로. */
  function finish(ids?: number[], people: CustomerFields[] = []) {
    settle();
    if (latestLeave.current) {
      gone.current = true;
      latestLeave.current.go();
    } else if (ids && onCreated) onCreated(ids, people.some((p) => p.status !== "지원"));
    else onClose();
  }

  /** 지금 고객을 새로 받아 채운다. 받지 못하면 false. */
  async function refill(): Promise<boolean> {
    const r = await detail.refetch();
    // 그사이 판을 닫거나 다른 고객으로 바꿨으면 채우지 않는다.
    if (currentKey.current !== key) return true;
    if (r.status !== "success" || !r.data) return false;
    seed(key, r.data, true);
    return true;
  }

  /**
   * 고객이 들어간 것(목록, 창구의 고객 정보, 제공 내역의 연락처)을 모두 새로 받는다. 이 판이 보고 있는 고객 정보만 빼 두었다가
   * 판을 닫은 뒤에 받는다(refreshOwn). 같은 고객이 뒤의 판에도 열려 있을 수 있어 그것까지 새로 받아야 한다.
   */
  function refreshOthers() {
    const own = editId === null ? null : hashKey(customerKey(editId));
    void qc.invalidateQueries({ queryKey: customersKey, predicate: (q) => q.queryHash !== own });
    void qc.invalidateQueries({ queryKey: ["stats", "provision"] });
  }
  const refreshOwn = () => editId !== null && void qc.invalidateQueries({ queryKey: customerKey(editId) });

  async function save(allowDuplicate = false, again?: CustomerFields) {
    if (busy.current || !ready || discard || problem?.kind === "stale") return;
    if (!isNew && !dirty) {
      toastInfo("바뀐 내용이 없어요.");
      return;
    }
    let fields = again;
    if (!fields) {
      const v = validate(form, todayKst(), isNew ? undefined : base.form);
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
          refreshOthers();
          if (r.kind === "done") markSaved("customers", [r.value.customer.id]);
          toastSuccess(r.kind === "requested" ? REQUESTED : "고객을 추가했어요.");
          if (currentKey.current !== key) return;
          finish(r.kind === "done" ? [r.value.customer.id] : undefined, [body]);
          return;
        }
        const r = await updateCustomer(editId, base.version!, body, changed, allowDuplicate);
        refreshOthers();
        if (r.kind === "done" || r.noteSaved) markSaved("customers", [editId], columnsOf(r.kind === "done" ? changed : ["note"]));
        if (r.kind === "done") toastSuccess(manager ? "고객 정보를 저장했어요." : "비고를 저장했어요.");
        else {
          const asked = changed.filter((k) => k !== "note");
          toastSuccess(r.noteSaved && asked.length ? `비고를 저장했어요. ${josa(nameFields(asked), "은/는")} 승인 요청을 보냈어요.` : REQUESTED);
        }
        if (currentKey.current === key) finish();
        refreshOwn();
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

  /** 지금 칸의 빈 칸·형식만 본다. 틀렸으면 첫 틀린 칸으로. 같은 분이 이미 있는지는 점검에서 한 번에 본다. */
  function formOk(): boolean {
    const v = validate(form, today);
    setErrors(v.errors);
    const first = FIELDS.find((k) => v.errors[k]);
    if (first) {
      if (first === "phoneSecondary") setSecondPhone(true);
      focusField(first);
    }
    return !first;
  }
  /** 「하나 더」(Alt+Enter). */
  function more() {
    if (busy.current || !ready || many.loaded || !formOk()) return;
    many.push();
  }
  /** 주 단추(Ctrl+Enter). */
  function submit() {
    if (busy.current) return;
    if (many.loaded) {
      if (formOk()) many.putBack();
    } else if (many.jots.length > 0) many.toCheck();
    else void save();
  }
  function loadJot(key: number) {
    if (busy.current) return;
    if (many.loaded?.key === key) focusField("name");
    else if (many.atRisk) {
      discard?.stay();
      setAskLoad(key);
    } else many.load(key);
  }
  function removeJot(key: number) {
    if (busy.current) return;
    if (askLoad === key) setAskLoad(null);
    many.remove(key);
  }

  // 점검: 있는 고객과 견준 결과. 저장됐는지 모르는 동안에는 다시 견주지 않는다(방금 저장된 자기 자신을 같은 분이라 하지 않게).
  const check = useCustomersCheck(many.jots.map((j) => askOf(j.form, today)), many.checking && !batch.unsure && !batch.saving);
  const found = new Map(check.data?.asked.map((a, i) => [askKey(a), check.data!.rows[i]!.same]));
  const results = many.checking ? checkCustomers(many.jots.map((j) => j.form), today, found, batch.blocked) : [];

  async function commit() {
    const people = many.jots.map((j) => validate(j.form, today).fields);
    if (people.length === 0 || !people.every((p): p is CustomerFields => p !== undefined)) return;
    const seen = many.jots.map((j) => (found.get(askKey(askOf(j.form, today))) ?? []).map((c) => c.id));
    many.dropUndo();
    await batch.save({
      payload: people,
      send: (requestId) => createCustomers(requestId, people, seen),
      onSaved(r, open) {
        refreshOthers();
        const n = formatCount(r.ids.length);
        if (!r.requested) markSaved("customers", r.ids);
        toastSuccess(r.requested ? `${n}명 ${REQUESTED}` : `고객 ${n}명을 추가했어요.`);
        if (!open || currentKey.current !== key) return;
        finish(r.requested ? undefined : r.ids, people);
      },
      // 같은 분이 그사이 생긴 줄은 막지 않고, 다시 견줘 노랑으로 보여 준 뒤 한 번 더 누르게 한다.
      reason: (r) => (r.code === "DUPLICATE" ? null : "저장할 수 없는 값이 있어요. 고치기를 눌러 살펴봐 주세요."),
      onBlocked: async (rows) => {
        if (rows.some((r) => r.code === "DUPLICATE")) await check.refetch();
      },
    });
  }

  async function reload() {
    if (busy.current) return;
    await lock("reload", async () => {
      // 다시 받지 못하면 적던 내용을 지우지 않고 그대로 둔다.
      if (!(await refill())) toastError(null, "고객 정보를 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    });
  }

  async function remove() {
    if (editId === null || !asked) return;
    try {
      const r = await deleteCustomer(editId, asked.version);
      if (r.kind === "done") onDeleted?.(editId);
      refreshOthers();
      toastSuccess(r.kind === "requested" ? REQUESTED : "고객을 지웠어요.");
      deleted.current = true;
      if (currentKey.current === key) {
        settle();
        onClose();
      }
      refreshOwn();
    } catch (err) {
      // 이 판도 옛 정보를 보고 있으면 다시 눌러도 막힌다. 창을 닫으면 새로 불러올 수 있게 한다.
      if (err instanceof ApiError && err.code === "STALE" && asked.version === base.version) setProblem({ kind: "stale" });
      // 서버가 까닭을 알려 준 것(다른 자리에서 먼저 고침 등)은 그대로, 그 밖에는 할 일을 적는다.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) throw err;
      throw new ApiError(0, "DELETE_FAILED", "지우지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    }
  }

  const failed = !ready && !isNew && detail.isError;
  const missing = detail.error instanceof ApiError && detail.error.status === 404;
  const current = detail.data?.id === editId ? detail.data : null;
  const lastVisit = isNew || !current ? null : `최근 방문 ${current.lastVisit ? formatDay(current.lastVisit) : "기록 없음"}`;
  let description: string;
  if (many.loaded) description = `${many.loadedIndex + 1}번째 분이에요. 고치면 같은 자리로 돌아가요.`;
  else if (isNew && many.jots.length > 0)
    description = manager ? "다 적었으면 점검하기로 한 번에 살펴보고 추가해요." : "다 적었으면 점검하기로 살펴봐요. 추가는 책임자가 승인하면 반영돼요.";
  else if (isNew) description = `${manager ? "" : "추가는 책임자가 승인하면 반영돼요. "}이름과 생년월일만 꼭 적어요.`;
  else description = [lastVisit, manager ? null : "비고는 바로 저장되고, 다른 칸은 책임자가 승인하면 반영돼요."].filter(Boolean).join(" · ") || "\u00a0";

  const staffEdit = !manager && !isNew;
  const noteChanged = changed.includes("note");
  const others = changed.filter((k) => k !== "note");
  let saveLabel: string;
  if (many.loaded) saveLabel = "고쳐서 넣기";
  else if (many.jots.length > 0) saveLabel = `${formatCount(many.count)}명 점검하기`;
  else if (isNew) saveLabel = manager ? "추가" : "승인 요청";
  else if (manager || others.length === 0) saveLabel = "저장";
  else saveLabel = noteChanged ? "저장하고 승인 요청" : "승인 요청";
  /** 담당자가 고친 칸 옆에, 저장하면 무엇이 될지. */
  const chip = (k: keyof CustomerForm) =>
    many.kept.includes(k) ? (
      <KeptTag id={`${fieldId(k)}-chip`} />
    ) : staffEdit && changed.includes(k) ? (
      <span
        id={`${fieldId(k)}-chip`}
        className={cn("rounded-key px-[7px] py-0.5 text-[11.5px] leading-snug font-bold", k === "note" ? "bg-mint text-pine" : "bg-warnbg text-warn")}
      >
        {k === "note" ? "바로 저장" : "승인 요청"}
      </span>
    ) : undefined;
  const parts = customerFields({ uid, form, errors, set, tag: chip });

  const askJot = askLoad === null ? undefined : many.jots.find((j) => j.key === askLoad);
  const bar = !ready ? null : discard ? (
    <PanelBar
      title={many.discard?.title ?? (isNew ? "적은 내용을 버릴까요?" : "고친 내용을 버릴까요?")}
      again={leave?.at}
      items={[batch.unsure ? (manager ? "앞서 보낸 것이 저장됐는지 아직 몰라요. 닫으면 목록에서 들어갔는지 봐 주세요." : "앞서 보낸 승인 요청이 들어갔는지 아직 몰라요. 닫으면 내 정보의 ‘내 요청’에서 봐 주세요.") : many.discard ? many.discard.item : isNew ? "저장하지 않으면 사라져요." : `${josa(nameFields(changed), "을/를")} 고쳤어요. 저장하지 않으면 사라져요.`]}
    >
      <Button
        variant="danger-soft"
        onClick={() => {
          // 누르던 단추가 사라지니, 다른 고객을 여는 길이면 초점은 새 판이 받는다.
          if (takeFocusRef) takeFocusRef.current = true;
          gone.current = true;
          if (asking) {
            setAsking(null);
            settle();
          }
          discard.go();
        }}
      >
        {discard.label}
      </Button>
      <Button variant="primary" keys={["Esc"]} autoFocus onClick={stay}>
        계속 고치기
      </Button>
    </PanelBar>
  ) : askJot ? (
    <LoadBar many={many} target={askJot.form} onLoad={() => many.load(askJot.key)} onStay={stayOnForm} />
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
            } else leaveThen(() => onOpen(id), "버리고 그 고객 열기");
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
      {many.checking ? (
        <CheckPanel
          title="추가할 고객 점검"
          unit="명"
          listLabel="점검할 고객"
          empty="점검할 고객이 없어요."
          rows={many.jots.map((j, i) => ({ ...results[i]!, key: j.key, name: many.nameOf(j.form), meta: metaOf(j.form, today) }))}
          checking={results.some((r) => r.state === "wait") && !check.isError}
          failed={check.isError && results.some((r) => r.state === "wait") ? { onRetry: () => void check.refetch(), retrying: check.isFetching } : undefined}
          saving={batch.saving}
          unsure={batch.unsure}
          request={!manager}
          submitLabel={`${formatCount(many.jots.length)}명 ${manager ? "추가" : "승인 요청"}`}
          attention={batch.attention}
          editTitle={(n) => `${n}번째 분 고치기`}
          editor={(key, finish) => <RowEditor form={many.jots.find((j) => j.key === key)!.form} today={today} finish={finish} onSave={(f) => many.update(key, f)} />}
          onRemove={many.remove}
          onBack={many.toWrite}
          onCommit={() => void commit()}
          onClose={requestClose}
          bar={bar}
          onBarEscape={requestClose}
        />
      ) : (
        <SidePanel
          title={many.loaded ? "적어 둔 고객 고치기" : isNew ? "고객 추가" : "고객 정보"}
          description={description}
          shown={ready ? key : null}
          floating={floating}
          restoreFocus={restoreFocus}
          onClose={requestClose}
          onEscape={escape}
          onSubmit={submit}
          onMore={isNew && !many.loaded ? more : undefined}
          top={
            many.jots.length > 0 ? (
              <JotTray many={many} asking={askLoad ?? undefined} onLoad={loadJot} onRemove={removeJot} />
            ) : stale && (
              <>
                <Note tone="red" role="alert">
                  {"다른 자리에서 이 고객을 먼저 고쳤어요. 새 정보를 불러온 뒤 다시 고쳐 주세요. \n지금 적은 내용은 사라져요."}
                </Note>
                <Button ref={reloadButton} size="sm" icon="refresh" autoFocus pending={pending === "reload"} onClick={() => void reload()} className="self-start">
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
                  <Button ref={deleteButton} variant="danger-soft" size="sm" disabled={stale} onClick={() => {
                    if (!ready || busy.current) return;
                    setAsked({ name: base.form.name, version: base.version! });
                    setConfirmDelete(true);
                  }}>
                    {manager ? "고객 지우기" : "삭제 요청"}
                  </Button>
                )}
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <Button keys={["Esc"]} onClick={escape}>
                    {many.loaded ? "고치지 않기" : "취소"}
                  </Button>
                  {isNew && !many.loaded && (
                    <Button keys={["Alt", "Enter"]} onClick={more}>
                      하나 더
                    </Button>
                  )}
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
                {parts.text("name")}
                {parts.text("birth")}
              </Row>
              <Row className="grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
                {parts.gender}
                {parts.status}
              </Row>
              <Row className="grid-cols-[minmax(0,0.75fr)_minmax(0,1.6fr)]">
                {parts.text("region1")}
                {parts.text("address")}
              </Row>
              {/* 전화번호 칸은 번호가 하나든 둘이든 같은 칸이라, 추가·빼기 때 다시 만들지 않는다. */}
              <Row className={secondPhone ? undefined : "grid-cols-[minmax(0,1fr)_auto]"}>
                {parts.text("phonePrimary")}
                {secondPhone ? (
                  parts.text(
                    "phoneSecondary",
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
                    />,
                  )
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
                {parts.text("userType")}
                {parts.text("category")}
              </Row>
              {parts.note}
              {parts.options}
            </>
          )}
        </SidePanel>
      )}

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
          restoreFocus={() => (deleted.current ? restoreFocus?.() : (reloadButton.current ?? deleteButton.current)?.focus())}
          onConfirm={remove}
        />
      )}
    </>
  );
}

/** 점검 줄의 이름 옆: 생년월일 · 성별 · 행정구역 · 전화번호. */
function metaOf(f: CustomerForm, today: string): string {
  const birth = parseBirth(f.birth, today);
  const phone = f.phonePrimary.trim() || f.phoneSecondary.trim();
  return [birth ? formatDay(birth) : f.birth.trim() || "생년월일 없음", f.gender, f.region1.trim(), phone ? formatPhone(phone) : "전화번호 없음"].filter(Boolean).join(" · ");
}

const REST: readonly (keyof CustomerForm)[] = ["phoneSecondary", "status", "userType", "category", "note"];

/** 점검에서 펼친 줄. 자주 고치는 칸만 먼저 보이고 나머지는 펼친다. 고치기 끝(finish)을 누르면 빈 칸·형식을 본다. */
function RowEditor({ form: from, today, finish, onSave }: { form: CustomerForm; today: string; finish: RefObject<(() => boolean) | null>; onSave: (f: CustomerForm) => void }) {
  const uid = useId();
  const [form, setForm] = useState(from);
  const [errors, setErrors] = useState<FormErrors>(() => validate(from, today).errors);
  const [full, setFull] = useState(() => REST.some((k) => errors[k]));
  const want = useRef<keyof CustomerForm | null>(FIELDS.find((k) => errors[k]) ?? "name");
  // 펼친 칸이 그려진 뒤에 초점을 옮긴다.
  useEffect(() => {
    if (!want.current) return;
    focusCustomerField(uid, want.current);
    want.current = null;
  });
  useEffect(() => {
    finish.current = () => {
      const e = validate(form, today).errors;
      const first = FIELDS.find((k) => e[k]);
      if (first) {
        want.current = first;
        setErrors(e);
        if (REST.includes(first)) setFull(true);
        return false;
      }
      onSave(form);
      return true;
    };
    return () => {
      finish.current = null;
    };
  });
  const parts = customerFields({
    uid,
    form,
    errors,
    set(k, v) {
      setForm((f) => ({ ...f, [k]: v }));
      setErrors((e) => ({ ...e, [k]: undefined }));
    },
  });
  return (
    <div className="flex flex-col gap-3">
      <Row>
        {parts.text("name")}
        {parts.text("birth")}
      </Row>
      <Row>
        {parts.gender}
        {parts.text("phonePrimary")}
      </Row>
      <Row className="grid-cols-[minmax(0,0.75fr)_minmax(0,1.6fr)]">
        {parts.text("region1")}
        {parts.text("address")}
      </Row>
      {full ? (
        <>
          <Row className="grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
            {parts.status}
            {parts.text("phoneSecondary")}
          </Row>
          <Row>
            {parts.text("userType")}
            {parts.text("category")}
          </Row>
          {parts.note}
          {parts.options}
        </>
      ) : (
        <Button
          size="sm"
          variant="quiet"
          icon="down"
          className="-mt-1 self-start"
          onClick={() => {
            want.current = "status";
            setFull(true);
          }}
        >
          나머지 칸 펼치기(상태·구분·분류·비고)
        </Button>
      )}
    </div>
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
