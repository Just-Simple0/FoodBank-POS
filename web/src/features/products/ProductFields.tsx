import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { makeStoreBarcode } from "../../api/products";
import { useCategories } from "../../api/provision";
import { KeptTag } from "../../components/AddMany";
import { Button } from "../../components/Button";
import { ComboArrow, comboClass, Field, inputClass } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { toastError } from "../../components/toast";
import { alikeCategories, markSpaces, tidyCategory } from "../../lib/category";
import { josa } from "../../lib/josa";
import { isEan13 } from "../../lib/points";
import { tidyBarcode, type ProductErrors, type ProductForm } from "./validate";

export const LABEL: Record<keyof ProductForm, string> = { name: "상품 이름", category: "분류", price: "점수", barcode: "바코드" };
export const FIELDS = Object.keys(LABEL) as (keyof ProductForm)[];
export const productFieldId = (uid: string, k: keyof ProductForm) => `${uid}-${k}`;

/** 비어 있는 꼭 적는 칸(이름 → 점수 → 바코드). */
const firstEmpty = (f: ProductForm) => (["name", "price", "barcode"] as const).find((k) => f[k].trim() === "");

/** 지금 없는 분류를 적었을 때의 물음. 물품 제공의 새 상품 등록 칸과 같이 쓴다. all이 없으면 분류 목록을 아직 받지 못한 것이다. */
export function NewCategoryAsk({ category, all }: { category: string; all: readonly string[] | undefined }) {
  // 묻는 사이 목록을 받아 보니 있는 분류면 더 물을 것이 없다.
  if (all?.includes(category)) return null;
  const alike = alikeCategories(category, all ?? []).slice(0, 3);
  return (
    <p className="keep-lines flex items-start gap-[5px] text-[13px] font-semibold text-warn">
      <Icon name="alert" size={14} className="mt-[3px]" />
      {all
        ? `${josa(`‘${category}’`, "은/는")} 아직 없는 분류예요.${alike.length ? ` 있는 분류: ${alike.map(markSpaces).join(", ")}.` : ""}\n새 분류로 만들려면 한 번 더 누르고, 아니면 분류를 고쳐 주세요.`
        : `분류 목록을 받지 못해, ${josa(`‘${category}’`, "이/가")} 이미 있는 분류인지 확인하지 못했어요.\n이대로 저장하려면 한 번 더 누르고, 아니면 분류를 고쳐 주세요.`}
    </p>
  );
}

/**
 * 비슷한 분류가 있는데 새 분류를 적었으면 저장하기 전에 한 번 묻는다(#113). 그대로 한 번 더 누르면 지나간다.
 * 비슷한 것이 없으면 묻지 않는다: 상품 탭에서는 새 분류를 만드는 일이 흔하다. 분류 목록을 아직 받지 못했으면 견줄 수 없으니 묻고, 다시 받아 본다.
 */
export function useCategoryAsk() {
  const { data: categories, refetch } = useCategories();
  const [asked, setAsked] = useState<string | null>(null);
  return {
    asked,
    /** 물었으면 true. base는 불러온 분류(그대로 두면 묻지 않는다). */
    ask(typed: string, base?: string): boolean {
      const category = tidyCategory(typed);
      if (!category || typed === base || category === asked) return false;
      if (!categories) void refetch();
      else if (categories.includes(category) || alikeCategories(category, categories).length === 0) return false;
      setAsked(category);
      return true;
    },
  };
}

