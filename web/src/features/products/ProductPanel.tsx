import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useBlocker, type Location } from "react-router";
import { ApiError } from "../../api/client";
import {
  createProduct,
  deleteProduct,
  makeStoreBarcode,
  policyBoardKey,
  productKey,
  productsKey,
  updateProduct,
  useProduct,
  type ProductView,
} from "../../api/products";
import { useCategories, type Product } from "../../api/provision";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBox } from "../../components/ErrorBox";
import { Field, inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { Note } from "../../components/Note";
import { PanelBar, SidePanel } from "../../components/SidePanel";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatDay, todayKst } from "../../lib/format";
import { josa } from "../../lib/josa";
import { formatPoints, isEan13 } from "../../lib/points";
import { BARCODE_REQUIRED, tidyBarcode, validateProduct, type ProductErrors, type ProductForm } from "./validate";

export type ProductTarget = { kind: "new" } | { kind: "edit"; id: number };

/** 아래 단추 줄 자리에 뜨는 물음. */
type Ask =
  /** 버릴까요(닫기, 다른 상품 열기, 다른 화면으로 가기). */
  | { kind: "discard"; confirmLabel: string; go: () => void; stay?: () => void }
  /** 저장하려는 바코드를 다른 상품이 쓰고 있다. */
  | { kind: "barcode"; other: OtherProduct }
  /** 그 상품을 열려는데 적던 내용이 있다. */
  | { kind: "open-other"; other: OtherProduct };
type OtherProduct = Product & { createdAt?: string };

const EMPTY: ProductForm = { name: "", category: "", price: "", barcode: "" };
const formOf = (p: Product): ProductForm => ({ name: p.name, category: p.category, price: String(p.price), barcode: p.barcode ?? "" });
const LABEL: Record<keyof ProductForm, string> = { name: "상품 이름", category: "분류", price: "점수", barcode: "바코드" };
const FIELDS = Object.keys(LABEL) as (keyof ProductForm)[];
const changedFields = (a: ProductForm, b: ProductForm) => FIELDS.filter((k) => a[k] !== b[k]);

const registered = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Seoul",
});

interface Props {
  target: ProductTarget;
  manager: boolean;
  onClose: () => void;
  onOpen: (id: number) => void;
  /** 새로 추가한 상품의 정보 판으로 바꾼다. */
  onCreated?: (id: number) => void;
  /** 책임자가 지운 뒤. 없으면 onClose. */
  onDeleted?: () => void;
  /** 열 때 칸으로 초점을 옮길지. 표에서 ↑↓로 훑으며 바꿔 여는 동안에는 초점을 표에 둔다. */
  takeFocus?: boolean;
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
  return <PanelFor key={props.target.kind === "edit" ? props.target.id : "new"} {...props} />;
}

