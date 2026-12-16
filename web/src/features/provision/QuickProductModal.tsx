import { useEffect, useId, useState, type FormEvent } from "react";
import { ApiError } from "../../api/client";
import { useCategories, useCreateProduct, type Product } from "../../api/provision";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { isEan13 } from "../../lib/points";
import { Field, inputClass } from "./Field";

/**
 * 처음 보는 바코드나 없는 이름을 제공 화면에서 바로 등록한다(사무직도 됨, 예전 앱과 같음).
 * 단가는 0.5점 단위.
 */
export function QuickProductModal({
  open,
  onOpenChange,
  initial,
  onCreated,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initial: { name?: string; barcode?: string };
  onCreated: (p: Product) => void;
  restoreFocus?: () => void;
}) {
  const create = useCreateProduct();
  const categories = useCategories();
  const listId = useId();
  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [price, setPrice] = useState("");
  const [barcode, setBarcode] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initial.name ?? "");
    setBarcode(initial.barcode ?? "");
    setCategory("");
    setPrice("");
    setErrors({});
    setFormError(null);
  }, [open, initial.name, initial.barcode]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const errs: Record<string, string> = {};
    const p = Number(price);
    if (!name.trim()) errs.name = "상품 이름을 적으세요.";
    if (price.trim() === "" || !Number.isFinite(p) || p < 0 || !Number.isInteger(p * 2) || p > 999.5) {
      errs.price = "점수는 0부터 999.5까지 0.5점 단위로 적으세요(예: 1, 1.5).";
    }
    const code = barcode.trim();
    if (code && !isEan13(code)) errs.barcode = "바코드는 13자리 숫자예요. 비워 둘 수도 있어요.";
    setErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length) {
      const first = Object.keys(errs)[0];
      document.getElementById(`qp-${first}`)?.focus();
      return;
    }
    try {
      const product = await create.mutateAsync({ name: name.trim(), category: category.trim(), price: p, barcode: code || null });
      onCreated(product);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === "BARCODE_EXISTS" && err.details?.product) {
        // 그사이 다른 자리에서 같은 바코드를 등록했으면 그 상품을 쓴다.
        onCreated(err.details.product as Product);
        onOpenChange(false);
        return;
      }
      setFormError(err instanceof ApiError ? err.message : "등록하지 못했어요. 잠시 뒤 다시 시도하세요.");
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(o) => !create.isPending && onOpenChange(o)}
      title="새 상품 등록"
      description="등록하면 바로 장바구니에 담겨요."
      restoreFocus={restoreFocus}
      // 이름을 이미 적어 왔으면 비어 있는 점수 칸부터.
      initialFocus={() => document.getElementById(initial.name ? "qp-price" : "qp-name")}
    >
      <form onSubmit={submit} noValidate className="grid gap-4">
        <Field id="qp-name" label="상품 이름" error={errors.name}>
          <input
            id="qp-name"
            aria-invalid={!!errors.name || undefined}
            aria-describedby={errors.name ? "qp-name-error" : undefined}
            name="product-name"
            autoComplete="off"
            className={inputClass(!!errors.name)}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field id="qp-category" label="분류" hint="비워 둘 수 있어요">
            <input
              id="qp-category"
              name="product-category"
              autoComplete="off"
              list={listId}
              className={inputClass(false)}
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              maxLength={30}
            />
            <datalist id={listId}>
              {categories.data?.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </Field>
          <Field id="qp-price" label="점수" error={errors.price}>
            <input
              id="qp-price"
              aria-invalid={!!errors.price || undefined}
              aria-describedby={errors.price ? "qp-price-error" : undefined}
              name="product-price"
              inputMode="decimal"
              autoComplete="off"
              className={inputClass(!!errors.price, "num")}
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          </Field>
        </div>
        <Field id="qp-barcode" label="바코드" error={errors.barcode} hint="13자리, 비워 둘 수 있어요">
          <input
            id="qp-barcode"
            aria-invalid={!!errors.barcode || undefined}
            aria-describedby={errors.barcode ? "qp-barcode-error" : undefined}
            name="product-barcode"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            className={inputClass(!!errors.barcode, "num")}
            value={barcode}
            onChange={(e) => setBarcode(e.target.value.replace(/\D/g, "").slice(0, 13))}
          />
        </Field>
        <p role="alert" className="empty:hidden rounded-ctl bg-danger-soft px-3 py-2 text-[15px] font-medium text-danger-strong">
          {formError}
        </p>
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)} disabled={create.isPending}>
            취소
          </Button>
          <Button type="submit" variant="primary" pending={create.isPending}>
            등록하고 담기
          </Button>
        </div>
      </form>
    </Modal>
  );
}
