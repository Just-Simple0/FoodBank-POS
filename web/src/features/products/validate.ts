import type { ProductInput } from "../../api/products";
import { isEan13 } from "../../lib/points";

/** 상품 입력 칸(글자 그대로). 상품 추가·고치기 창과 물품 제공의 새 상품 등록 창이 같이 쓴다. */
export interface ProductForm {
  name: string;
  category: string;
  price: string;
  barcode: string;
}
export type ProductErrors = Partial<Record<keyof ProductForm, string>>;

export const PRICE_HINT = "점수는 0부터 999.5까지 0.5점 단위로 적으세요(예: 1, 1.5).";

/**
 * 입력을 확인한다. 서버도 같은 규칙으로 다시 본다.
 * 고치기에서 이름·분류를 불러온 그대로 두면 정리하지 않고 원래 글자를 보낸다. 옛 데이터의 분류(겹친 띄어쓰기 등)에
 * 분류 정책이 걸려 있을 수 있어서, 점수만 고쳐도 분류가 바뀌면 정책이 끊긴다.
 */
export function validateProduct(f: ProductForm, base?: ProductForm): { input?: ProductInput; errors: ProductErrors } {
  const errors: ProductErrors = {};
  const keepName = base !== undefined && f.name === base.name;
  const keepCategory = base !== undefined && f.category === base.category;
  const name = keepName ? f.name : f.name.trim().replace(/\s+/g, " ");
  const category = keepCategory ? f.category : f.category.trim().replace(/\s+/g, " ");
  const price = Number(f.price.trim());
  const barcode = f.barcode.replace(/[\s-]/g, "");
  if (!name.trim()) errors.name = "상품 이름을 적으세요.";
  else if (!keepName && name.length > 60) errors.name = "상품 이름은 60자까지예요.";
  if (!keepCategory && category.length > 30) errors.category = "분류는 30자까지예요.";
  if (f.price.trim() === "" || !Number.isFinite(price) || price < 0 || price > 999.5 || !Number.isInteger(price * 2)) errors.price = PRICE_HINT;
  if (barcode && !isEan13(barcode)) errors.barcode = "바코드는 13자리 숫자(EAN-13)예요. 비워 둘 수도 있어요.";
  if (Object.keys(errors).length > 0) return { errors };
  return { errors, input: { name, category, price, barcode: barcode || null } };
}
