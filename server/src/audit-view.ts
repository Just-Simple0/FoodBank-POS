import { chosungPattern, chosungSql } from "./chosung.js";
import type { Queryable } from "./db.js";

/** 감사 기록 종류 묶음(화면의 '종류' 고르기). 옮겨 온 예전 기록은 종류 이름이 정해져 있지 않아 따로 가른다(LEGACY_LOG). */
export const AUDIT_GROUPS: Record<string, readonly string[]> = {
  accounts: [
    "user_first_access", "user_approved", "user_updated", "device_registered", "device_revoked", "device_unblocked", "manager_created_cli",
    "user_created_main_pc", "account_shared", "pin_login", "pin_failed", "pin_locked", "pin_lock", "pin_changed", "pin_reset", "pin_unlocked",
    "device_invite_created", "device_invite_cancelled", "device_suspended", "device_resumed", "device_deleted", "device_renamed",
    "device_access_changed", "device_reregistered", "user_renamed", "user_deleted",
  ],
  approvals: ["approval_requested", "approval_approved", "approval_rejected", "approval_cancelled"],
  customers: ["customer_create", "customer_update", "customer_note_changed", "customer_delete", "customer_import", "customer_export"],
  products: ["product_created", "product_updated", "product_deleted", "product_import", "category_policies_updated", "category_merged", "category_renamed"],
  provisions: ["provision_created", "provision_exchanged", "provision_note_changed", "provision_update", "provision_delete", "lifelove_add", "lifelove_cancel", "provision_export", "visit_export", "lifelove_export"],
  data: ["records_purged", "customers_purged", "backup_exported", "visit_backup", "backup_time_changed", "update_started", "db_restored"],
};
const GROUP_OF = new Map(Object.entries(AUDIT_GROUPS).flatMap(([g, types]) => types.map((t) => [t, g] as const)));

/** 옮겨 온 예전 앱 기록(l = audit_logs). 아래 auditLogsByIds의 group "legacy"와 같은 뜻이다. */
export const LEGACY_LOG = "(l.source <> 'app' OR starts_with(l.type, 'legacy_'))";

/** LIKE에서 %, _, \를 글자 그대로 찾게. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * 이름·로그인·대상 찾기 조건. 감사 기록에는 고객·상품 이름을 남기지 않고 번호만 있으므로, 지금 이름으로 번호를 찾아 견준다.
 * 직원은 그때 적은 이름과 지금 이름 어느 쪽으로도 찾는다(이름을 바꿨거나 삭제한 직원).
 * p는 값을 파라미터로 넣고 자리($n)를 돌려준다.
 */
export function auditSearch(q: string, who: "all" | "actor" | "target", p: (v: unknown) => string): string {
  const like = p(`%${likeEscape(q)}%`);
  const re = chosungPattern(q);
  const initials = re && p(re);
  /** 이름 칸. 초성으로도 찾는다(#104, 적힌 글자 그대로도 맞는다). 로그인·PC·파일 이름은 그대로 들어 있을 때만. */
  const name = (col: string) => (initials ? chosungSql(col, initials) : `${col} ILIKE ${like}`);
  const actor = `(l.actor ILIKE ${like} OR ${name("l.actor_name")} OR l.actor IN (SELECT tailscale_login FROM users WHERE ${name("display_name")}))`;
  const id = (keys: string[], from: string) => keys.map((k) => `l.data->>'${k}' IN (SELECT id::text FROM ${from})`).join(" OR ");
  const target = `(${[
    name("l.target_name"),
    // 책임자만 쓰는 PC의 기록은 고른 책임자로도 찾는다.
    `EXISTS (SELECT 1 FROM users u WHERE ${name("u.display_name")} AND l.data->'manager_ids' @> to_jsonb(u.id))`,
    id(["user_id"], `users WHERE tailscale_login ILIKE ${like} OR ${name("display_name")}`),
    // 제공의 고객을 바꾼 기록은 옛 고객과 새 고객 어느 쪽으로도 찾는다.
    id(["customerId", "customer_id", "fromCustomerId", "toCustomerId"], `customers WHERE ${name("name")}`),
    id(["productId", "product_id"], `products WHERE ${name("name")}`),
    // 고객을 맞바꾼 기록은 상대 제공의 지금 고객으로도 찾는다(#21).
    id(["provisionId", "provision_id", "swappedProvisionId"], `provisions WHERE ${name("customer_name")}`),
    id(["device_id"], `devices WHERE name ILIKE ${like}`),
    id(
      ["approvalId"],
      `approvals WHERE ${name("payload->'customer'->>'name'")} OR ${name("payload->'summary'->>'customerName'")} OR ${name("payload->>'name'")} OR payload->>'fileName' ILIKE ${like}`,
    ),
    `(l.type = 'product_deleted' AND ${name("l.data->>'name'")})`,
  ].join(" OR ")})`;
  return who === "actor" ? actor : who === "target" ? target : `(${actor} OR ${target})`;
}

