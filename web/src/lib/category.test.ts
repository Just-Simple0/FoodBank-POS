import { describe, expect, it } from "vitest";
import { alikeCategories, alikeGroups } from "./category";

describe("비슷한 분류", () => {
  it("한쪽 이름이 다른 쪽에 들어 있으면 비슷하다. 띄어쓰기와 대소문자는 보지 않는다", () => {
    const all = ["ABC", "라 면", "라면", "라면류", "음료"];
    expect(alikeCategories("라면", all)).toEqual(["라 면", "라면류"]);
    expect(alikeCategories("컵 라면", all)).toEqual(["라 면", "라면"]);
    expect(alikeCategories("abc", all)).toEqual(["ABC"]);
    expect(alikeCategories("라", all)).toEqual(["라 면", "라면", "라면류"]);
    expect(alikeCategories(" ", all)).toEqual([]);
    expect(alikeCategories("과자", [" ", ""])).toEqual([]);
  });

  it("가장 짧은 이름에 모으고, 다른 분류를 이어 붙이지 않는다. 한 글자는 띄어쓰기·대소문자만 다를 때만", () => {
    expect(alikeGroups(["라면류", "음료", "라 면", "과자", "라면", "이온음료"])).toEqual([
      ["음료", "이온음료"],
      ["라면", "라 면", "라면류"],
    ]);
    expect(alikeGroups(["과일", "과일통조림", "통조림"])).toEqual([["과일", "과일통조림"]]);
    expect(alikeGroups(["면", "라면", "냉면", "면 ", "쌀", "찹쌀"])).toEqual([["면", "면 "]]);
    expect(alikeGroups(["통조림", "조미료"])).toEqual([]);
    // 상품이 없는 것끼리 먼저 묶여, 상품이 있는 묶음을 놓치지 않는다.
    expect(alikeGroups(["과일", "과일통조림", "통조림"], (n) => n === "통조림")).toEqual([["통조림", "과일통조림"]]);
    expect(alikeGroups(["과일", "과일통조림"], () => false)).toEqual([]);
  });
});