function PanelFor({ target, manager, onClose, onOpen, onCreated, onDeleted, takeFocus = true, floating = false, restoreFocus }: Props) {
  const qc = useQueryClient();
  const isNew = target.kind === "new";
  const id = target.kind === "edit" ? target.id : null;
  const detail = useProduct(id);
  const categories = useCategories();
  const uid = useId();
  const [form, setForm] = useState<ProductForm>(EMPTY);
  /** 불러온(또는 막 저장한) 값과 그 판. 아직 못 받았으면 null. */
  const [base, setBase] = useState<{ form: ProductForm; version: string | null } | null>(isNew ? { form: EMPTY, version: null } : null);
  const [errors, setErrors] = useState<ProductErrors>({});
  const [ask, setAsk] = useState<Ask | null>(null);
  const [stale, setStale] = useState(false);
  const [pending, setPending] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [making, setMaking] = useState(false);
  /** 「바코드 만들기」로 넣은 번호. 칸이 그대로인 동안 안내를 보여 준다. */
  const [madeCode, setMadeCode] = useState<string | null>(null);
  /** 빈 판에서 바코드부터 찍었다. */
  const [scannedFirst, setScannedFirst] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** 지울지 물을 때 보여 준 상품. 묻는 사이 다른 자리에서 고치면 판은 새 내용을 따라가지만, 지우기는 물었던 판으로 보내 서버가 막게 한다. */
  const [asked, setAsked] = useState<{ name: string; version: string | null } | null>(null);
  const [alreadyRequested, setAlreadyRequested] = useState(false);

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
  const latest = useRef({ form, dirty });
  useEffect(() => {
    latest.current = { form, dirty };
  });

  const fieldId = (k: keyof ProductForm) => `${uid}-${k}`;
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
  // 표에서 훑다가 그 줄에서 Enter를 누르면 칸으로 들어온다.
  const tookFocus = useRef(takeFocus);
  useEffect(() => {
    if (takeFocus && !tookFocus.current) focusField("name");
    tookFocus.current = takeFocus;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [takeFocus]);

  const set = (k: keyof ProductForm, v: string) => {
    if (locked.current) return;
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: undefined }));
    // 바코드를 고치면 겹쳤다는 띠는 거둔다.
    if (k === "barcode" && ask?.kind === "barcode") setAsk(null);
  };

  /** 비어 있는 꼭 적는 칸(이름 → 점수 → 바코드). */
  const firstEmpty = (f: ProductForm) => (["name", "price", "barcode"] as const).find((k) => f[k].trim() === "");

  // 바코드 리더기는 번호 끝에 Enter를 보낸다. 그때 저장하지 않고 다음 빈 칸으로 간다.
  function onBarcodeEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const empty = firstEmpty(form);
    if (isNew && isEan13(tidyBarcode(form.barcode))) setScannedFirst(true);
    if (empty) focusField(empty);
  }
  // 판을 열면 커서가 상품 이름 칸에 있다. 거기서 바로 바코드를 찍으면 바코드 칸으로 옮겨 넣는다.
  function onNameEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !isNew || form.barcode !== "" || !isEan13(form.name.trim())) return;
    e.preventDefault();
    const code = form.name.trim();
    setForm((f) => ({ ...f, name: "", barcode: code }));
    setErrors({});
    setScannedFirst(true);
  }

  async function makeBarcode() {
    if (making || locked.current) return;
    const before = form.barcode;
    setMaking(true);
    try {
      const code = await makeStoreBarcode();
      // 기다리는 사이 바코드를 찍었거나 저장·다시 받기를 시작했으면 그 값을 덮지 않는다.
      if (!alive.current || locked.current || latest.current.form.barcode !== before) return;
      setMadeCode(code);
      set("barcode", code);
      focusField(firstEmpty({ ...latest.current.form, barcode: code }) ?? "barcode");
    } catch (err) {
      toastError(err, "바코드를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      if (alive.current) setMaking(false);
    }
  }

  function invalidate() {
    void qc.invalidateQueries({ queryKey: productsKey });
    // 분류 정책 판의 분류별 상품 수도 바뀐다.
    void qc.invalidateQueries({ queryKey: policyBoardKey });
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
    locked.current = true;
    setPending(true);
    try {
      if (id === null) {
        const p = await createProduct(v.input);
        invalidate();
        toastSuccess("상품을 추가했어요.");
        if (!alive.current) return;
        leaving.current = true;
        if (onCreated) onCreated(p.id);
        else onClose();
        return;
      }
      const r = await updateProduct(id, base.version ?? "", v.input);
      // 다시 받기 전까지 옛 정보가 이 판을 되돌리지 않게 캐시부터 새 값으로 둔다.
      qc.setQueryData<ProductView>(productKey(id), (p) => p && { ...p, ...r.product, version: r.version });
      invalidate();
      toastSuccess("상품을 저장했어요.");
      if (!alive.current) return;
      const f = formOf(r.product);
      setForm(f);
      setBase({ form: f, version: r.version });
      setErrors({});
      setStale(false);
      setMadeCode(null);
      // 저장하는 사이 다른 데로 가려던 물음은 더 필요 없다.
      setAsk((a) => {
        if (a?.kind === "discard") a.stay?.();
        return null;
      });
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

  const go = (run: () => void) => {
    leaving.current = true;
    run();
  };
  function cancelAsk() {
    const back = ask?.kind === "discard" ? lastField.current : "barcode";
    if (ask?.kind === "discard") ask.stay?.();
    wantFocus.current = back;
    setAsk(null);
  }
  /** ×, 취소, Esc. 물음이 떠 있을 때의 Esc는 「계속 고치기」다. */
  function requestClose() {
    if (pending) return;
    if (ask) cancelAsk();
    else if (dirty) setAsk({ kind: "discard", confirmLabel: "버리고 닫기", go: () => go(onClose) });
    else onClose();
  }

  const missing = !isNew && base !== null && base.form.barcode === "" && form.barcode === "";
  const barcodeErr = errors.barcode ?? (missing ? BARCODE_REQUIRED : undefined);
  const saveBlocked = missing || reloading;
  const loaded = base !== null;
  const loadFailed = !loaded && detail.isError;
  const p = detail.data;

  let description: ReactNode;
  if (isNew) {
    const left = (["name", "price"] as const).filter((k) => form[k].trim() === "").map((k) => LABEL[k]);
    description =
      scannedFirst && form.barcode !== "" && left.length > 0
        ? `바코드를 읽었어요. ${left.length === 2 ? "상품 이름과 점수를" : josa(left[0]!, "을/를")} 적어 주세요.`
        : "상품 이름, 점수, 바코드를 모두 적어요.";
  } else if (loaded && p) description = `등록 ${registered.format(new Date(p.createdAt))}`;

  let bar: ReactNode;
  if (ask?.kind === "discard") {
    const names = base ? changedFields(form, base.form).map((k) => LABEL[k]) : [];
    bar = (
      <PanelBar
        key="discard"
        title={isNew ? "적은 내용을 버릴까요?" : "고친 내용을 버릴까요?"}
        items={[isNew || !names.length ? "저장하지 않으면 적은 내용이 사라져요." : `${josa(names.join("·"), "을/를")} 고쳤어요. 저장하지 않으면 사라져요.`]}
      >
        <Button variant="danger-soft" onClick={ask.go}>
          {ask.confirmLabel}
        </Button>
        <Button variant="primary" keys={["Esc"]} autoFocus onClick={cancelAsk}>
          계속 고치기
        </Button>
      </PanelBar>
    );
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
          active={() => latest.current.dirty && !leaving.current}
          dirty={dirty}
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
      <SidePanel
        title={isNew ? "상품 추가" : "상품 정보"}
        description={description}
        onClose={requestClose}
        onSubmit={loaded ? () => void save() : undefined}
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
              <Button size="sm" icon="refresh" autoFocus pending={reloading} className="self-start" onClick={() => void reload()}>
                새 정보 불러오기
              </Button>
            </>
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
                  size="sm"
                  variant="danger-soft"
                  disabled={reloading}
                  onClick={() => {
                    setAlreadyRequested(false);
                    setAsked({ name: base!.form.name, version: base!.version });
                    setConfirmDelete(true);
                  }}
                >
                  {manager ? "상품 지우기" : "삭제 요청"}
                </Button>
              )}
              <span className="flex items-center gap-2">
                <Button keys={["Esc"]} onClick={requestClose}>
                  취소
                </Button>
                <Button type="submit" variant="primary" keys={["Ctrl", "Enter"]} pending={pending} disabled={saveBlocked}>
                  {isNew ? "추가" : "저장"}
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
            <Field id={fieldId("name")} label={LABEL.name} error={errors.name}>
              <input
                id={fieldId("name")}
                name="product-name"
                autoComplete="off"
                maxLength={80}
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                onKeyDown={onNameEnter}
                aria-required
                aria-invalid={!!errors.name || undefined}
                aria-describedby={errors.name ? `${fieldId("name")}-error` : undefined}
                className={inputClass(!!errors.name)}
              />
            </Field>
            <div className="grid grid-cols-[1.4fr_1fr] items-start gap-3.5">
              <Field id={fieldId("category")} label={LABEL.category} hint="비워도 돼요" error={errors.category}>
                <input
                  id={fieldId("category")}
                  name="product-category"
                  autoComplete="off"
                  list={`${uid}-categories`}
                  maxLength={40}
                  placeholder="고르거나 적어요"
                  value={form.category}
                  onChange={(e) => set("category", e.target.value)}
                  aria-invalid={!!errors.category || undefined}
                  aria-describedby={errors.category ? `${fieldId("category")}-error` : undefined}
                  className={inputClass(!!errors.category)}
                />
                <datalist id={`${uid}-categories`}>
                  {categories.data?.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </Field>
              <Field id={fieldId("price")} label={LABEL.price} error={errors.price}>
                <input
                  id={fieldId("price")}
                  name="product-price"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="예: 1.5"
                  value={form.price}
                  onChange={(e) => set("price", e.target.value)}
                  aria-required
                  aria-invalid={!!errors.price || undefined}
                  aria-describedby={errors.price ? `${fieldId("price")}-error` : undefined}
                  className={inputClass(!!errors.price, "num")}
                />
              </Field>
            </div>
            <div className="flex items-start gap-3.5">
              <div className="min-w-0 flex-1">
                <Field id={fieldId("barcode")} label={LABEL.barcode} error={barcodeErr}>
                  <div className="relative">
                    <input
                      id={fieldId("barcode")}
                      name="product-barcode"
                      inputMode="numeric"
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="리더기로 찍거나 ‘바코드 만들기’"
                      value={form.barcode}
                      onChange={(e) => set("barcode", e.target.value.replace(/[^\d\s-]/g, "").slice(0, 17))}
                      onKeyDown={onBarcodeEnter}
                      aria-required
                      aria-invalid={!!barcodeErr || undefined}
                      aria-describedby={barcodeErr ? `${fieldId("barcode")}-error` : madeCode === form.barcode ? `${fieldId("barcode")}-made` : undefined}
                      className={inputClass(!!barcodeErr, "num pr-10")}
                    />
                    <Icon name="scan" className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-mut" />
                  </div>
                  {madeCode !== null && madeCode === form.barcode && !barcodeErr && (
                    <p id={`${fieldId("barcode")}-made`} role="status" className="text-[12.5px] text-mut">
                      가게 안에서만 쓰는 번호예요. 시중 상품·등록된 바코드와 겹치지 않아요.
                    </p>
                  )}
                </Field>
              </div>
              {/* 이름표 줄 높이만큼 내려 칸과 나란히. */}
              <Button icon="bars" pending={making} className="mt-[26px] h-11.5!" onClick={() => void makeBarcode()}>
                바코드 만들기
              </Button>
            </div>
          </fieldset>
        )}
      </SidePanel>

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
          onConfirm={async () => {
            let r: Awaited<ReturnType<typeof deleteProduct>>;
            try {
              r = await deleteProduct(id, asked?.version ?? base.version ?? "");
            } catch (err) {
              if (err instanceof ApiError && err.code === "ALREADY_REQUESTED") {
                setAlreadyRequested(true);
                return false;
              }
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

/** 고친 채로 다른 주소로 가려 하면(뒤로 가기 포함) 멈추고 판에서 묻게 한다. 새로 고침·창 닫기는 브라우저가 묻는다. */
function LeaveGuard({ active, dirty, onBlock }: { active: () => boolean; dirty: boolean; onBlock: (next: Location, proceed: () => void, reset: () => void) => void }) {
  const blocker = useBlocker(({ currentLocation: a, nextLocation: b }) => active() && a.pathname !== b.pathname);
  useEffect(() => {
    if (blocker.state === "blocked") onBlock(blocker.location, blocker.proceed, blocker.reset);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return null;
}

/** 받아 오는 동안 칸 자리(세 줄)를 옅게. */
function Skeleton() {
  return (
    <div role="status" aria-label="상품 정보를 불러오는 중" className="flex flex-col gap-4">
      {[0, 1, 2].map((i) => (
        <span key={i} className="mt-[26px] block h-11.5 animate-pulse rounded-ctl bg-fillh" />
      ))}
    </div>
  );
}
