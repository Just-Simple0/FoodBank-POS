import fs from "node:fs";
import { parseEnv } from "node:util";
import type { CustomerFields } from "./customer-data.js";
import { insertCustomer, requestApproval } from "./customer-store.js";
import { withTx, type Client, type Pool } from "./db.js";
import { dayKey, kstDate, pad2, periodKey, quarterKey } from "./kst.js";
import { TEST_INSTALL_KEY } from "./ops/setup.js";
import { POINT_LIMIT, type CategoryPolicy } from "./points.js";
import { appVersion } from "./version.js";

/**
 * 화면을 두루 시험해 볼 합성 데이터(pos demo-data). 실제 데이터와 아무 관계 없고, 시험 설치의 빈 DB에만 넣는다.
 * 이름은 정해 둔 글자로 지어내고, 전화는 쓰이지 않는 010-0000-xxxx, 주소는 '가상로', 바코드는 매장 내부용 200 대역이다.
 * 같은 seed와 now면 늘 같은 데이터가 나오고, 날짜는 now 기준 지난 다섯 달과 이번 달(now까지)이다.
 */

export class DemoDataError extends Error {}

// ---------- 넣어도 되는 곳인지 ----------

/** 설정 파일에 시험 설치 표시(pos setup --test-install, .exe는 /TESTINSTALL=1)가 있는지. 파일이 없거나 표시가 없으면 false, 읽을 수 없으면 "unreadable". */
export function testInstallMarked(envFile: string): boolean | "unreadable" {
  if (!fs.existsSync(envFile)) return false;
  try {
    return parseEnv(fs.readFileSync(envFile, "utf8"))[TEST_INSTALL_KEY] === "1";
  } catch {
    return "unreadable";
  }
}

/**
 * 합성 데이터를 넣어도 되는 설치인지. 되면 null, 아니면 거부 이유.
 * 시험 설치와 실제 설치는 DB 이름(foodbank_pos)이 같고, 막 설치한 실제 서버도 비어 있어 DB만 보고는 구분할 수 없다.
 * 그래서 설치할 때 일부러 켠 시험 설치 표시가 그 DB를 가리키는 설정 파일에 있을 때만 넣는다.
 * - fromShell: DATABASE_URL을 설정 파일이 아니라 창에서 직접 정했는지(그러면 설정 파일의 표시가 그 DB에 대한 것이 아니다).
 * - marked: 이 명령이 읽은 설정 파일의 표시(testInstallMarked). 창의 환경 변수는 보지 않는다.
 */
export function demoInstallProblem(o: { fromShell: boolean; marked: boolean | "unreadable" }): string | null {
  if (o.fromShell) return "설치 설정(pos.env)의 DB에만 넣어요. 이 창에서 정한 DATABASE_URL을 지우고(Remove-Item Env:DATABASE_URL) 다시 하세요.";
  if (o.marked === "unreadable") return "설치 설정(pos.env)을 읽지 못해 시험 설치인지 확인할 수 없어요. 관리자 권한 PowerShell에서 다시 하세요.";
  if (!o.marked)
    return "시험 설치가 아니라 넣지 않았어요(설치할 때 시험 설치로 만들지 않았어요). 실제 메인 PC라면 그대로 두세요. 시험 PC라면 docs/try-on-windows.md대로 시험 설치(/TESTINSTALL=1)로 다시 까세요.";
  return null;
}

/**
 * 넣기 전 확인. 입력한 값이 DB 이름과 같으면 null, 아니면 거부 이유.
 * 앞뒤 공백과 따옴표는 무시한다(PowerShell에서 "foodbank_pos" | pos ...로 넘길 때).
 */
