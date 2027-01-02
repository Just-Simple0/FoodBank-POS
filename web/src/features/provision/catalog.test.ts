import { expect, it } from "vitest";
import { makeCatalog, searchCatalog } from "./catalog";

// 지어낸 가짜 상품.
const catalog = makeCatalog(
  "t",
  ["소고기 라면", "라면", "신 라면", "쌀라면", "면 라이스"].map((name, i) => ({ id: i + 1, name, category: "", price: 1, barcode: `880${i}` })),
);
const names = (q: string) => searchCatalog(catalog, q).map((p) => p.name);

it("창구의 상품 찾기는 초성도 되고, 그 초성으로 시작하는 것을 먼저 보인다(#104)", () => {
  expect(names("ㄹㅁ")).toEqual(["라면", "소고기 라면", "신 라면", "쌀라면"]);
  expect(names("ㄻ")).toEqual(names("ㄹㅁ"));
  expect(names("ㅅㄹㅁ")).toEqual(["신 라면"]);
  expect(names("ㅆㄹ")).toEqual(["쌀라면"]);
  expect(names("신ㄹㅁ")).toEqual(["신 라면"]);
  // 한 글자 자음, 이름, 바코드는 전과 같다.
  expect(names("ㄹ")).toEqual([]);
  expect(names("라")).toEqual(["라면", "면 라이스", "소고기 라면", "신 라면", "쌀라면"]);
  expect(names("8802")).toEqual(["신 라면"]);
});
