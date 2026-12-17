// node --test tools/migration/encode.test.mjs (firebase-admin 없이 돈다: 값은 모양만 흉내 낸 가짜)
import assert from "node:assert/strict";
import { test } from "node:test";
import { COLLECTIONS, encode, NOT_EXPORTED, unknownCollections } from "./encode.mjs";

const ts = (iso) => {
  const d = new Date(iso);
  return { seconds: Math.floor(d.getTime() / 1000), nanoseconds: (d.getTime() % 1000) * 1e6, toDate: () => d };
};

test("Firestore 값을 pos import-legacy가 읽는 JSON으로 바꾼다", () => {
  const geo = { latitude: 37.5, longitude: 127, isEqual: () => false };
  const ref = { path: "customers/테스트1_19900101", id: "테스트1_19900101", collection: () => null };
  const out = encode({
    at: ts("2025-06-02T00:30:00.250Z"),
    when: new Date("2025-06-01T00:00:00Z"),
    bad: new Date("아님"),
    nan: Number.NaN,
    geo,
    ref,
    bytes: new Uint8Array([1, 2, 3]),
    items: [{ id: "p1", price: 5.5, quantity: 2, at: ts("2025-06-01T00:00:00Z") }, null],
    nested: { visits: { "25-26": ["2025-06-02"] } },
    nothing: undefined,
    s: "가짜",
    n: 3,
    b: false,
  });
  assert.deepEqual(out, {
    at: { __ts: "2025-06-02T00:30:00.250Z" },
    when: { __ts: "2025-06-01T00:00:00.000Z" },
    bad: null,
    nan: null,
    geo: { __geo: [37.5, 127] },
    ref: { __ref: "customers/테스트1_19900101" },
    bytes: { __bytes: "AQID" },
    items: [{ id: "p1", price: 5.5, quantity: 2, at: { __ts: "2025-06-01T00:00:00.000Z" } }, null],
    nested: { visits: { "25-26": ["2025-06-02"] } },
    nothing: null,
    s: "가짜",
    n: 3,
    b: false,
  });
  // JSON으로 그대로 쓸 수 있다.
  assert.deepEqual(JSON.parse(JSON.stringify(out)), out);
});

test("모르는 컬렉션만 알린다", () => {
  assert.deepEqual(unknownCollections([...COLLECTIONS, ...NOT_EXPORTED, "zNew", "aNew"]), ["aNew", "zNew"]);
  assert.deepEqual(unknownCollections(COLLECTIONS), []);
});