export function demoConfirmProblem(o: { dbName: string; typed: string | null }): string | null {
  if (o.typed === null) return "\n입력이 없어 넣지 않았어요. 관리자 권한 PowerShell 창에서 직접 실행하고 DB 이름을 입력하세요.";
  const typed = o.typed.trim().replace(/^["']|["']$/g, "");
  if (typed !== o.dbName) return `입력한 이름이 DB 이름(${o.dbName})과 달라 넣지 않았어요.`;
  return null;
}

// ---------- 지어내기 ----------

const SURNAMES = ["김", "이", "박", "최", "정", "강", "조", "윤", "장", "임", "한", "오", "서", "신", "권", "황"];
const GIVEN = ["가", "나", "다", "라", "마", "바", "사", "아", "자", "하", "누", "루", "보", "소", "도", "로", "미", "비", "유", "주", "희", "진", "솔", "별", "샘", "봄", "결", "온", "빛", "새"];
const REGIONS = ["가동", "나동", "다동", "라동", "마동"];
const USER_TYPES = ["기초생활보장수급자", "차상위계층", "한부모가족", "긴급지원", "일반"];
const CATEGORIES = ["독거어르신", "장애인가구", "다자녀가구", "조손가정", "일반"];
const STAFF = ["시험 직원1", "시험 직원2", "시험 직원3"];
const CUSTOMERS = 150;
/** 이번 달까지 몇 달 치. */
const MONTHS = 6;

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

const POLICIES: CategoryPolicy[] = [
  { category: "쌀·곡류", mode: "category", limit: 1, active: true },
  { category: "면류", mode: "category", limit: 3, active: true },
  { category: "통조림", mode: "category", limit: 2, active: true },
  { category: "조미료·소스", mode: "category", limit: 1, active: true },
  { category: "생활용품", mode: "category", limit: 2, active: true },
  { category: "간식", mode: "price", limit: 2, active: true },
  { category: "음료", mode: "category", limit: 2, active: false },
];

interface DemoProduct {
  name: string;
  category: string;
  price: number;
  barcode: string;
}
interface DemoProvision {
  at: Date;
  customer: CustomerFields;
  staff: string;
  lifelove: boolean;
  lines: { product: DemoProduct; quantity: number }[];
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
function demoBarcode(n: number): string {
  const body = `200${String(n).padStart(9, "0")}`;
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body + String((10 - (sum % 10)) % 10);
}

const kstTime = (day: string, hour: number, minute: number) => new Date(`${day}T${pad2(hour)}:${pad2(minute)}:00+09:00`);
export const totalOf = (p: DemoProvision) => p.lines.reduce((s, l) => s + l.product.price * l.quantity, 0);

export function demoData(now: Date, seed = 20261217): { firstAt: Date; products: DemoProduct[]; customers: CustomerFields[]; provisions: DemoProvision[] } {
  const r = rng(seed);
  const upTo = (n: number) => Math.floor(r() * n);
  const pick = <V>(arr: readonly V[]): V => arr[upTo(arr.length)]!;
  const today = kstDate(now);
  /** back달 전. */
  const monthOf = (back: number) => {
    const idx = today.year * 12 + (today.month - 1) - back;
    return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
  };

  const products = Object.entries(PRODUCTS)
    .flatMap(([category, list]) => list.map(([name, price]) => ({ name, category, price })))
    .map((p, i) => ({ ...p, barcode: demoBarcode(i + 1) }));

  const customers: CustomerFields[] = [];
  const seen = new Set<string>();
  while (customers.length < CUSTOMERS) {
    const i = customers.length + 1;
    const name = pick(SURNAMES) + pick(GIVEN) + pick(GIVEN);
    const birth = dayKey({ year: 1938 + upTo(60), month: 1 + upTo(12), day: 1 + upTo(28) });
    if (seen.has(name + birth)) continue;
    seen.add(name + birth);
    customers.push({
      name,
      birth,
      gender: r() < 0.55 ? "여" : "남",
      status: i % 12 ? "지원" : "중단",
      region1: pick(REGIONS),
      address: `가상로 ${1 + upTo(90)}길 ${1 + upTo(40)}`,
      phonePrimary: `0100000${1000 + i}`,
      phoneSecondary: i % 5 ? null : `02000${String(i).padStart(4, "0")}`,
      userType: pick(USER_TYPES),
      category: pick(CATEGORIES),
      note: i % 9 ? "" : "시험용 메모: 거동이 불편해 대리 수령",
    });
  }

  /** 분류마다 한 상품씩, 분류 한도와 30점 안에서. */
  const basket = () => {
    const lines: DemoProvision["lines"] = [];
    let total = 0;
    for (const category of Object.keys(PRODUCTS)) {
      if (r() < 0.45) continue;
      const product = pick(products.filter((p) => p.category === category));
      const quantity = 1 + upTo(POLICIES.find((p) => p.category === category && p.active)?.limit ?? 2);
      if (total + product.price * quantity > POINT_LIMIT) continue;
      total += product.price * quantity;
      lines.push({ product, quantity });
    }
    return lines.length ? lines : [{ product: products[0]!, quantity: 1 }];
  };

  const provisions: DemoProvision[] = [];
  const lifelove = new Set<string>(); // 분기에 한 번
  for (let back = MONTHS - 1; back >= 0; back--) {
    const { year, month } = monthOf(back);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    for (const customer of customers) {
      if (customer.status !== "지원" || r() > 0.62) continue;
      // 평일 하루, 10:00~16:30
      let day = 1 + upTo(lastDay);
      while ([0, 6].includes(new Date(Date.UTC(year, month - 1, day)).getUTCDay())) day = (day % lastDay) + 1;
      const hour = 10 + upTo(7);
      const at = kstTime(dayKey({ year, month, day }), hour, upTo(hour === 16 ? 31 : 60));
      if (at >= now) continue;
      const quarter = `${customer.phonePrimary} ${quarterKey({ year, month, day })}`;
      const p = { at, customer, staff: pick(STAFF), lines: basket(), lifelove: r() < 0.1 && !lifelove.has(quarter) };
      if (p.lifelove) lifelove.add(quarter);
      provisions.push(p);
    }
  }
  provisions.sort((a, b) => a.at.getTime() - b.at.getTime());
  return { firstAt: kstTime(dayKey({ ...monthOf(MONTHS - 1), day: 1 }), 9, 0), products, customers, provisions };
}

// ---------- 넣기 ----------

/** 이미 데이터가 있으면 멈춘다. */
async function requireEmpty(c: Client): Promise<void> {
  // 확인한 뒤 넣는 사이에 앱이 쓰지 못하게, 넣을 표를 트랜잭션 끝까지 잡는다(읽기는 된다).
  await c.query("LOCK TABLE customers, products, category_policies, provisions, visits, approvals IN EXCLUSIVE MODE");
  const { rows } = await c.query<{ busy: string[] }>(
    `SELECT array_remove(ARRAY[
       CASE WHEN EXISTS (SELECT 1 FROM customers) THEN '고객' END,
       CASE WHEN EXISTS (SELECT 1 FROM products) THEN '상품' END,
       CASE WHEN EXISTS (SELECT 1 FROM category_policies) THEN '분류 정책' END,
       CASE WHEN EXISTS (SELECT 1 FROM provisions) THEN '제공 기록' END,
       CASE WHEN EXISTS (SELECT 1 FROM visits) THEN '방문 기록' END,
       CASE WHEN EXISTS (SELECT 1 FROM approvals) THEN '승인 요청' END,
       CASE WHEN EXISTS (SELECT 1 FROM users WHERE legacy_uid IS NOT NULL) THEN '옮겨 온 예전 계정' END,
       CASE WHEN EXISTS (SELECT 1 FROM audit_logs WHERE source LIKE 'legacy%') THEN '옮겨 온 예전 기록' END
     ], NULL) AS busy`,
  );
  const { busy } = rows[0]!;
  if (busy.length) throw new DemoDataError(`이 DB에는 이미 ${busy.join("·")}이(가) 있어 넣지 않아요. 새로 만든(pos setup 직후) DB에만 넣을 수 있어요.`);
}

/** 빈 DB에 앱이 남긴 것과 같은 모양으로 한 트랜잭션에 넣고, 넣은 수를 돌려준다. */
export async function insertDemoData(pool: Pool, now: Date, seed?: number): Promise<{ customers: number; products: number; provisions: number }> {
  const { firstAt, products, customers, provisions } = demoData(now, seed);
  await withTx(pool, async (c) => {
    await requireEmpty(c);
    const insertId = async (sql: string, params: unknown[]) => (await c.query<{ id: number }>(sql, params)).rows[0]!.id;

    // 고객과 직원은 설치할 때 만든 책임자가 넣은 것으로. 직원은 PIN이 없어 책임자가 임시 PIN을 줘야 들어온다.
    const { rows: managers } = await c.query<{ id: number; login: string }>(
      "SELECT id, tailscale_login AS login FROM users WHERE role = 'manager' AND status = 'active' AND tailscale_login IS NOT NULL ORDER BY id LIMIT 1",
    );
    const manager = managers[0];
    if (!manager) throw new DemoDataError("책임자가 없어 넣지 않아요. 먼저 pos create-manager --name <이름>으로 만드세요.");
    const staff = new Map<string, { id: number; login: string }>();
    for (const name of STAFF) {
      const id = await insertId(
        `WITH n AS (SELECT nextval(pg_get_serial_sequence('users', 'id')) AS id)
         INSERT INTO users(id, tailscale_login, display_name, role, status, approved_by, approved_at, created_at, seen_version)
         SELECT n.id, 'main-pc:' || n.id, $1, 'staff', 'active', $2, $3, $3, $4 FROM n RETURNING id`,
        [name, manager.id, firstAt, appVersion()],
      );
      staff.set(name, { id, login: `main-pc:${id}` });
    }

    const productIds = new Map<DemoProduct, number>();
    for (const p of products) {
      productIds.set(p, await insertId("INSERT INTO products(name, category, price, barcode, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5) RETURNING id", [p.name, p.category, p.price, p.barcode, firstAt]));
    }
    for (const p of POLICIES) {
      await c.query("INSERT INTO category_policies(category, mode, limit_qty, active, updated_at) VALUES ($1, $2, $3, $4, $5)", [p.category, p.mode, p.limit, p.active, firstAt]);
    }

    const customerIds = new Map<CustomerFields, number>();
    for (const v of customers) customerIds.set(v, await insertCustomer(c, v, manager.login));
    await c.query("UPDATE customers SET created_at = $1, updated_at = $1", [firstAt]);

    for (const p of provisions) {
      const customerId = customerIds.get(p.customer)!;
      const by = staff.get(p.staff)!;
      const kd = kstDate(p.at);
      const id = await insertId(
        `INSERT INTO provisions(customer_id, customer_name, customer_birth, total, provided_at, handled_by, handled_by_user_id, lifelove, quarter_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [customerId, p.customer.name, p.customer.birth, totalOf(p), p.at, by.login, by.id, p.lifelove, quarterKey(kd)],
      );
      for (const { product, quantity } of p.lines) {
        await c.query("INSERT INTO provision_items(provision_id, product_id, name, category, price, quantity) VALUES ($1, $2, $3, $4, $5, $6)", [
          id, productIds.get(product), product.name, product.category, product.price, quantity,
        ]);
      }
      await c.query("INSERT INTO visits(customer_id, visit_date, period_key, created_at, created_by) VALUES ($1, $2, $3, $4, $5)", [customerId, dayKey(kd), periodKey(kd), p.at, by.login]);
    }

    // 감사 기록은 그 일을 한 때에 앱이 남기는 모양으로.
    await c.query(
      `INSERT INTO audit_logs(type, actor, actor_name, target_name, created_at, data)
       SELECT l.type, l.actor, u.display_name, l.target, l.at, l.data
         FROM (SELECT 'user_created_main_pc' AS type, $1 AS actor, display_name AS target, created_at AS at, jsonb_build_object('user_id', id, 'role', role) AS data
                 FROM users WHERE id = ANY($2::bigint[])
               UNION ALL
               SELECT 'customer_create', $1, NULL, created_at, jsonb_build_object('customerId', id, 'duplicate', false) FROM customers
               UNION ALL
               SELECT 'provision_created', handled_by, NULL, provided_at,
                      jsonb_build_object('provision_id', id, 'customer_id', customer_id, 'total', total, 'lines', (SELECT count(*) FROM provision_items WHERE provision_id = p.id), 'lifelove', lifelove)
                 FROM provisions p) l
         JOIN users u ON u.tailscale_login = l.actor
        ORDER BY l.at`,
      [manager.login, [...staff.values()].map((s) => s.id)],
    );
    // 승인 대기 하나.
    const customer: CustomerFields = { ...customers[0]!, name: "한여름", phonePrimary: "01000002001", phoneSecondary: null, note: "시험용 승인 요청" };
    await requestApproval(c, { type: "customer_add", payload: { customer, allowDuplicate: false } }, staff.get(STAFF[0]!)!.login);
  });
  return { customers: customers.length, products: products.length, provisions: provisions.length };
}
