import { dayKey, kstDate, periodKey, quarterKey } from "../kst.js";
import { type Doc, T, writeExportFiles } from "./fake.js";

/**
 * 화면을 두루 시험해 볼 합성 데이터(pos legacy-fake --demo). 예전 앱 내보내기 모양이라 pos import-legacy로 넣는다.
 * 실제 고객·기관과 아무 관계 없다. 이름은 정해 둔 글자로 지어내고, 전화는 쓰이지 않는 010-0000-xxxx,
 * 주소는 '가상로', 메일은 example.com, 바코드는 매장 내부용 200 대역이다.
 * legacy/fake.ts의 가짜 내보내기와 달리 이상한 모양은 넣지 않는다(옮기기의 '확인할 것'이 나오지 않게).
 * 같은 seed와 now면 늘 같은 데이터가 나온다. 날짜는 now 기준 지난 다섯 달과 이번 달(now까지)이다.
 */

export interface DemoOptions {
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
  const logins: Doc[] = STAFF.map((s, i) => ({ _id: `login${i + 1}`, _parentId: s.uid, at: T(daysAgo(i)), ip: `192.0.2.${10 + i}`, provider: "google.com" }));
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
