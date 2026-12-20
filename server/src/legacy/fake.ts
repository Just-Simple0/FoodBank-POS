import fs from "node:fs";
import path from "node:path";
import { dayKey, kstDate, periodKey, quarterKey } from "../kst.js";
import { LegacyImportError } from "./data.js";

/**
 * 연습·시험용 가짜 내보내기 폴더(예전 앱 내보내기 모양)를 만든다. 실제 데이터와 아무 관계 없다.
 * 두 벌이 있고, 둘 다 manifest.json에 가짜 표시(fake)가 붙어 실제 설치 DB에는 그냥 넣을 수 없다.
 *
 * - fakeExport(pos legacy-fake): 옮기기 연습과 테스트용. 이름은 '테스트N', 주소는 '가짜주소',
 *   전화는 010-0000-xxxx, 메일은 example.com, IP는 문서용 대역. 예전 앱 데이터에 실제로 있는 여러 모양
 *   (엑셀로 올린 성별·생년월일, UTC로 적힌 방문 날짜, 지워진 고객의 제공 기록, 처리 안 된 승인 요청,
 *   예전 도구가 만들던 로그인 기록 파일 등)을 일부러 넣어 가져오기가 어떻게 다루는지 볼 수 있게 한다.
 * - demoExport(pos legacy-fake --demo): 화면을 두루 시험해 볼 합성 데이터. manifest에 demo 표시가 더 붙어
 *   시험 설치에만 넣을 수 있다. 이름은 정해 둔 글자로 지어내고, 전화는 쓰이지 않는 010-0000-xxxx,
 *   주소는 '가상로', 메일은 example.com, 바코드는 매장 내부용 200 대역이다. 이상한 모양은 넣지 않는다
 *   (옮기기의 '확인할 것'이 나오지 않게). 같은 seed와 now면 늘 같은 데이터가 나오고, 날짜는 now 기준
 *   지난 다섯 달과 이번 달(now까지)이다.
 */

const T = (iso: string) => ({ __ts: iso });
type Doc = Record<string, unknown> & { _id: string };

/**
 * 내보내기 모양의 파일들과 manifest.json(가짜 표시 포함)을 쓴다. 폴더가 있고 비어 있지 않으면 쓰지 않는다.
 * extra는 manifest에 더할 표시(예: 시험용 합성 데이터의 demo: true).
 */
function writeExportFiles(dir: string, files: Record<string, Doc[]>, extra: Record<string, unknown>): void {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new LegacyImportError(`비어 있지 않은 폴더라 쓰지 않아요: ${dir}`);
  fs.mkdirSync(dir, { recursive: true });
  const counts: Record<string, number> = {};
  for (const [name, docs] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, `${name}.jsonl`), docs.map((d) => JSON.stringify(d)).join("\n") + (docs.length ? "\n" : ""));
    counts[name] = docs.length;
  }
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ exportedAt: new Date().toISOString(), ...extra, fake: true, counts }, null, 2));
}

function manifestFlag(dir: string, key: "fake" | "demo"): boolean {
  try {
    return (JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Record<string, unknown>)[key] === true;
  } catch {
    return false;
  }
}

/** manifest.json에 가짜 표시가 있는지. */
export function isFakeExport(dir: string): boolean {
  return manifestFlag(dir, "fake");
}

/** pos legacy-fake --demo로 만든 시험용 합성 데이터인지(가짜 표시와 함께 있을 때만). */
export function isDemoExport(dir: string): boolean {
  return manifestFlag(dir, "fake") && manifestFlag(dir, "demo");
}

// ---------- 연습·테스트용 가짜 내보내기(pos legacy-fake) ----------

interface FakeExport {
  /** 파일 이름(확장자 없음) → 문서들. */
  files: Record<string, Doc[]>;
}

