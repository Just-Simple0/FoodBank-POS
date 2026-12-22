import type { ProductCheck } from "../../api/products";
import { twinOf, type CheckResult } from "../../lib/addMany";
import { josa } from "../../lib/josa";
import { tidyBarcode, validateProduct, type ProductForm } from "./validate";

/** 서버에 견줘 달라고 보내는 값. 같은 값이면 같은 답이다. */
export const askOf = (f: ProductForm) => ({ name: f.name.trim().slice(0, 200), barcode: tidyBarcode(f.barcode) });
export const askKey = (a: { name: string; barcode: string }) => JSON.stringify([a.name, a.barcode]);

export const ownedBy = (name: string) => `${josa(`‘${name}’`, "이/가")} 쓰는 바코드예요. 다시 찍거나 바코드 만들기를 눌러 주세요.`;

/**
 * 저장 전 점검(PRD-13): 오류(막음)는 빈 칸·형식, 등록된 바코드, 적어 둔 것끼리 같은 바코드. 살펴볼 것(막지 않음)은 이름이 같은 상품.
 * found는 서버가 견준 결과(askKey로 찾는다), blocked는 저장하려다 서버가 막은 까닭.
 */
export function checkProducts(forms: readonly ProductForm[], found: ReadonlyMap<string, ProductCheck>, blocked: ReadonlyMap<ProductForm, string>): CheckResult[] {
  const results = forms.map((f) => validateProduct(f).errors);
  const codes = forms.map((f, i) => (results[i]!.barcode ? null : tidyBarcode(f.barcode)));
  return forms.map((f, i) => {
    const errors = Object.values(results[i]!);
    const known = found.get(askKey(askOf(f)));
    const twin = twinOf(codes, i);
    if (known?.barcodeOwner && !results[i]!.barcode) errors.push(ownedBy(known.barcodeOwner.name));
    if (twin >= 0) errors.push(`적어 둔 ${twin + 1}번째 상품과 바코드가 같아요. 하나를 빼거나 바코드를 다시 찍어 주세요.`);
    const why = blocked.get(f);
    if (errors.length === 0 && why) errors.push(why);
    if (errors.length) return { state: "error", messages: errors };
    if (!known) return { state: "wait", messages: [] };
    if (known.sameName) {
      const code = known.sameName.barcode;
      return { state: "warn", messages: [`이름이 같은 상품이 이미 있어요(${code ? `바코드 끝 ${code.slice(-4)}` : "바코드 없음"}). \n다른 상품이면 그대로 둬요.`] };
    }
    return { state: "ok", messages: [] };
  });
}
