// Firestore 값 → JSON. 시각은 {__ts: ISO}로 남겨 pos import-legacy가 읽는다.
// firebase-admin 없이 시험할 수 있게 모양으로 알아본다(Timestamp는 toDate와 seconds·nanoseconds가 있다).

const isTimestamp = (v) => typeof v.toDate === "function" && typeof v.seconds === "number" && typeof v.nanoseconds === "number";
const isGeoPoint = (v) => typeof v.latitude === "number" && typeof v.longitude === "number" && typeof v.isEqual === "function";
const isDocRef = (v) => typeof v.path === "string" && typeof v.id === "string" && typeof v.collection === "function";

export function encode(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : { __ts: v.toISOString() };
  if (typeof v === "number" && !Number.isFinite(v)) return null;
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(encode);
  if (v instanceof Uint8Array) return { __bytes: Buffer.from(v).toString("base64") };
  if (isTimestamp(v)) return { __ts: v.toDate().toISOString() };
  if (isGeoPoint(v)) return { __geo: [v.latitude, v.longitude] };
  if (isDocRef(v)) return { __ref: v.path };
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = encode(x);
  return o;
}

/** 내보내는 컬렉션. auth_links(소셜 로그인 연결)는 새 앱에서 쓰지 않아 내보내지 않는다. */
export const COLLECTIONS = [
  "customers",
  "provisions",
  "products",
  "visits",
  "stats_daily",
  "stats",
  "meta",
  "approvals",
  "customerLogs",
  "adminActions",
  "adminCounters",
  "users",
  "deletionRequests",
  "sales",
];
/** 알지만 내보내지 않는 컬렉션. */
export const NOT_EXPORTED = ["auth_links"];
/** 하위 컬렉션: users/{uid}/logins → users__logins.jsonl */
export const SUBCOLLECTIONS = [{ parent: "users", name: "logins" }];

/** Firestore에 있는 최상위 컬렉션 중 이 도구가 모르는 이름(새로 생긴 것일 수 있다). */
export function unknownCollections(names) {
  const known = new Set([...COLLECTIONS, ...NOT_EXPORTED]);
  return names.filter((n) => !known.has(n)).sort();
}