function fakeExport(): FakeExport {
  const users: Doc[] = [
    { _id: "uidStaff", uid: "uidStaff", email: "Staff@example.com", name: "직원 가", role: "user", createdAt: T("2024-03-01T00:00:00Z"), lastLoginAt: T("2025-06-02T00:00:00Z") },
    { _id: "uidBoss", uid: "uidBoss", email: "boss@example.com", name: "관리 나", role: "admin", createdAt: T("2024-03-01T00:00:00Z") },
    { _id: "uidNew", email: "new@example.com", name: "신규 다", role: "pending" },
    // 문서 이름과 uid가 다른 계정, 이름이 빈 칸이라 displayName을 쓰는 계정
    { _id: "docMgr", uid: "uidMgr", email: "mgr@example.com", name: "", displayName: "관리 라", role: "manager" },
    // 같은 uid의 문서가 또 있음(처음 것만 넣는다)
    { _id: "dupBoss", uid: "uidBoss", email: "boss@example.com", name: "관리 나", role: "admin" },
  ];
  // 예전 내보내기 도구가 만들던 로그인 기록 파일. 옮기지 않고 개수만 보고서에 남는다.
  const logins: Doc[] = [
    { _id: "l1", _parentId: "uidStaff", at: T("2025-06-02T00:00:00Z"), ip: "192.0.2.5", provider: ["password"] },
    { _id: "l2", _parentId: "uidBoss", at: T("2025-06-01T00:00:00Z"), ip: "192.0.2.6", provider: "google.com" },
    { _id: "l3", _parentId: "uidBoss" },
    { _id: "l4", _parentId: "docMgr", at: T("2025-06-03T00:00:00Z"), ip: "192.0.2.7" },
    { _id: "l5", _parentId: "없는계정", at: T("2025-06-03T00:00:00Z") },
  ];
  const products: Doc[] = [
    { _id: "p1", name: "라면", category: "면", price: 2, barcode: "8801234567890", createdAt: T("2024-03-01T00:00:00Z") },
    { _id: "p2", name: "쌀", category: "곡류", price: 5.5, barcode: "880-1234-567890", createdAt: T("2024-03-01T00:00:00Z") },
    { _id: "p3", name: " 휴지 ", category: "생활  용품", price: "3", lastestAt: T("2024-03-02T00:00:00Z") },
    { _id: "p4", name: "이상한 값", category: "기타", price: "abc" },
    { _id: "p5", name: "사탕", category: "과자", price: 0.25 },
    { _id: "p6", name: "", category: "기타", price: -1 },
    { _id: "p7", name: "이름 없는 상품", category: "기타", price: 1, updatedAt: T("2025-01-01T00:00:00Z") },
    // 가격 칸에 바코드가 잘못 들어감(DB 칸을 넘는 값)
    { _id: "p8", name: "잘못 적은 가격", category: "기타", price: 8801234567890 },
  ];
  const stats: Doc[] = [
    {
      _id: "categoryPolicies",
      policies: {
        면: { mode: "category", limit: 2, active: true },
        곡류: { mode: "one_per_price" },
        "생활  용품": { mode: "one_per_category", active: false },
        과자: { mode: "price", limit: "3" },
        기타: { mode: "이상한 모드", limit: 0 },
      },
      updatedAt: T("2025-01-01T00:00:00Z"),
    },
    { _id: "lastUpdate", at: T("2025-01-01T00:00:00Z") },
  ];

  // 고객 30명. i번째 고객 문서 이름은 예전 앱처럼 이름_생년월일.
  const customers: Doc[] = [];
  const genders = ["남", "여", "남자", "여성", "M", "f", "기타", ""];
  for (let i = 1; i <= 30; i++) {
    const birth =
      i === 5 ? "1990.13.40" : i === 6 ? "900101" : i === 7 ? 32874 : i === 8 ? "" : i === 9 ? "19900109" : `1990.01.${String((i % 9) + 1).padStart(2, "0")}`;
    customers.push({
      _id: `테스트${i}_${typeof birth === "string" ? birth.replace(/\D/g, "") : birth}`,
      name: i === 12 ? "  테스트12 " : `테스트${i}`,
      birth,
      gender: genders[i % genders.length],
      status: i === 10 ? "보류" : i === 11 ? "" : i % 4 === 0 ? "중단" : i === 13 ? "사망" : "지원",
      region1: "가동",
      address: `가짜주소 ${i}`,
      ...(i === 3
        ? { phone: "010-0000-1003, 010-0000-2003" }
        : i === 4
          ? { phonePrimary: "010-0000-1004", phoneSecondary: "02-000-0004", phone: "010-0000-3004" }
          : { phonePrimary: `0100000${1000 + i}` }),
      type: "기초생활보장수급자",
      category: i === 25 ? "독거어르신 9001011000000" : "독거어르신",
      note: i === 14 ? "확인 필요 900101-1000000" : "",
      ...(i === 15 ? {} : { updatedAt: T("2025-05-01T01:00:00Z"), updatedBy: "boss@example.com" }),
      visits: {
        ...(i <= 10 ? { "25-26": ["2025-06-02"] } : {}),
        // UTC로 적힌 날짜: 6월 3일 KST 오전 8:30 제공이 6월 2일로 적힘
        ...(i === 16 ? { "25-26": ["2025-06-02"] } : {}),
        ...(i === 17 ? { "25-26": ["2025-05-20", "날짜아님"] } : {}),
        ...(i === 18 ? { "24-25": ["2025-06-09"] } : {}),
      },
      lifelove: i === 1 || i === 2 ? { "2025-Q2": true } : {},
    });
  }
  // 이름·생년월일이 같은 고객(예전 앱의 자동 번호 문서)
  customers.push({ ...customers[19]!, _id: "autoGeneratedId0001", visits: {}, lifelove: {} });

  const cid = (i: number) => customers[i - 1]!._id;
  const items2 = [
    { id: "p1", name: "라면", category: "면", price: 2, quantity: 2 },
    { id: "p2", name: "쌀", category: "곡류", price: 5.5, quantity: 1 },
  ];
  const provisions: Doc[] = [];
  const visits: Doc[] = [];
  for (let i = 1; i <= 10; i++) {
    provisions.push({
      _id: `pv${i}`,
      customerId: cid(i),
      customerName: `테스트${i}`,
      customerBirth: customers[i - 1]!.birth,
      items: items2,
      total: 9.5,
      timestamp: T("2025-06-02T00:30:00Z"),
      handledBy: i === 3 ? "someone@example.com" : "staff@example.com",
      lifelove: i === 1 || i === 3,
      quarterKey: "2025-Q2",
    });
    // 4번 고객의 방문은 예전 지우기 오류로 빠졌다(제공 기록에서 되살아나야 함).
    if (i !== 4) {
      visits.push({
        _id: `2025-06-02_${cid(i)}`,
        day: 20250602,
        dateKey: "2025-06-02",
        customerId: cid(i),
        customerName: `테스트${i}`,
        periodKey: "25-26",
        createdAt: T("2025-06-02T00:30:01Z"),
        createdBy: i === 5 ? "unknown" : "uidStaff",
      });
    }
  }
  // 3월 31일 15:30 UTC = KST 4월 1일. 분기 키가 Q1로 잘못 적힘. 지워진 상품, qty 칸, 교환 기록.
  provisions.push({
    _id: "pvQuarter",
    customerId: cid(11),
    customerName: "테스트11",
    customerBirth: "1990.01.03",
    items: [{ id: "gone", name: "지워진 상품", category: "기타", price: 1, qty: 3 }],
    total: 3,
    timestamp: T("2025-03-31T15:30:00Z"),
    handledBy: "staff@example.com",
    lifelove: false,
    quarterKey: "2025-Q1",
    exchangeLog: [{ at: T("2025-04-02T01:00:00Z"), by: "Staff@example.com", from: [{ id: "p1", name: "라면", category: "면", price: 2, quantity: 1 }], to: [{ id: "gone", name: "지워진 상품", category: "기타", price: 1, qty: 3 }] }],
    updatedAt: T("2025-04-02T01:00:00Z"),
  });
  visits.push({ _id: `2025-04-01_${cid(11)}`, dateKey: "2025-04-01", customerId: cid(11), periodKey: "24-25", createdAt: T("2025-03-31T15:30:01Z") });
  // 지워진 고객의 제공과 방문
  provisions.push({ _id: "pvGone", customerId: "지워진고객_19500101", customerName: "지움", customerBirth: "1950.01.01", items: [], total: 0, timestamp: T("2025-05-01T01:00:00Z"), handledBy: "x", lifelove: false });
  visits.push({ _id: "2025-05-01_지워진고객_19500101", day: 20250501, customerId: "지워진고객_19500101" });
  // KST 6월 3일 오전 8:30 제공(UTC로는 6월 2일). 16번 고객 문서에는 6월 2일로 적혀 있다.
  provisions.push({ _id: "pvUtc", customerId: cid(16), customerName: "테스트16", items: [items2[0]!], total: 4, timestamp: T("2025-06-02T23:30:00Z"), handledBy: "boss@example.com", lifelove: false, quarterKey: "2025-Q2" });
  visits.push({ _id: `2025-06-03_${cid(16)}`, day: 20250603, dateKey: "2025-06-03", customerId: cid(16), periodKey: "25-26", createdBy: "uidBoss" });
  // 시각이 timestamp가 아니라 createdAt에만 있음, total 없음, 수량 0, 가격 없음
  provisions.push({ _id: "pvCreatedAt", customerId: cid(19), customerName: "테스트19", items: [{ id: "p3", name: "휴지", category: "생활", quantity: 0 }, { id: "p5", name: "사탕", price: 0.25, quantity: 2 }], createdAt: T("2025-06-05T02:00:00Z"), handledBy: "staff@example.com" });
  // 합계 0인데 품목 있음, 30점 넘음, 합계와 품목이 다름
  provisions.push({ _id: "pvZero", customerId: cid(21), customerName: "테스트21", items: items2, total: 0, timestamp: T("2025-06-06T02:00:00Z"), handledBy: "staff@example.com" });
  provisions.push({ _id: "pvOver", customerId: cid(22), customerName: "테스트22", items: [{ id: "p2", name: "쌀", category: "곡류", price: 5.5, quantity: 6 }], total: 33, timestamp: T("2025-06-07T02:00:00Z"), handledBy: "staff@example.com" });
  provisions.push({ _id: "pvDiff", customerId: cid(23), customerName: "테스트23", items: [...items2, { id: "p1", name: "라면", category: "면", price: 2, quantity: 5000 }, { id: "p3", name: "휴지", category: "생활", price: 1000000, quantity: 1 }], total: "10", timestamp: T("2025-06-08T02:00:00Z"), handledBy: "staff@example.com" });
  // 품목 합이 DB 합계 칸을 넘음 → 들어가지 않고 보고됨. 상품 이름이 바코드인 품목은 그대로.
  provisions.push({ _id: "pvHuge", customerId: cid(25), customerName: "테스트25", items: [{ id: "p1", name: "8801234567890", price: 999.5, quantity: 999 }, { id: "p1", name: "라면", price: 999.5, quantity: 999 }], total: 30, timestamp: T("2025-06-09T02:00:00Z"), handledBy: "staff@example.com" });
  provisions.push({ _id: "pvBarcodeName", customerId: cid(26), customerName: "테스트26", items: [{ id: "p1", name: "8801234567890", category: "면", price: 2, quantity: 1 }], total: 2, timestamp: T("2025-06-09T02:00:00Z"), handledBy: "staff@example.com" });
  // 시각이 아예 없음 → 들어가지 않고 보고됨
  provisions.push({ _id: "pvNoTime", customerId: cid(24), customerName: "테스트24", items: [], total: 0 });
  // 같은 날 같은 고객 방문이 두 번(ID만 다름), 날짜를 못 읽는 방문
  visits.push({ _id: `x_${cid(20)}_a`, dateKey: "2025-06-10", customerId: cid(20) });
  visits.push({ _id: `x_${cid(20)}_b`, day: 20250610, customerId: cid(20) });
  visits.push({ _id: "broken", customerId: cid(20) });

  const approvals: Doc[] = [
    { _id: "a1", type: "customer_update", targetId: cid(1), changes: { note: { from: "", to: "확인 900101-1000000 필요" } }, payload: {}, requestedBy: "staff@example.com", requestedAt: T("2025-06-03T00:00:00Z"), approved: false },
    { _id: "a2", type: "customer_add", payload: { name: "테스트99", birth: "1999.09.09" }, requestedBy: "staff@example.com", requestedAt: T("2025-06-04T00:00:00Z"), approved: true },
  ];
  const customerLogs: Doc[] = [
    { _id: "c1", type: "customer_add", actor: "boss@example.com", createdAt: T("2025-06-01T00:00:00Z"), targetId: cid(1) },
    { _id: "c2", type: "customer_update", actor: "unknown", changes: { note: { from: "900101 - 1000000", to: "" }, barcode: { from: "8801234567890", to: "8801234567891" } } },
  ];
  const adminActions: Doc[] = [
    { _id: "aa1", action: "setRole", actorEmail: "boss@example.com", actorUid: "uidBoss", createdAt: "2025-06-01T00:00:00.000Z", targetUid: "uidStaff" },
    { _id: "aa2", action: "approveUser", actorUid: "uidBoss", createdAt: 1748736000000, targetUid: "uidNew" },
    { _id: "aa3", action: "deleteUser", actorUid: "uidGone", createdAt: { _seconds: 1748736000, _nanoseconds: 0 } },
  ];
  const statsDaily: Doc[] = [
    { _id: "20250602", uniqueVisitors: 10 },
    { _id: "20250401", uniqueVisitors: 1 },
    { _id: "20250603", uniqueVisitors: 1 },
  ];
  return {
    files: {
      users,
      users__logins: logins,
      products,
      stats,
      customers,
      visits,
      provisions,
      approvals,
      customerLogs,
      adminActions,
      stats_daily: statsDaily,
      meta: [{ _id: "categories_products", list: ["면"] }],
      adminCounters: [],
      deletionRequests: [{ _id: "d1", uid: "uidNew", email: "new@example.com", reason: "", status: "pending" }],
      sales: [],
      newCollection: [{ _id: "n1" }],
    },
  };
}