/** 상품 칸 넷과 「바코드 만들기」. 상품 추가·정보 판과 저장 전 점검의 펼친 줄이 같이 쓴다. */
export function ProductFields({
  uid,
  form,
  errors,
  set,
  madeCode,
  onMade,
  isLocked = () => false,
  onScanFirst,
  onScan,
  kept = false,
  askedCategory = null,
}: {
  uid: string;
  form: ProductForm;
  errors: ProductErrors;
  set: (k: keyof ProductForm, v: string) => void;
  /** 「바코드 만들기」로 넣은 번호. 칸이 그대로인 동안 안내를 보여 준다. */
  madeCode: string | null;
  onMade: (code: string) => void;
  /** 저장하거나 새로 받는 중이라 값을 받지 않는지. */
  isLocked?: () => boolean;
  /** 빈 판의 이름 칸에서 바코드부터 찍었을 때(바코드 칸으로 옮겨 넣는다). */
  onScanFirst?: (code: string) => void;
  /** 바코드 칸에서 찍었을 때. */
  onScan?: () => void;
  /** 분류가 앞 건의 값을 이어 쓴 것인지. */
  kept?: boolean;
  /** 새로 만들지 물은 분류(useCategoryAsk). 칸이 그대로인 동안 물음을 보여 준다. */
  askedCategory?: string | null;
}) {
  const categories = useCategories();
  const [making, setMaking] = useState(false);
  const fieldId = (k: keyof ProductForm) => productFieldId(uid, k);
  const focusField = (k: keyof ProductForm) => document.getElementById(fieldId(k))?.focus();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const latest = useRef(form);
  useEffect(() => {
    latest.current = form;
  });

  // 바코드 리더기는 번호 끝에 Enter를 보낸다. 그때 저장하거나 쌓지 않고 다음 빈 칸으로 간다.
  function onBarcodeEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const empty = firstEmpty(form);
    if (isEan13(tidyBarcode(form.barcode))) onScan?.();
    if (empty) focusField(empty);
  }
  // 판을 열면 커서가 상품 이름 칸에 있다. 거기서 바로 바코드를 찍으면 바코드 칸으로 옮겨 넣는다.
  function onNameEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing || e.altKey || !onScanFirst || form.barcode !== "" || !isEan13(form.name.trim())) return;
    e.preventDefault();
    onScanFirst(form.name.trim());
  }

  async function makeBarcode() {
    if (making || isLocked()) return;
    const before = form.barcode;
    setMaking(true);
    try {
      const code = await makeStoreBarcode();
      // 기다리는 사이 바코드를 찍었거나 저장·다시 받기를 시작했으면 그 값을 덮지 않는다.
      if (!alive.current || isLocked() || latest.current.barcode !== before) return;
      onMade(code);
      set("barcode", code);
      focusField(firstEmpty({ ...latest.current, barcode: code }) ?? "barcode");
    } catch (err) {
      toastError(err, "바코드를 만들지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      if (alive.current) setMaking(false);
    }
  }

  return (
    <>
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
        <Field id={fieldId("category")} label={LABEL.category} hint="비워도 돼요" extra={kept ? <KeptTag id={`${fieldId("category")}-kept`} /> : undefined} error={errors.category}>
          <div className="relative">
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
              aria-describedby={errors.category ? `${fieldId("category")}-error` : kept ? `${fieldId("category")}-kept` : undefined}
              className={inputClass(!!errors.category, comboClass)}
            />
            <ComboArrow />
          </div>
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
      <div role="status" className="empty:hidden">
        {askedCategory !== null && askedCategory === tidyCategory(form.category) && <NewCategoryAsk category={askedCategory} all={categories.data} />}
      </div>
      <div className="flex items-start gap-3.5">
        <div className="min-w-0 flex-1">
          <Field id={fieldId("barcode")} label={LABEL.barcode} error={errors.barcode}>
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
                aria-invalid={!!errors.barcode || undefined}
                aria-describedby={errors.barcode ? `${fieldId("barcode")}-error` : madeCode === form.barcode ? `${fieldId("barcode")}-made` : undefined}
                className={inputClass(!!errors.barcode, "num pr-10")}
              />
              <Icon name="scan" className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-mut" />
            </div>
            {madeCode !== null && madeCode === form.barcode && !errors.barcode && (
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
    </>
  );
}
