import type { ProductInput } from "../../api/products";
import { isEan13 } from "../../lib/points";

/** 상품 입력 칸(글자 그대로). 상품 추가·정보 판과 물품 제공의 새 상품 등록 창이 같이 쓴다. */
export interface ProductForm {
  name: string;
  category: string;
  price: string;
  barcode: string;
}
export type ProductErrors = Partial<Record<keyof ProductForm, string>>;

export const BARCODE_REQUIRED = "바코드를 찍거나 바코드 만들기를 눌러 주세요.";

/** 바코드 칸에서 띄어쓰기·하이픈을 뗀 숫자. */
export const tidyBarcode = (s: string) => s.replace(/[\s-]/g, "");

/** 사람이 적는 소수만. Number()는 1e2나 0x10도 수로 읽는다(서버의 엑셀 올리기도 같은 규칙). */
const DECIMAL_RE = /^-?(\d+\.?\d*|\.\d+)$/;

/** 바코드가 틀렸으면 까닭을, 맞으면 null. */
export function barcodeError(raw: string): string | null {
  const code = tidyBarcode(raw);
  if (code === "") return BARCODE_REQUIRED;
  if (!/^\d{13}$/.test(code)) return "바코드는 13자리 숫자예요.";
  if (!isEan13(code)) return "바코드 끝 숫자(검사 숫자)가 맞지 않아요. 다시 찍어 주세요.";
  return null;
}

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
  const priceText = f.price.trim();
  const price = Number(priceText);
  const barcode = tidyBarcode(f.barcode);
  if (!name.trim()) errors.name = "상품 이름을 적어 주세요.";
  else if (!keepName && name.length > 60) errors.name = "상품 이름은 60자까지예요.";
  if (!keepCategory && category.length > 30) errors.category = "분류는 30자까지예요.";
  if (priceText === "") errors.price = "점수를 적어 주세요.";
  else if (!DECIMAL_RE.test(priceText)) errors.price = "점수는 숫자로 적어 주세요(예: 1.5).";
  else if (price < 0 || price > 999.5) errors.price = "점수는 0부터 999.5까지예요.";
  else if (!Number.isInteger(price * 2)) errors.price = "0.5점 단위로 적어 주세요.";
  const badCode = barcodeError(barcode);
  if (badCode) errors.barcode = badCode;
  if (Object.keys(errors).length > 0) return { errors };
  return { errors, input: { name, category, price, barcode } };
}
