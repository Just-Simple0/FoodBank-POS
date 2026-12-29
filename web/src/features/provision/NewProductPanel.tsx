import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError } from "../../api/client";
import { useCategories, useCreateProduct, type Product } from "../../api/provision";
import { Button } from "../../components/Button";
import { ComboArrow, comboClass, inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { josa } from "../../lib/josa";
import { growIn } from "../../lib/motion";
import { isEan13 } from "../../lib/points";
import { validateProduct, type ProductErrors, type ProductForm } from "../products/validate";
import { useScanBurst } from "./scanBurst";
import { useChangeEffect } from "../../lib/useChangeEffect";

/** 열려 있는 등록 칸의 비어 있는 첫 칸(다 적었으면 이름)으로 초점을 옮긴다. 열려 있지 않으면 false. */
export function focusPanel(): boolean {
  const all = [...document.querySelectorAll<HTMLInputElement>("[data-new-product] input:not([data-leaving] *)")];
  const el = all.find((i) => i.value === "") ?? all[0];
  el?.focus();
  return el !== undefined;
}

const FIELDS = ["name", "category", "price", "barcode"] as const;
type FieldName = (typeof FIELDS)[number];

/**
 * 처음 보는 바코드 등록 칸(PRV-03). 창을 띄우지 않고 바코드 칸 바로 아래에 열어, 대기 줄과 담은 물품이 그대로 보인다.
 * 담당자도 바로 등록한다. Enter로 등록하고 담기, Esc로 닫기. 이름으로 찾다가 왔으면 바코드 칸도 함께 보인다(바코드는 필수, #36).
 */
export function NewProductPanel({
  name = "",
  barcode,
  customerName,
  onScan,
  onCreated,
  onClose,
  onPendingChange,
}: {
  name?: string;
  barcode?: string;
  customerName: string;
  /** 이 칸에 초점이 있을 때 찍힌 다른 바코드를 상품 칸으로 넘긴다. */
  onScan: (code: string) => void;
  onCreated: (p: Product) => void;
  onClose: () => void;
  /** 등록 요청을 보내고 답을 기다리는 동안 true. */
  onPendingChange: (pending: boolean) => void;
}) {
  const id = useId();
  const create = useCreateProduct();
  const categories = useCategories();
  const formRef = useRef<HTMLFormElement>(null);
  const [form, setForm] = useState<ProductForm>({ name, category: "", price: "", barcode: barcode ?? "" });
  const [errors, setErrors] = useState<ProductErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  /** 지금 없는 분류라 정말 새로 만들지 물은 분류. 그대로 한 번 더 누르면 만든다. */
  const [askedCategory, setAskedCategory] = useState<string | null>(null);
  const bursts = { name: useScanBurst(), category: useScanBurst(), price: useScanBurst(), barcode: useScanBurst() };
  const pending = create.isPending;
  // 아래의 담은 물품이 툭 밀리지 않게 높이를 늘리며 열린다.
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => growIn(slot.current!), []);
  useEffect(() => {
    onPendingChange(pending);
    return () => onPendingChange(false);
  }, [pending, onPendingChange]);

  const input = (f: FieldName) => formRef.current?.querySelector<HTMLInputElement>(`[data-field="${f}"]`);
  useChangeEffect(() => {
    // 이름을 이미 적어 왔으면 비어 있는 점수 칸부터.
    const el = input(name ? "price" : "name");
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest" });
    // 열릴 때만.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const latest = useRef({ pending, onClose });
  useEffect(() => {
    latest.current = { pending, onClose };
  });
  useEffect(() => {
    // 초점이 상품 칸이나 표에 있어도 Esc로 닫는다. 펼친 목록·확인 창이 먼저 쓴 Esc는 지나친다.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || latest.current.pending) return;
      e.preventDefault();
      latest.current.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function change(f: FieldName, value: string) {
    bursts[f].track(form[f], value);
    setForm((v) => ({ ...v, [f]: value }));
    if (errors[f]) setErrors((e) => ({ ...e, [f]: undefined }));
  }

  /** 이 칸에 방금 찍힌 바코드와 그 앞에 적혀 있던 글자. 찍힌 것이 없으면 null. */
  function scanned(f: FieldName): { base: string; code: string } | null {
    const { base, burst } = bursts[f].split(form[f]);
    bursts[f].reset();
    return isEan13(burst) ? { base, code: burst } : null;
  }

  async function submit(form: ProductForm) {
    if (pending) return;
    const { input: body, errors: errs } = validateProduct(form);
    if (!form.name.trim()) errs.name = "상품 이름을 적어 주세요.";
    if (errs.price) errs.price = "점수는 0부터 999.5까지 0.5점 단위로 적어 주세요(예: 1, 1.5).";
    if (!form.barcode.trim()) errs.barcode = "바코드를 찍어 주세요. 바코드가 없는 상품은 상품 탭에서 등록할 수 있어요.";
    setErrors(errs);
    setFormError(null);
    const bad = FIELDS.find((f) => errs[f]);
    if (bad || !body) {
      if (bad) input(bad)?.focus();
      return;
    }
    // 분류를 적다 만 채('통') 누르면 새 분류가 생겨 분류 한도에서 빠진다. 없는 분류는 한 번 묻는다.
    if (body.category && categories.data && !categories.data.some((c) => c.trim() === body.category) && askedCategory !== body.category) {
      setAskedCategory(body.category);
      input("category")?.focus();
      return;
    }
    try {
      onCreated(await create.mutateAsync(body));
    } catch (err) {
      if (err instanceof ApiError && err.code === "BARCODE_EXISTS" && err.details?.product) {
        // 그사이 다른 자리에서 같은 바코드를 등록했으면 그 상품을 담는다.
        onCreated(err.details.product as Product);
        return;
      }
      setFormError(err instanceof ApiError ? err.message : "등록하지 못했어요. 잠시 뒤 다시 해 주세요.");
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    // 누르고 있어도 한 번만(물은 것에 저절로 답하지 않게).
    if (e.repeat) return;
    const f = e.target.dataset.field as FieldName;
    const scan = scanned(f);
    if (!scan) return void submit(form);
    if (f === "barcode") {
      const next = { ...form, barcode: scan.code };
      setForm(next);
      return void submit(next);
    }
    // 글자 칸에 바코드가 찍혔으면 그 숫자만 걷어 상품 칸으로 넘긴다(상품 이름이 바코드로 등록되지 않게).
    setForm((v) => ({ ...v, [f]: scan.base }));
    onScan(scan.code);
  }

  const field = (f: FieldName, label: string, hint?: string, extra?: React.ComponentProps<"input">) => (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={`${id}-${f}`} className="text-[13.5px] font-bold">
        {label}
      </label>
      <div className="relative">
        <input
          id={`${id}-${f}`}
          data-field={f}
          name={`product-${f}`}
          autoComplete="off"
          aria-invalid={!!errors[f] || undefined}
          aria-describedby={[errors[f] && `${id}-${f}-error`, hint && `${id}-${f}-hint`].filter(Boolean).join(" ") || undefined}
          className={inputClass(!!errors[f], f === "price" || f === "barcode" ? "num" : extra?.list ? comboClass : undefined)}
          value={form[f]}
          readOnly={pending}
          onChange={(e) => change(f, e.target.value)}
          {...extra}
        />
        {extra?.list && <ComboArrow />}
      </div>
      {hint && (
        <small id={`${id}-${f}-hint`} className="text-[12.5px] text-mut">
          {hint}
        </small>
      )}
    </div>
  );
  const shownErrors = FIELDS.filter((f) => errors[f]);
  const typedCategory = form.category.trim().replace(/\s+/g, " ");
  const asking = askedCategory !== null && askedCategory === typedCategory;
  const alike = asking ? (categories.data ?? []).filter((c) => c.includes(typedCategory) || typedCategory.includes(c)).slice(0, 3) : [];

  return (
    <div ref={slot} className="flow-root">
      <form
        ref={formRef}
        noValidate
        data-new-product=""
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-desc`}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void submit(form);
        }}
        onKeyDown={onKeyDown}
        className="mt-1.5 flex flex-col gap-3.5 rounded-panel bg-surface px-[18px] py-4 shadow-[0_0_0_2px_var(--carrot),0_10px_26px_var(--shadow3)]"
      >
        <div className="flex items-center gap-3">
          <span className="flex size-9.5 shrink-0 items-center justify-center rounded-ctl bg-carrotbg text-carrotink">
            <Icon name="scan" />
          </span>
          <div className="min-w-0">
            <h3 id={`${id}-title`} className="text-[16px] font-bold text-forest">
              {barcode ? "처음 보는 바코드예요" : "새 상품으로 등록"}
            </h3>
            <p id={`${id}-desc`} className="num text-[13px] text-mut">
              {barcode && `${barcode} · `}등록하면 {customerName}님에게 바로 담겨요
            </p>
          </div>
        </div>
        <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(6rem,1fr)] items-start gap-3.5">
          {field("name", "상품 이름", undefined, { maxLength: 60 })}
          {field("category", "분류", "고르거나 새로 적어요", { maxLength: 30, list: `${id}-categories` })}
          {field("price", "점수", "0.5점 단위", { inputMode: "decimal", placeholder: "예: 1.5" })}
        </div>
        <datalist id={`${id}-categories`}>
          {categories.data?.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        {!barcode && field("barcode", "바코드", "상품에 붙은 바코드를 찍어 주세요", { inputMode: "numeric", spellCheck: false, onFocus: (e) => e.target.select() })}
        <div role="alert" className="flex flex-col gap-1 text-[13px] font-semibold text-red empty:hidden">
          {shownErrors.map((f) => (
            <p key={f} id={`${id}-${f}-error`} className="flex items-start gap-[5px]">
              <Icon name="alert" size={14} className="mt-[3px]" />
              {errors[f]}
            </p>
          ))}
          {formError && <p>{formError}</p>}
        </div>
        <div role="status" className="empty:hidden">
          {asking && (
            <p className="keep-lines flex items-start gap-[5px] text-[13px] font-semibold text-warn">
              <Icon name="alert" size={14} className="mt-[3px]" />
              {`${josa(`‘${typedCategory}’`, "은/는")} 아직 없는 분류예요.${alike.length ? ` 있는 분류: ${alike.join(", ")}.` : ""}\n새 분류로 만들려면 한 번 더 누르고, 아니면 분류를 고쳐 주세요.`}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="num text-[13px] text-mut">{barcode && `바코드 ${barcode}`}</span>
          <span className="flex gap-2">
            <Button keys={["Esc"]} disabled={pending} onClick={onClose}>
              취소
            </Button>
            {/* 두 번 누르기의 둘째가 방금 물은 것에 답하지 않게. */}
            <Button type="submit" variant="primary" keys={["Enter"]} pending={pending} onClick={(e) => e.detail > 1 && e.preventDefault()}>
              등록하고 담기
            </Button>
          </span>
        </div>
      </form>
    </div>
  );
}
