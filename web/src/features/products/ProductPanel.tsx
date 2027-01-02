import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Location } from "react-router";
import { ApiError } from "../../api/client";
import {
  createProduct,
  createProducts,
  deleteProduct,
  policyBoardKey,
  productKey,
  productsKey,
  updateProduct,
  useProduct,
  useProductsCheck,
  type ProductInput,
  type ProductView,
} from "../../api/products";
import type { Product } from "../../api/provision";
import { CheckPanel, JotTray, LoadBar } from "../../components/AddMany";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBox } from "../../components/ErrorBox";
import { Note } from "../../components/Note";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { useAddMany, useBatchSave, twinOf } from "../../lib/addMany";
import { formatCount, formatDateTime, formatDay, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { formatPoints } from "../../lib/points";
import { markSaved } from "../../lib/savedRows";
import { askKey, askOf, checkProducts, ownedBy } from "./check";
import { FIELDS, LABEL, productFieldId, ProductFields, useCategoryAsk } from "./ProductFields";
import { BARCODE_REQUIRED, tidyBarcode, validateProduct, type ProductErrors, type ProductForm } from "./validate";
import { useChangeEffect } from "../../lib/useChangeEffect";
import { useLeaveBlocker } from "../../lib/useLeaveBlocker";
import { useUnloadAsk } from "../../lib/useUnloadAsk";

export type ProductTarget = { kind: "new" } | { kind: "edit"; id: number };

/** 아래 단추 줄 자리에 뜨는 물음. */
type Ask =
  /** 버릴까요(닫기, 다른 상품 열기, 다른 화면으로 가기). */
  | { kind: "discard"; confirmLabel: string; go: () => void; stay?: () => void }
  /** 저장하려는 바코드를 다른 상품이 쓰고 있다. */
  | { kind: "barcode"; other: OtherProduct }
  /** 그 상품을 열려는데 적던 내용이 있다. */
  | { kind: "open-other"; other: OtherProduct }
  /** 적어 둔 것을 불러오려는데 아래 칸에 적던 내용이 있다. */
  | { kind: "load"; key: number };
type OtherProduct = Product & { createdAt?: string };

const EMPTY: ProductForm = { name: "", category: "", price: "", barcode: "" };
const formOf = (p: Product): ProductForm => ({ name: p.name, category: p.category, price: String(p.price), barcode: p.barcode ?? "" });
const changedFields = (a: ProductForm, b: ProductForm) => FIELDS.filter((k) => a[k] !== b[k]);

interface Props {
  target: ProductTarget;
  manager: boolean;
  onClose: () => void;
  onOpen: (id: number) => void;
  /** 상품을 추가한 뒤(하나도, 이어서 적은 여러 개도). 없으면 onClose. */
  onCreated?: (ids: number[]) => void;
  /** 책임자가 지운 뒤. 없으면 onClose. */
  onDeleted?: () => void;
  /** 열 때 칸으로 초점을 옮길지. 표에서 ↑↓로 훑으며 바꿔 여는 동안에는 초점을 표에 둔다. */
  takeFocus?: boolean;
  /** 판의 첫 칸으로 초점을 옮기는 함수를 넣어 준다. */
  focusRef?: RefObject<(() => void) | null>;
  /** 다른 화면 위에 띄울 때(전체 찾기에서 연 상품). */
  floating?: boolean;
  restoreFocus?: () => void;
}

/**
 * 상품 정보·추가 판. 담당자도 추가·고치기는 바로 된다(예전 앱과 같음).
 * 지우기는 책임자는 바로, 담당자는 승인 요청(기능 추가 12).
 * 상품을 바꿔 열 때는 새로 그린다(열 때마다 메인 PC에서 새로 받아 채우고, 앞 상품에 적던 것이 섞이지 않게).
 */
export function ProductPanel(props: Props) {
  /** 버릴지 묻는 띠의 단추를 눌러 다음 상품을 연다. 누르던 단추가 사라지니, ↑↓로 가던 길이었어도 초점은 새 판이 받는다. */
  const enter = useRef(false);
  return <PanelFor key={props.target.kind === "edit" ? props.target.id : "new"} {...props} enter={enter} />;
}

function PanelFor({ target, manager, onClose, onOpen, onCreated, onDeleted, takeFocus: wanted = true, focusRef, floating = false, restoreFocus, enter }: Props & { enter: RefObject<boolean> }) {
  // 연 뒤에 바뀌지 않는다(다른 상품이면 새로 그린다).
  const [takeFocus] = useState(() => wanted || enter.current);
  useEffect(() => {
    enter.current = false;
  }, [enter]);
  const qc = useQueryClient();
  const isNew = target.kind === "new";
  const id = target.kind === "edit" ? target.id : null;
  const detail = useProduct(id);
  const uid = useId();
  const [form, setForm] = useState<ProductForm>(EMPTY);
  /** 불러온(또는 막 저장한) 값과 그 판. 아직 못 받았으면 null. */
  const [base, setBase] = useState<{ form: ProductForm; version: string | null } | null>(isNew ? { form: EMPTY, version: null } : null);
  const [errors, setErrors] = useState<ProductErrors>({});
  const [ask, setAsk] = useState<Ask | null>(null);
  const [stale, setStale] = useState(false);
  const [pending, setPending] = useState(false);
  const [reloading, setReloading] = useState(false);
  /** 「바코드 만들기」로 넣은 번호. 칸이 그대로인 동안 안내를 보여 준다. */
  const [madeCode, setMadeCode] = useState<string | null>(null);
  /** 빈 판에서 바코드부터 찍었다. */
  const [scannedFirst, setScannedFirst] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 지울지 물을 때 보여 준 상품. 묻는 사이 다른 자리에서 고치면 판은 새 내용을 따라가지만, 지우기는 물었던 판으로 보내 서버가 막게 한다. */
  const [asked, setAsked] = useState<{ name: string; version: string | null } | null>(null);
  const [alreadyRequested, setAlreadyRequested] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);

  // ── 여러 개 이어서 추가(#38, PRD-12·13) ──
  const many = useAddMany<ProductForm>({
    words: { unit: "건", nameless: "이름 없는 상품" },
    empty: () => EMPTY,
    carry: ["category"],
    nameOf: (f) => f.name,
    changed: changedFields,
    form,
    refill(f, fixed) {
      setForm(f);
      setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !fixed.includes(k as keyof ProductForm))));
    },
    fill(f) {
      setForm(f);
      setBase({ form: f, version: null });
      setErrors({});
      setAsk((a) => {
        if (a?.kind === "discard") a.stay?.();
        return null;
      });
      setMadeCode(null);
      setScannedFirst(false);
      wantFocus.current = "name";
    },
    focusFirst: () => focusField("name"),
  });
  const batch = useBatchSave(many.jots);
  const newCategory = useCategoryAsk();

  const dirty = base !== null && changedFields(form, base.form).length > 0;
  /** 저장하거나 새 정보를 받는 동안에는 칸을 받지 않는다(늦게 온 답이 적은 값을 덮지 않게). */
  const locked = useRef(false);
  /** 저장했거나 버리기로 해서, 나가도 묻지 않는다. */
  const leaving = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  /** 나가면 잃을 것이 있는지(적던 것, 적어 둔 것). 점검하는 동안에는 적던 것도 적어 둔 것에 들어 있다. */
  const unsaved = (dirty && !many.checking) || many.jots.length > 0;
  // 새로 고치거나 창을 닫으면 적던 것이 사라진다. 브라우저가 묻게 한다.
  useUnloadAsk(unsaved);
  const latest = useRef({ unsaved, ask });
  useEffect(() => {
    latest.current = { unsaved, ask };
  });

  const fieldId = (k: keyof ProductForm) => productFieldId(uid, k);
  const focusField = (k: keyof ProductForm) => document.getElementById(fieldId(k))?.focus();
  /** 다음에 그려진 뒤 초점을 둘 칸(칸이 이제 생기거나 막혔다 풀리는 때는 바로 줄 수 없다). */
  const wantFocus = useRef<keyof ProductForm | null>(null);
  useEffect(() => {
    if (!wantFocus.current) return;
    const el = document.getElementById(fieldId(wantFocus.current));
    if (!el || el.matches(":disabled")) return;
    wantFocus.current = null;
    el.focus();
  });
  /** 물음을 닫으면 돌아갈 칸. */
  const lastField = useRef<keyof ProductForm>("name");

  function seed(p: ProductView) {
    const f = formOf(p);
    setForm(f);
    setBase({ form: f, version: p.version });
    setErrors({});
    setStale(false);
    setMadeCode(null);
  }

  // 캐시에 남은 옛 정보로 채우지 않고, 이 판에서 새로 받아 온 뒤에 처음 채운다.
  // 고치지 않았으면 그 뒤에 새로 온 정보(다른 자리에서 고친 것)도 따라가고, 고치던 중이면 덮지 않는다.
  const fresh = detail.isSuccess && detail.isFetchedAfterMount && !detail.isFetching ? detail.data : null;
  useEffect(() => {
    if (!fresh || locked.current || (base && (dirty || base.version === fresh.version))) return;
    const first = base === null;
    seed(fresh);
    if (!first) return;
    // 불러오는 동안 판이 들고 있던 초점을 칸으로 옮긴다(바코드 없는 옛 상품은 바코드 칸부터).
    if (takeFocus) wantFocus.current = fresh.barcode ? "name" : "barcode";
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh, dirty, base]);
  // 이미 열린 줄을 다시 누르거나 그 줄에서 Enter를 누르면 칸으로 들어온다. 아직 받는 중이면 채운 뒤에.
  useEffect(() => {
    if (!focusRef) return;
    focusRef.current = () => {
      if (document.getElementById(fieldId("name"))) focusField("name");
      else wantFocus.current = "name";
    };
    return () => {
      focusRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRef, uid]);

  const set = (k: keyof ProductForm, v: string) => {
    if (locked.current) return;
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
    many.touch(k);
    // 바코드를 고치면 겹쳤다는 띠는 거둔다.
    if (k === "barcode" && ask?.kind === "barcode") setAsk(null);
  };

  function scanFirst(code: string) {
    setForm((f) => ({ ...f, name: "", barcode: code }));
    setErrors({});
    setScannedFirst(true);
  }

  function invalidate() {
    void qc.invalidateQueries({ queryKey: productsKey });
    // 분류 정책 판의 분류별 상품 수도 바뀐다.
    void qc.invalidateQueries({ queryKey: policyBoardKey });
  }

  /** 저장이 끝나면 판을 닫는다. 새로 추가했으면(ids) 목록 맨 위에 보여 준다. 저장하는 사이 다른 데로 가려다 멈췄으면 가던 곳으로. */
  function finish(ids?: number[]) {
    leaving.current = true;
    const a = latest.current.ask;
    if (a?.kind === "discard" && a.stay) a.go();
    else if (ids && onCreated) onCreated(ids);
    else onClose();
  }

  async function save() {
    if (locked.current || !base || saveBlocked) return;
    if (!isNew && !dirty) {
      toastInfo("바뀐 내용이 없어요.");
      return;
    }
    const v = validateProduct(form, isNew ? undefined : base.form);
    setErrors(v.errors);
    if (!v.input) {
      const first = FIELDS.find((k) => v.errors[k]);
      if (first) focusField(first);
      return;
    }
    if (asksCategory()) return;
    locked.current = true;
    setPending(true);
    try {
      if (id === null) {
        const p = await createProduct(v.input);
        invalidate();
        markSaved("products", [p.id]);
        toastSuccess("상품을 추가했어요.");
        if (!alive.current) return;
        finish([p.id]);
        return;
      }
      const r = await updateProduct(id, base.version ?? "", v.input);
      // 다시 받기 전까지 옛 정보가 이 판을 되돌리지 않게 캐시부터 새 값으로 둔다.
      qc.setQueryData<ProductView>(productKey(id), (p) => p && { ...p, ...r.product, version: r.version });
      invalidate();
      markSaved("products", [id], changedFields(form, base.form));
      toastSuccess("상품을 저장했어요.");
      if (!alive.current) return;
      finish();
    } catch (err) {
      if (!alive.current) return;
      if (err instanceof ApiError && err.code === "BARCODE_EXISTS" && err.details?.product) {
        setErrors((e) => ({ ...e, barcode: "이미 다른 상품이 쓰는 바코드예요." }));
        setAsk({ kind: "barcode", other: err.details.product as OtherProduct });
      } else if (err instanceof ApiError && err.code === "STALE") {
        setStale(true);
      } else if (err instanceof ApiError && err.code === "NO_CHANGES") {
        setForm(base.form);
        toastInfo("바뀐 내용이 없어요.");
      } else toastError(err, "저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      locked.current = false;
      if (alive.current) setPending(false);
    }
  }

  /** 비슷한 분류가 있는데 새 분류를 적었으면 한 번 묻고 분류 칸으로. */
  function asksCategory(): boolean {
    const asks = newCategory.ask(form.category, isNew ? undefined : base?.form.category);
    if (asks) focusField("category");
    return asks;
  }

  /** 지금 칸의 빈 칸·형식만 본다. 틀렸으면 첫 틀린 칸으로. 바코드 겹침과 같은 이름은 점검에서 한 번에 본다. */
  function formOk(): boolean {
    const v = validateProduct(form);
    setErrors(v.errors);
    const first = FIELDS.find((k) => v.errors[k]);
    if (first) focusField(first);
    return !first && !asksCategory();
  }
  /** 「하나 더」(Alt+Enter). */
  function more() {
    if (locked.current || many.loaded || !formOk()) return;
    many.push();
  }
  /** 주 단추(Ctrl+Enter). */
  function submit() {
    if (locked.current) return;
    if (many.loaded) {
      if (formOk()) many.putBack();
    } else if (many.jots.length > 0) {
      if (!asksCategory()) many.toCheck();
    }
    else void save();
  }
  function loadJot(key: number) {
    if (locked.current) return;
    if (many.loaded?.key === key) focusField("name");
    else if (many.atRisk) {
      if (ask?.kind === "discard") ask.stay?.();
      setAsk({ kind: "load", key });
    }
    else many.load(key);
  }
  function removeJot(key: number) {
    if (locked.current) return;
    if (ask?.kind === "load" && ask.key === key) setAsk(null);
    many.remove(key);
  }

  // 점검: 등록된 상품과 견준 결과. 저장됐는지 모르는 동안에는 다시 견주지 않는다(방금 저장된 자기 자신과 겹쳤다고 막히지 않게).
  const check = useProductsCheck(many.jots.map((j) => askOf(j.form)), many.checking && !batch.unsure && !batch.saving);
  const found = new Map(check.data?.asked.map((a, i) => [askKey(a), check.data!.rows[i]!]));
  const results = many.checking ? checkProducts(many.jots.map((j) => j.form), found, batch.blocked) : [];

  async function commit() {
    const products = many.jots.map((j) => validateProduct(j.form).input);
    if (products.length === 0 || !products.every((p): p is ProductInput => p !== undefined)) return;
    many.dropUndo();
    await batch.save({
      payload: products,
      send: (requestId) => createProducts(requestId, products),
      onSaved(ids, open) {
        invalidate();
        markSaved("products", ids);
        toastSuccess(`상품 ${formatCount(ids.length)}개를 추가했어요.`);
        if (!open) return;
        finish(ids);
      },
      reason(r) {
        if (r.code === "BARCODE_EXISTS") return ownedBy((r.product as Product).name);
        if (r.code === "BARCODE_REPEATED") return "적어 둔 다른 상품과 바코드가 같아요. 다시 찍거나 바코드 만들기를 눌러 주세요.";
        if (r.code === "BARCODE_REQUIRED") return BARCODE_REQUIRED;
        return "저장할 수 없는 값이 있어요. 고치기를 눌러 살펴봐 주세요.";
      },
    });
  }

  async function reload() {
    if (locked.current) return;
    locked.current = true;
    setReloading(true);
    try {
      const r = await detail.refetch();
      if (!alive.current) return;
      // 받지 못했으면 적던 내용을 그대로 둔다(남은 옛 정보로 되돌리지 않는다).
      if (r.status === "success" && r.data) {
        seed(r.data);
        wantFocus.current = "name";
      } else toastError(r.error, "상품 정보를 불러오지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      locked.current = false;
      if (alive.current) setReloading(false);
    }
  }

  // 묻는 사이 고친 것을 손으로 되돌렸으면 버릴 것이 없으니 띠만 거둔다(가던 곳으로 저절로 옮기지 않는다).
  useEffect(() => {
    if (ask?.kind !== "discard" || unsaved || pending || leaving.current) return;
    ask.stay?.();
    setAsk(null);
  }, [ask, unsaved, pending]);

  const go = (run: () => void) => {
    leaving.current = true;
    run();
  };
  function cancelAsk() {
    const back = ask?.kind === "discard" || ask?.kind === "load" ? lastField.current : "barcode";
    if (ask?.kind === "discard") ask.stay?.();
    // 점검 중이면 초점은 점검 판이 맡는다.
    if (!many.checking) wantFocus.current = back;
    setAsk(null);
  }
  /** ×, 취소, Esc. 물음이 떠 있을 때의 Esc는 「계속 고치기」다. */
  function requestClose() {
    if (pending || batch.saving) return;
    if (ask) cancelAsk();
    else if (unsaved) setAsk({ kind: "discard", confirmLabel: "버리고 닫기", go: () => go(onClose) });
    else onClose();
  }

  /** 불러와 고치는 중의 Esc·「고치지 않기」는 그 건만 그대로 두고 빈 칸으로 돌아간다. */
  function escape() {
    if (many.loaded && !ask) many.unload();
    else requestClose();
  }

  const missing = !isNew && base !== null && base.form.barcode === "" && form.barcode === "";
  const barcodeErr = errors.barcode ?? (missing ? BARCODE_REQUIRED : undefined);
  const saveBlocked = missing || reloading || stale;
  const loaded = base !== null;
  const loadFailed = !loaded && detail.isError;
  const p = detail.data;

  let description: ReactNode;
  if (many.loaded) description = `${many.loadedIndex + 1}번째 상품이에요. 고치면 같은 자리로 돌아가요.`;
  else if (isNew) {
    const left = (["name", "price"] as const).filter((k) => form[k].trim() === "").map((k) => LABEL[k]);
    description =
      scannedFirst && form.barcode !== "" && left.length > 0
        ? `바코드를 읽었어요. ${left.length === 2 ? "상품 이름과 점수를" : josa(left[0]!, "을/를")} 적어 주세요.`
        : many.jots.length > 0
          ? "다 적었으면 점검하기로 한 번에 살펴보고 추가해요."
          : "상품 이름, 점수, 바코드를 모두 적어요.";
  } else if (loaded && p) description = `등록 ${formatDateTime(p.createdAt)}`;

  let bar: ReactNode;
  if (ask?.kind === "discard") {
    const names = base ? changedFields(form, base.form).map((k) => LABEL[k]) : [];
    bar = (
      <PanelBar
        key="discard"
        again={ask}
        title={many.discard?.title ?? (isNew ? "적은 내용을 버릴까요?" : "고친 내용을 버릴까요?")}
        items={[batch.unsure ? "앞서 보낸 것이 저장됐는지 아직 몰라요. 닫으면 목록에서 들어갔는지 봐 주세요." : many.discard ? many.discard.item : isNew || !names.length ? "저장하지 않으면 적은 내용이 사라져요." : `${josa(names.join("·"), "을/를")} 고쳤어요. 저장하지 않으면 사라져요.`]}
      >
        <Button
          variant="danger-soft"
          onClick={() => {
            enter.current = true;
            ask.go();
          }}
        >
          {ask.confirmLabel}
        </Button>
        <Button variant="primary" keys={["Esc"]} autoFocus onClick={cancelAsk}>
          계속 고치기
        </Button>
      </PanelBar>
    );
  } else if (ask?.kind === "load") {
    const j = many.jots.find((x) => x.key === ask.key);
    if (j) bar = <LoadBar key="load" many={many} target={j.form} onLoad={() => many.load(j.key)} onStay={cancelAsk} />;
  } else if (ask?.kind === "barcode") {
    const o = ask.other;
    bar = (
      <PanelBar
        key="barcode"
        title={`이 바코드는 ‘${o.name}’ 상품이 쓰고 있어요`}
        items={[
          [o.name, o.category || "분류 없음", `${formatPoints(o.price)}점`, o.createdAt && `등록 ${formatDay(todayKst(new Date(o.createdAt)))}`].filter(Boolean).join(" · "),
          "같은 상품이면 그 상품을 고쳐 주세요. 바코드를 잘못 적었으면 고친 뒤 다시 저장하세요.",
        ]}
      >
        <Button onClick={cancelAsk}>바코드 고치기</Button>
        <Button variant="primary" keys={["Enter"]} autoFocus onClick={() => (dirty ? setAsk({ kind: "open-other", other: o }) : go(() => onOpen(o.id)))}>
          그 상품 열기
        </Button>
      </PanelBar>
    );
  } else if (ask?.kind === "open-other") {
    const o = ask.other;
    bar = (
      <PanelBar key="open-other" title="적은 내용을 버리고 그 상품을 열까요?" items={["저장하지 않으면 적은 내용이 사라져요."]}>
        <Button variant="danger-soft" onClick={() => go(() => onOpen(o.id))}>
          버리고 그 상품 열기
        </Button>
        <Button variant="primary" keys={["Esc"]} autoFocus onClick={cancelAsk}>
          계속 고치기
        </Button>
      </PanelBar>
    );
  }

  return (
    <>
      {!floating && (
        <LeaveGuard
          active={() => latest.current.unsaved && !leaving.current}
          onBlock={(next, proceed, reset) =>
            setAsk({
              kind: "discard",
              confirmLabel: /^\/products\/\d+$/.test(next.pathname) ? "버리고 그 상품 열기" : next.pathname === "/products" && !next.search.includes("tab=") ? "버리고 닫기" : "버리고 이동",
              go: () => go(proceed),
              stay: reset,
            })
          }
        />
      )}
      {many.checking ? (
        <CheckPanel
          title="추가할 상품 점검"
          unit="건"
          listLabel="점검할 상품"
          empty="점검할 상품이 없어요."
          rows={many.jots.map((j, i) => ({
            ...results[i]!,
            key: j.key,
            name: many.nameOf(j.form),
            meta: (
              <>
                {j.form.category.trim() || "분류 없음"} · {j.form.price.trim() ? `${j.form.price.trim()}점` : "점수 없음"} ·{" "}
                <span className="num" translate="no">
                  {j.form.barcode.trim() || "바코드 없음"}
                </span>
              </>
            ),
          }))}
          checking={results.some((r) => r.state === "wait") && !check.isError}
          failed={check.isError && results.some((r) => r.state === "wait") ? { onRetry: () => void check.refetch(), retrying: check.isFetching } : undefined}
          saving={batch.saving}
          unsure={batch.unsure}
          submitLabel={`${formatCount(many.jots.length)}건 추가`}
          attention={batch.attention}
          editTitle={(n) => `${n}번째 상품 고치기`}
          editor={(key, finish) => {
            const j = many.jots.find((x) => x.key === key)!;
            const owner = found.get(askKey(askOf(j.form)))?.barcodeOwner?.name;
            const twin = twinOf(many.jots.map((x) => tidyBarcode(x.form.barcode) || null), many.jots.indexOf(j));
            const barcodeProblem = owner ? `${josa(`‘${owner}’`, "이/가")} 쓰는 바코드예요.` : twin >= 0 ? `적어 둔 ${twin + 1}번째 상품과 바코드가 같아요.` : undefined;
            return <RowEditor form={j.form} barcodeProblem={barcodeProblem} taken={!!owner} finish={finish} onSave={(f) => many.update(key, f)} />;
          }}
          onRemove={many.remove}
          onBack={many.toWrite}
          onCommit={() => void commit()}
          onClose={requestClose}
          bar={bar}
          onBarEscape={cancelAsk}
        />
      ) : (
        <SidePanel
          title={many.loaded ? "적어 둔 상품 고치기" : isNew ? "상품 추가" : "상품 정보"}
          description={description}
          shown={loaded ? (p?.id ?? "new") : null}
          onClose={requestClose}
          onEscape={escape}
          onSubmit={loaded ? submit : undefined}
          onMore={isNew && !many.loaded ? more : undefined}
          floating={floating}
          restoreFocus={restoreFocus}
          // 초점을 두고 여는 때는 지금 초점 그대로(다시 초점을 줘도 아무 일도 없다).
          initialFocus={() => (takeFocus ? null : (document.activeElement as HTMLElement | null))}
          top={
            stale ? (
              <>
                <Note tone="yellow" role="alert">
                  {"다른 자리에서 이 상품을 먼저 고쳤어요. 새 정보를 불러온 뒤 다시 고쳐 주세요. \n지금 적은 내용은 사라져요."}
                </Note>
                <Button ref={reloadButton} size="sm" icon="refresh" autoFocus pending={reloading} className="self-start" onClick={() => void reload()}>
                  새 정보 불러오기
                </Button>
              </>
            ) : many.jots.length > 0 ? (
              <JotTray many={many} asking={ask?.kind === "load" ? ask.key : undefined} onLoad={loadJot} onRemove={removeJot} />
            ) : loaded && p?.duplicateBarcode && form.barcode === base.form.barcode ? (
              <Note tone="yellow">{"이 바코드를 쓰는 상품이 또 있어요(옛 데이터). \n바코드를 찍으면 어느 상품이 담길지 알 수 없으니, 하나만 남기고 정리해 주세요."}</Note>
            ) : undefined
          }
          bar={bar}
          footer={
            loaded && (
              <>
                {isNew ? (
                  <span />
                ) : (
                  <Button
                    ref={deleteButton}
                    size="sm"
                    variant="danger-soft"
                    disabled={reloading || stale}
                    onClick={() => {
                      setAlreadyRequested(false);
                      setAsked({ name: base!.form.name, version: base!.version });
                      setConfirmDelete(true);
                    }}
                  >
                    {manager ? "상품 지우기" : "삭제 요청"}
                  </Button>
                )}
                <span className="flex flex-wrap items-center justify-end gap-2">
                  <Button keys={["Esc"]} onClick={escape}>
                    {many.loaded ? "고치지 않기" : "취소"}
                  </Button>
                  {isNew && !many.loaded && (
                    <Button keys={["Alt", "Enter"]} onClick={(e) => e.detail < 2 && more()}>
                      하나 더
                    </Button>
                  )}
                  {/* 두 번 누르기의 둘째가 방금 물은 것에 답하지 않게. */}
                  <Button type="submit" variant="primary" keys={["Ctrl", "Enter"]} pending={pending} disabled={saveBlocked} onClick={(e) => e.detail > 1 && e.preventDefault()}>
                    {many.loaded ? "고쳐서 넣기" : many.jots.length > 0 ? `${formatCount(many.count)}건 점검하기` : isNew ? "추가" : "저장"}
                  </Button>
                </span>
              </>
            )
          }
        >
          {loadFailed ? (
            <ErrorBox
              title={detail.error instanceof ApiError && detail.error.status === 404 ? "상품을 찾지 못했어요" : "상품 정보를 불러오지 못했어요"}
              onRetry={() => void detail.refetch()}
              retrying={detail.isFetching}
            >
              {detail.error instanceof ApiError && detail.error.status === 404 ? "그사이 지워졌을 수 있어요." : undefined}
            </ErrorBox>
          ) : !loaded ? (
            <Skeleton />
          ) : (
            <fieldset
              disabled={reloading}
              aria-busy={pending || undefined}
              className="contents"
              onFocus={(e) => {
                const k = FIELDS.find((f) => fieldId(f) === e.target.id);
                if (k) lastField.current = k;
              }}
            >
              <ProductFields
                uid={uid}
                form={form}
                errors={{ ...errors, barcode: barcodeErr }}
                set={set}
                madeCode={madeCode}
                onMade={setMadeCode}
                isLocked={() => locked.current}
                onScanFirst={isNew && !many.loaded ? scanFirst : undefined}
                onScan={isNew ? () => setScannedFirst(true) : undefined}
                kept={many.kept.includes("category")}
                askedCategory={newCategory.asked}
              />
            </fieldset>
          )}
        </SidePanel>
      )}

      {id !== null && base && (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={manager ? `${asked?.name ?? base.form.name} 상품을 지울까요?` : `${asked?.name ?? base.form.name} 상품 삭제를 요청할까요?`}
          description={
            <span className="keep-lines">
              {manager
                ? "상품만 지워지고 이미 남은 제공 기록은 그대로예요. \n지운 상품은 되돌릴 수 없어요."
                : "책임자가 승인하면 지워져요. \n이미 남은 제공 기록은 그대로예요."}
            </span>
          }
          confirmLabel={manager ? "상품 지우기" : "삭제 요청"}
          cancelLabel={alreadyRequested ? "닫기" : "취소"}
          confirmDisabled={alreadyRequested}
          destructive
          restoreFocus={() => (leaving.current ? restoreFocus?.() : (reloadButton.current ?? deleteButton.current)?.focus())}
          onConfirm={async () => {
            let r: Awaited<ReturnType<typeof deleteProduct>>;
            try {
              r = await deleteProduct(id, asked?.version ?? base.version ?? "");
            } catch (err) {
              if (err instanceof ApiError && err.code === "ALREADY_REQUESTED") {
                setAlreadyRequested(true);
                return false;
              }
              // 이 판도 옛 정보를 보고 있으면 다시 눌러도 막힌다. 창을 닫으면 새로 불러올 수 있게 한다.
              if (err instanceof ApiError && err.code === "STALE" && asked?.version === base.version) setStale(true);
              if (err instanceof ApiError) throw err;
              throw new ApiError(0, "UNKNOWN", "지우지 못했어요. 잠시 뒤 다시 눌러 주세요.");
            }
            leaving.current = true;
            invalidate();
            if (r.kind === "requested") {
              toastSuccess("승인 요청을 보냈어요. 책임자가 승인하면 지워져요.");
              onClose();
            } else {
              toastSuccess("상품을 지웠어요.");
              (onDeleted ?? onClose)();
            }
            return true;
          }}
        >
          {alreadyRequested && (
            <Note tone="yellow" role="alert">
              이 상품을 지우는 승인 요청이 이미 기다리고 있어요.
            </Note>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}

/** 점검에서 펼친 줄. 고치기 끝(finish)을 누르면 빈 칸·형식을 보고, 맞으면 그 자리에 돌려놓는다. */
function RowEditor({ form: from, barcodeProblem, taken, finish, onSave }: { form: ProductForm; /** 다른 상품과 겹친 바코드일 때 칸에 보일 말. */ barcodeProblem?: string; /** 이미 등록된 상품이 쓰는 바코드인가. */ taken: boolean; finish: RefObject<(() => boolean) | null>; onSave: (f: ProductForm) => void }) {
  const uid = useId();
  const [form, setForm] = useState(from);
  /** 빈 칸·형식과, 점검에서 찾은 겹친 바코드(바코드를 바꾸지 않은 동안). */
  const check = (f: ProductForm, problem: string | undefined): ProductErrors => {
    const e = validateProduct(f).errors;
    return e.barcode || !problem || tidyBarcode(f.barcode) !== tidyBarcode(from.barcode) ? e : { ...e, barcode: problem };
  };
  const [errors, setErrors] = useState<ProductErrors>(() => check(from, barcodeProblem));
  const [madeCode, setMadeCode] = useState<string | null>(null);
  const newCategory = useCategoryAsk();
  const focusFirst = (e: ProductErrors) => document.getElementById(productFieldId(uid, FIELDS.find((k) => e[k]) ?? "name"))?.focus();
  useChangeEffect(() => {
    focusFirst(errors);
    // 펼칠 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    finish.current = () => {
      // 적어 둔 것끼리 겹친 것은 다른 줄에서 고칠 수도 있어 막지 않는다.
      const e = check(form, taken ? barcodeProblem : undefined);
      if (Object.keys(e).length > 0) {
        setErrors(e);
        focusFirst(e);
        return false;
      }
      if (newCategory.ask(form.category, from.category)) {
        document.getElementById(productFieldId(uid, "category"))?.focus();
        return false;
      }
      onSave(form);
      return true;
    };
    return () => {
      finish.current = null;
    };
  });
  return (
    <div className="flex flex-col gap-3">
      <ProductFields
        uid={uid}
        form={form}
        errors={errors}
        set={(k, v) => {
          setForm((f) => ({ ...f, [k]: v }));
          setErrors((e) => ({ ...e, [k]: undefined }));
        }}
        madeCode={madeCode}
        onMade={setMadeCode}
        askedCategory={newCategory.asked}
      />
    </div>
  );
}

/** 고친 채로 다른 주소로 가려 하면(뒤로 가기 포함) 멈추고 판에서 묻게 한다. */
function LeaveGuard({ active, onBlock }: { active: () => boolean; onBlock: (next: Location, proceed: () => void, reset: () => void) => void }) {
  const blocker = useLeaveBlocker(({ currentLocation: a, nextLocation: b }) => active() && a.pathname !== b.pathname);
  useChangeEffect(() => {
    if (blocker.state === "blocked") onBlock(blocker.location, blocker.proceed, blocker.reset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker]);
  return null;
}

/** 받아 오는 동안 칸 자리(세 줄)를 옅게. 금방 오면 보이지 않게 조금 늦게 나타난다. */
function Skeleton() {
  return (
    <div role="status" aria-label="상품 정보를 불러오는 중" className="flex [animation:overlay-in_120ms_150ms_both] flex-col gap-4">
      {[0, 1, 2].map((i) => (
        <span key={i} className="mt-[26px] block h-11.5 animate-pulse rounded-ctl bg-fillh" />
      ))}
    </div>
  );
}