/** 가짜 내보내기를 폴더에 쓴다. 폴더가 있고 비어 있지 않으면 쓰지 않는다. */
export function writeFakeExport(dir: string): void {
  writeExportFiles(dir, fakeExport().files, {});
}

// ---------- 화면용 합성 데이터(pos legacy-fake --demo) ----------

interface DemoOptions {
  /** 고객 수(기본 150). */
  customers?: number;
  /** 몇 달 치 제공 기록을 만들지(이번 달 포함, 기본 6). */
  months?: number;
  seed?: number;
}

/** 같은 seed면 같은 수열(mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 매장 내부용(200) 대역 EAN-13. */
export function demoBarcode(n: number): string {
  const body = `200${String(n).padStart(9, "0")}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + String((10 - (sum % 10)) % 10);
}

const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임", "한", "오", "서", "신", "권", "황"];
const GIVEN = ["가", "나", "다", "라", "마", "바", "사", "아", "자", "하", "누", "루", "보", "소", "도", "로", "미", "비", "유", "주", "희", "진", "솔", "별", "샘", "봄", "결", "온", "빛", "새"];
const REGIONS = ["가동", "나동", "다동", "라동", "마동"];
const USER_TYPES = ["기초생활보장수급자", "차상위계층", "한부모가족", "긴급지원", "일반"];
const CATEGORIES = ["독거어르신", "장애인가구", "다자녀가구", "조손가정", "일반"];

/** 분류 → [상품 이름, 점수] */
const PRODUCTS: Record<string, [string, number][]> = {
  "쌀·곡류": [["쌀 4kg", 6], ["찹쌀 1kg", 3], ["잡곡 1kg", 3], ["밀가루 1kg", 1.5]],
  면류: [["라면 5개입", 2.5], ["컵라면", 1], ["국수 900g", 1.5], ["짜장라면 4개입", 2.5], ["쌀국수", 1]],
  통조림: [["참치캔", 2], ["햄 통조림", 2.5], ["옥수수캔", 1], ["꽁치캔", 1.5], ["과일 통조림", 1.5]],
  "조미료·소스": [["간장 500ml", 2], ["고추장 500g", 2.5], ["된장 500g", 2], ["식용유 900ml", 2.5], ["설탕 1kg", 1.5], ["소금 500g", 0.5]],
  즉석식품: [["즉석밥 3개입", 2.5], ["카레 3분", 1], ["즉석국", 1], ["죽 파우치", 1.5]],
  생활용품: [["화장지 12롤", 4], ["주방세제", 1.5], ["세탁세제 1L", 3], ["고무장갑", 1], ["키친타월", 1.5]],
  위생용품: [["치약", 1], ["칫솔 3개입", 1], ["샴푸", 2], ["비누 4개입", 1.5], ["생리대", 2]],
  간식: [["과자", 1], ["초코파이", 2], ["비스킷", 1], ["사탕", 0.5], ["견과 한줌 5개입", 2]],
  음료: [["두유 16개입", 4], ["보리차 티백", 1], ["커피믹스 20개입", 2.5], ["생수 2L", 0.5]],
};

/** 분류 정책: 분류 기준이면 한 번에 그 분류에서 몇 개, 가격 기준이면 같은 점수끼리 몇 개. */
const POLICIES: Record<string, { mode: string; limit: number; active?: boolean }> = {
  "쌀·곡류": { mode: "category", limit: 1 },
  면류: { mode: "category", limit: 3 },
  통조림: { mode: "category", limit: 2 },
  "조미료·소스": { mode: "one_per_category", limit: 1 },
  생활용품: { mode: "category", limit: 2 },
  간식: { mode: "price", limit: 2 },
  음료: { mode: "category", limit: 2, active: false },
};

const STAFF = [
  { uid: "demoManager", email: "manager.demo@example.com", name: "시험 관리직", role: "admin" },
  { uid: "demoStaff1", email: "staff1.demo@example.com", name: "시험 직원1", role: "user" },
  { uid: "demoStaff2", email: "staff2.demo@example.com", name: "시험 직원2", role: "user" },
  { uid: "demoStaff3", email: "staff3.demo@example.com", name: "시험 직원3", role: "user" },
];

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** 한국 시각 y-m-d h:mi를 UTC ISO로. */
const kstIso = (y: number, m: number, d: number, h: number, mi: number) => new Date(Date.UTC(y, m - 1, d, h - 9, mi)).toISOString();

export function demoExport(now: Date, opt: DemoOptions = {}): Record<string, Doc[]> {
  const nCustomers = opt.customers ?? 150;
  const months = opt.months ?? 6;
  const r = rng(opt.seed ?? 20261217);
  const pick = <V>(arr: readonly V[]): V => arr[Math.floor(r() * arr.length)]!;
  const today = kstDate(now);
  const startOf = (back: number) => {
    const idx = today.year * 12 + (today.month - 1) - back;
    return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
  };
  const first = startOf(months - 1);
  const firstIso = kstIso(first.year, first.month, 1, 9, 0);

  // ---------- 계정 ----------
  const users: Doc[] = STAFF.map((s) => ({ _id: s.uid, uid: s.uid, email: s.email, name: s.name, role: s.role, createdAt: T(firstIso) }));
  // 지금보다 앞인 시각(i+1일 전)
  const daysAgo = (i: number) => new Date(now.getTime() - (i + 1) * 86_400_000).toISOString();
  const handlers = STAFF.slice(1);

  // ---------- 상품 ----------
  const products: Doc[] = [];
  const byCategory = new Map<string, { id: string; name: string; category: string; price: number }[]>();
  let n = 0;
  for (const [category, list] of Object.entries(PRODUCTS)) {
    for (const [name, price] of list) {
      n++;
      const p = { id: `demoP${pad(n, 3)}`, name, category, price };
      products.push({ _id: p.id, name, category, price, barcode: demoBarcode(n), createdAt: T(firstIso) });
      byCategory.set(category, [...(byCategory.get(category) ?? []), p]);
    }
  }
  const stats: Doc[] = [{ _id: "categoryPolicies", policies: POLICIES, updatedAt: T(firstIso) }];

  // ---------- 고객 ----------
  interface Cust {
    doc: Doc;
    name: string;
    birth: string;
    active: boolean;
    visits: Record<string, string[]>;
    lifelove: Record<string, boolean>;
  }
  const custs: Cust[] = [];
  const ids = new Set<string>();
  while (custs.length < nCustomers) {
    const i = custs.length + 1;
    const name = pick(SURNAMES) + pick(GIVEN) + pick(GIVEN);
    const y = 1938 + Math.floor(r() * 60);
    const m = 1 + Math.floor(r() * 12);
    const d = 1 + Math.floor(r() * 28);
    const birth = `${y}.${pad(m)}.${pad(d)}`;
    const id = `${name}_${y}${pad(m)}${pad(d)}`;
    if (ids.has(id)) continue;
    ids.add(id);
    const active = i % 12 !== 0;
    const twoPhones = i % 5 === 0;
    custs.push({
      name,
      birth,
      active,
      visits: {},
      lifelove: {},
      doc: {
        _id: id,
        name,
        birth,
        gender: r() < 0.55 ? "여" : "남",
        status: active ? "지원" : "중단",
        region1: pick(REGIONS),
        address: `가상로 ${1 + Math.floor(r() * 90)}길 ${1 + Math.floor(r() * 40)}`,
        phonePrimary: `010-0000-${pad(1000 + i, 4)}`,
        ...(twoPhones ? { phoneSecondary: `02-000-${pad(i, 4)}` } : {}),
        type: pick(USER_TYPES),
        category: pick(CATEGORIES),
        note: i % 9 === 0 ? "시험용 메모: 거동이 불편해 대리 수령" : "",
        updatedAt: T(firstIso),
        updatedBy: STAFF[0]!.email,
      },
    });
  }

  // ---------- 제공과 방문 ----------
  const provisions: Doc[] = [];
  const visits: Doc[] = [];
  const daily = new Map<string, number>();
  const basket = () => {
    const lines: { id: string; name: string; category: string; price: number; quantity: number }[] = [];
    let total = 0;
    for (const [category, list] of byCategory) {
      if (r() < 0.45) continue;
      const pol = POLICIES[category];
      const max = !pol || pol.active === false ? 2 : pol.mode.startsWith("one_per") ? 1 : pol.limit;
      const p = pick(list);
      // 가격 기준 분류는 같은 점수끼리 max개까지라 한 상품만 고르면 수량 max가 한도다.
      const quantity = 1 + Math.floor(r() * max);
      if (total + p.price * quantity > 30) continue;
      total += p.price * quantity;
      lines.push({ ...p, quantity });
    }
    if (!lines.length) {
      const p = byCategory.get("면류")![0]!;
      lines.push({ ...p, quantity: 1 });
      total = p.price;
    }
    return { lines, total: Math.round(total * 10) / 10 };
  };
  for (let back = months - 1; back >= 0; back--) {
    const { year, month } = startOf(back);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (const c of custs) {
      if (!c.active || r() > 0.62) continue;
      // 평일 하루, 10:00~16:30
      let day = 1 + Math.floor(r() * lastDay);
      for (let k = 0; k < 7 && [0, 6].includes(new Date(Date.UTC(year, month - 1, day)).getUTCDay()); k++) day = (day % lastDay) + 1;
      const hour = 10 + Math.floor(r() * 7);
      const minute = hour === 16 ? Math.floor(r() * 31) : Math.floor(r() * 60);
      const at = kstIso(year, month, day, hour, minute);
      if (new Date(at) >= now) continue;
      const date = dayKey({ year, month, day });
      const period = periodKey({ year, month, day });
      const quarter = quarterKey({ year, month, day });
      const who = pick(handlers);
      const { lines, total } = basket();
      const lifelove = r() < 0.1;
      if (lifelove) c.lifelove[quarter] = true;
      const pid = `demoPv${provisions.length + 1}`;
      provisions.push({
        _id: pid,
        customerId: c.doc._id,
        customerName: c.name,
        customerBirth: c.birth,
        items: lines,
        total,
        timestamp: T(at),
        handledBy: who.email,
        lifelove,
        quarterKey: quarter,
      });
      visits.push({
        _id: `${date}_${c.doc._id}`,
        day: Number(date.replace(/-/g, "")),
        dateKey: date,
        customerId: c.doc._id,
        customerName: c.name,
        periodKey: period,
        createdAt: T(new Date(new Date(at).getTime() + 1000).toISOString()),
        createdBy: who.uid,
      });
      (c.visits[period] ??= []).push(date);
      daily.set(date, (daily.get(date) ?? 0) + 1);
    }
  }
  const customers = custs.map((c) => ({ ...c.doc, visits: c.visits, lifelove: c.lifelove }));

  // ---------- 기록 ----------
  const approvals: Doc[] = [
    {
      _id: "demoApproval1",
      type: "customer_update",
      targetId: custs[0]!.doc._id,
      changes: { note: { from: "", to: "시험용 승인 요청: 연락처 확인 필요" } },
      payload: {},
      requestedBy: STAFF[1]!.email,
      requestedAt: T(daysAgo(0)),
      approved: false,
    },
  ];
  const customerLogs: Doc[] = custs.slice(0, 5).map((c, i) => ({
    _id: `demoLog${i + 1}`,
    type: "customer_add",
    actor: STAFF[0]!.email,
    createdAt: T(firstIso),
    targetId: c.doc._id,
  }));
  const adminActions: Doc[] = STAFF.slice(1).map((s, i) => ({
    _id: `demoAdmin${i + 1}`,
    action: "approveUser",
    actorUid: STAFF[0]!.uid,
    actorEmail: STAFF[0]!.email,
    createdAt: T(firstIso),
    targetUid: s.uid,
  }));
  const statsDaily: Doc[] = [...daily.entries()].sort().map(([d, count]) => ({ _id: d.replace(/-/g, ""), uniqueVisitors: count }));

  return {
    users,
    products,
    stats,
    customers,
    visits,
    provisions,
    approvals,
    customerLogs,
    adminActions,
    stats_daily: statsDaily,
    meta: [],
    adminCounters: [],
    deletionRequests: [],
    sales: [],
  };
}

/** 합성 데이터를 폴더에 쓴다(manifest에 fake·demo 표시). 폴더가 있고 비어 있지 않으면 쓰지 않는다. */
export function writeDemoExport(dir: string, now: Date, opt: DemoOptions = {}): void {
  writeExportFiles(dir, demoExport(now, opt), { demo: true });
}
