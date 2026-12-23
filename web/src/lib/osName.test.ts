import { expect, it } from "vitest";
import { osName } from "./osName";

it("운영체제 이름을 읽기 좋게 적고, 모르는 것은 그대로 둔다", () => {
  expect(["windows", "macOS", "iOS", "android", "linux"].map(osName)).toEqual(["Windows", "macOS", "iOS", "Android", "Linux"]);
  expect(osName("illumos")).toBe("illumos");
  expect(osName("constructor")).toBe("constructor");
  expect([osName(""), osName(null)]).toEqual(["-", "-"]);
});