interface AuditRow {
  id: number;
  type: string;
  actor: string | null;
  actor_name: string | null;
  created_at: Date;
  data: Record<string, unknown>;
  source: string;
  target_id: number | null;
  target_login: string | null;
  target_name: string | null;
}

const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : typeof v === "string" && /^\d{1,15}$/.test(v) ? Number(v) : null);

/** 화면에 보일 감사 기록 몇 줄. ids 순서대로 돌려준다. 직원 이름은 그때 적은 이름이고, 적어 두지 않은 옛 기록만 지금 이름이다. */
export async function auditLogsByIds(db: Queryable, ids: number[]) {
  if (!ids.length) return [];
  const { rows } = await db.query<AuditRow>(
    `SELECT l.id, l.type, l.actor, COALESCE(l.actor_name, a.display_name) AS actor_name, l.created_at, l.data, l.source,
            -- 정말 지운 직원(기록이 없던 사람)은 그때 적은 이름만 남아 있다.
            COALESCE(t.id, CASE WHEN l.target_name IS NOT NULL THEN (l.data->>'user_id')::bigint END) AS target_id,
            t.tailscale_login AS target_login, COALESCE(l.target_name, t.display_name) AS target_name
       FROM audit_logs l
       LEFT JOIN users a ON a.tailscale_login = l.actor
       -- 옮겨 온 예전 로그의 user_id는 숫자가 아닐 수 있다. AND로 거르면 Postgres가 형 변환을 먼저 할 수 있어 CASE로 막는다.
       LEFT JOIN users t ON t.id = CASE WHEN l.data->>'user_id' ~ '^[0-9]{1,18}$' THEN (l.data->>'user_id')::bigint END
      WHERE l.id = ANY($1::bigint[])
      ORDER BY array_position($1::bigint[], l.id)`,
    [ids],
  );
  const names = async (sql: string, keys: string[]) => {
    const want = [...new Set(rows.flatMap((r) => keys.map((k) => num(r.data[k]))).filter((x): x is number => x !== null))];
    if (!want.length) return new Map<number, string>();
    const { rows: found } = await db.query<{ id: number; name: string | null }>(sql, [want]);
    return new Map(found.flatMap((f) => (f.name ? [[f.id, f.name] as const] : [])));
  };
  const customers = await names("SELECT id, name FROM customers WHERE id = ANY($1::bigint[])", ["customerId", "customer_id"]);
  const products = await names("SELECT id, name FROM products WHERE id = ANY($1::bigint[])", ["productId", "product_id"]);
  const provisions = await names("SELECT id, customer_name AS name FROM provisions WHERE id = ANY($1::bigint[])", ["provisionId", "provision_id"]);
  const devices = await names("SELECT id, name FROM devices WHERE id = ANY($1::bigint[])", ["device_id", "shared_device_id"]);
  // 요청의 대상: 요청에 담긴 이름, 없으면(고객 고치기) 지금 고객 이름.
  const approvals = await names(
    `SELECT a.id, COALESCE(a.payload->'customer'->>'name', a.payload->'summary'->>'customerName', a.payload->>'name', a.payload->>'fileName', c.name) AS name
       FROM approvals a LEFT JOIN customers c ON a.type = 'customer_update' AND c.id::text = a.target_id
      WHERE a.id = ANY($1::bigint[])`,
    ["approvalId"],
  );

  return rows.map((l) => {
    const d = l.data;
    const of = (m: Map<number, string>, ...keys: string[]) => {
      for (const k of keys) {
        const name = m.get(num(d[k]) ?? -1);
        if (name) return name;
      }
      return null;
    };
    const app = l.source === "app" && !l.type.startsWith("legacy_");
    // 요청 처리 기록에는 고객·제공 번호도 함께 있지만, 대상은 요청에 담긴 이름이 먼저다.
    const subject = !app
      ? null
      : (of(approvals, "approvalId") ??
        (l.type === "product_deleted" && typeof d.name === "string" ? d.name : null) ??
        of(provisions, "provisionId", "provision_id") ??
        of(customers, "customerId", "customer_id") ??
        of(products, "productId", "product_id"));
    return {
      id: l.id,
      type: l.type,
      group: app ? (GROUP_OF.get(l.type) ?? null) : "legacy",
      at: l.created_at,
      actor: l.actor,
      actorName: l.actor_name || null,
      target: l.target_id === null ? null : { id: l.target_id, login: l.target_login, name: l.target_name || null },
      /** 고객·상품·제공·요청의 지금 이름(지워졌으면 null). */
      subject,
      /** 기기 기록의 PC 이름. 등록 링크처럼 아직 기기가 없으면 그때 적은 이름. */
      device: app && /^(device|pin)_/.test(l.type) ? (of(devices, "device_id") ?? (typeof d.name === "string" ? d.name : null)) : null,
      /** 이 일을 한 PC의 지금 이름. */
      via: app ? of(devices, "shared_device_id") : null,
      data: l.data,
      source: l.source,
    };
  });
}
