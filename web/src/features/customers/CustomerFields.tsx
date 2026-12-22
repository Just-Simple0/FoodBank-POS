import type { ReactNode } from "react";
import { STATUSES } from "../../api/customers";
import { ComboArrow, comboClass, Field, inputClass } from "../../components/Field";
import { Segmented } from "../../components/Segmented";
import { cn } from "../../lib/cn";
import { CATEGORIES, FIELD_LABEL, USER_TYPES, type CustomerForm, type FormErrors } from "./form";

type TextKey = "name" | "birth" | "region1" | "address" | "phonePrimary" | "phoneSecondary" | "userType" | "category";
const PLACEHOLDER: Partial<Record<TextKey, string>> = {
  birth: "예: 1948-03-12",
  region1: "예: 가나동",
  address: "도로명 주소",
  phonePrimary: "010-0000-0000",
  phoneSecondary: "010-0000-0000",
  userType: "고르거나 적어요",
  category: "고르거나 적어요",
};
export const customerFieldId = (uid: string, k: keyof CustomerForm) => `${uid}-${k}`;

/** 그 칸으로 초점을. 고르기 줄(성별·상태)은 고른 라디오에. */
export function focusCustomerField(uid: string, k: keyof CustomerForm) {
  const el = document.getElementById(customerFieldId(uid, k));
  (el?.querySelector<HTMLElement>("input:checked") ?? el)?.focus();
}

/** 고객 칸들. 고객 추가·정보 판과 저장 전 점검의 펼친 줄이 저마다 다르게 늘어놓는다. */
export function customerFields({
  uid,
  form,
  errors,
  set,
  tag,
}: {
  uid: string;
  form: CustomerForm;
  errors: FormErrors;
  set: <K extends keyof CustomerForm>(k: K, v: CustomerForm[K]) => void;
  /** 이름표 옆 꼬리표(id는 `칸 id-chip`). */
  tag?: (k: keyof CustomerForm) => ReactNode;
}) {
  const fieldId = (k: keyof CustomerForm) => customerFieldId(uid, k);
  const describedBy = (k: keyof CustomerForm) => [errors[k] && `${fieldId(k)}-error`, tag?.(k) && `${fieldId(k)}-chip`].filter(Boolean).join(" ") || undefined;
  return {
    text(k: TextKey, tail?: ReactNode) {
      const phone = k === "phonePrimary" || k === "phoneSecondary";
      const options = k === "userType" ? `${uid}-types` : k === "category" ? `${uid}-categories` : undefined;
      return (
        <Field id={fieldId(k)} label={FIELD_LABEL[k]} extra={tag?.(k)} error={errors[k]}>
          <div className="relative">
            <input
              id={fieldId(k)}
              name={k}
              type={phone ? "tel" : "text"}
              inputMode={k === "birth" ? "numeric" : phone ? "tel" : undefined}
              autoComplete="off"
              spellCheck={false}
              placeholder={PLACEHOLDER[k]}
              list={options}
              value={form[k]}
              onChange={(e) => set(k, e.target.value)}
              aria-required={k === "name" || k === "birth" || undefined}
              aria-invalid={!!errors[k]}
              aria-describedby={describedBy(k)}
              className={inputClass(!!errors[k], cn((phone || k === "birth") && "num", options ? comboClass : tail ? "pr-11" : undefined))}
            />
            {options && <ComboArrow />}
            {tail}
          </div>
        </Field>
      );
    },
    gender: (
      <div id={fieldId("gender")} className="contents">
        <Segmented
          full
          label={FIELD_LABEL.gender}
          labelExtra={tag?.("gender")}
          value={form.gender}
          onChange={(v) => set("gender", v)}
          options={[
            { value: "", label: "모름" },
            { value: "남", label: "남" },
            { value: "여", label: "여" },
          ]}
        />
      </div>
    ),
    status: (
      <div id={fieldId("status")} className="contents">
        <Segmented
          full
          label={FIELD_LABEL.status}
          labelExtra={tag?.("status")}
          value={form.status}
          onChange={(v) => set("status", v)}
          options={STATUSES.map((s) => ({ value: s, label: s }))}
        />
      </div>
    ),
    note: (
      <Field id={fieldId("note")} label={FIELD_LABEL.note} extra={tag?.("note")} error={errors.note}>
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
    ),
    /** 고르는 칸의 목록. 칸과 함께 한 번 그려 둔다. */
    options: (
      <>
        <Options id={`${uid}-types`} values={USER_TYPES} />
        <Options id={`${uid}-categories`} values={CATEGORIES} />
      </>
    ),
  };
}

export function Row({ children, className = "grid-cols-2" }: { children: ReactNode; className?: string }) {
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
