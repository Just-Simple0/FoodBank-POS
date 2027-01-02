import assert from "node:assert/strict";
import { it } from "node:test";
import { categorySlots } from "../src/category-slots.js";

// 화면은 서버의 답을 기다리지 않고 같은 셈을 한다. 둘이 다르면 담은 물품의 색이 답이 올 때 바뀐다.
it("분류 색의 자리를 서버와 화면이 똑같이 셈한다", async () => {
  const web = ((await import(new URL("../../web/src/lib/category.ts", import.meta.url).href)) as { categorySlots: typeof categorySlots }).categorySlots;
  let seed = 11;
  const rnd = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
  const names = ["곡류", "라면", " 음료", "간식 ", "", "세제", "통조림", "과일", "반찬", "채소", "휴지", "김"];
  let slots: readonly string[] = [];
  for (let i = 0; i < 500; i++) {
    const held = names.filter(() => rnd(2) === 0);
    const next = categorySlots(slots, held);
    assert.deepEqual(web(slots, held), next);
    assert.deepEqual(next.filter(Boolean).sort(), held.map((n) => n.trim()).filter(Boolean).sort());
    // 남은 분류는 자리를 옮기지 않는다.
    for (const [at, c] of slots.entries()) if (c && next.includes(c)) assert.equal(next[at], c);
    // 이미 겹친 것이 없으면, 아홉까지는 새로 온 것도 겹치지 않는다.
    const colors = (s: readonly string[]) => s.flatMap((c, at) => (c ? [at % 9] : []));
    const kept = colors(slots.map((c) => (next.includes(c) ? c : "")));
    if (new Set(kept).size === kept.length && colors(next).length <= 9) assert.equal(new Set(colors(next)).size, colors(next).length);
    slots = next;
  }
});
