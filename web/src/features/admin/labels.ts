import type { Approval, AuditGroup, AuditLog, BulkRequest, Notification, RecordCounts, UpdateRun, UserState } from "../../api/admin";
import { IMPORT_MODE_TITLE } from "../../api/customers";
import type { AutoBackup } from "../../api/dashboard";
import { ROLE_LABEL } from "../../api/me";
import { formatCount, formatDateTime, formatDay, formatPhone, todayKst } from "../../lib/format";
import { formatPoints } from "../../lib/points";
import { josa } from "../../lib/josa";
import { addDays, quarterOf, quarterText } from "../stats/periods";
import { usersOf } from "./pcText";

/** 관리 화면의 글자들. 서버의 영어 이름을 사람이 읽는 말로 바꾼다. */

/**
 * 저장된 이름(옮겨 온 기록이면 무엇이든 올 수 있다)으로 글자표를 찾는다. 표의 자기 칸만 보므로
 * `__proto__`·`constructor` 같은 이름도 글자가 아닌 값을 돌려주지 않는다. 없으면 undefined.
 */
function ownLabel(map: Readonly<Record<string, string>>, key: unknown): string | undefined {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

/** 표에 적는 짧은 시각: 올해면 "12. 18. 16:05", 다른 해면 "2025. 12. 18. 16:05". 없으면 "-". */
export function shortWhen(iso: string | null | undefined, today = todayKst()): string {
  const full = formatDateTime(iso);
  if (full === "-") return full;
  const day = todayKst(new Date(iso!));
  const text = `${Number(day.slice(5, 7))}. ${Number(day.slice(8, 10))}. ${full.slice(-5)}`;
  return day.slice(0, 4) === today.slice(0, 4) ? text : `${day.slice(0, 4)}. ${text}`;
}

export const USER_STATUS_LABEL = { active: "사용 중", disabled: "사용 중지" } as const;
/** 직원 표의 상태 칸과 거르기. 놓인 순서가 정렬 순서다. */
export const USER_STATE_LABEL: Record<UserState, string> = { active: "사용 중", temp: "임시 PIN", no_pin: "PIN 없음", locked: "잠김", disabled: "사용 중지" };

export const AUDIT_GROUP_LABEL: Record<AuditGroup, string> = {
  all: "전체",
  accounts: "직원·PC",
  approvals: "승인 요청",
  customers: "고객",
  products: "상품",
  provisions: "물품 제공",
  data: "데이터 관리",
  legacy: "예전 앱",
};

const AUDIT_TYPE_LABEL: Record<string, string> = {
  user_updated: "직원 변경",
  user_renamed: "직원 이름 바꾸기",
  user_deleted: "직원 삭제",
  device_registered: "PC 등록",
  device_invite_created: "PC 등록 링크 만들기",
  device_invite_cancelled: "PC 등록 링크 취소",
  device_suspended: "PC 중지",
  device_resumed: "PC 재연결",
  device_deleted: "PC 삭제",
  device_renamed: "PC 이름 바꾸기",
  device_access_changed: "PC 쓰는 사람 바꾸기",
  device_reregistered: "PC 다시 등록",
  // 접속 방식을 PC 등록으로 바꾸기 전(2026-12)의 기록.
  user_first_access: "첫 접속",
  user_approved: "계정 승인",
  device_revoked: "기기 해제",
  device_unblocked: "기기 다시 허용",
  account_shared: "공용 계정 설정",
  manager_created_cli: "책임자 만들기(메인 PC)",
  user_created_main_pc: "직원 추가",
  pin_login: "들어감",
  pin_failed: "PIN 틀림",
  pin_locked: "PIN 잠김",
  pin_lock: "잠금",
  pin_changed: "PIN 바꿈",
  pin_reset: "임시 PIN 줌",
  pin_unlocked: "PIN 잠금 풀기",
  approval_requested: "승인 요청",
  approval_approved: "요청 승인",
  approval_rejected: "요청 거부",
  approval_cancelled: "요청 취소",
  customer_create: "고객 등록",
  customer_update: "고객 수정",
  customer_note_changed: "고객 비고 수정",
  customer_delete: "고객 삭제",
  customer_import: "고객 엑셀 올리기",
  customer_export: "고객 엑셀 내려받기",
  product_created: "상품 등록",
  product_updated: "상품 수정",
  product_deleted: "상품 삭제",
  product_import: "상품 엑셀 올리기",
  category_policies_updated: "분류 정책 변경",
  category_merged: "분류 합치기",
  category_renamed: "분류 이름 바꾸기",
  provision_created: "물품 제공",
  provision_exchanged: "교환",
  provision_note_changed: "제공 비고 수정",
  provision_update: "제공 내역 수정",
  provision_delete: "제공 내역 삭제",
  lifelove_add: "생명사랑 표시",
  lifelove_cancel: "생명사랑 취소",
  provision_export: "제공 내역 엑셀 내려받기",
  visit_export: "방문 일자 엑셀 내려받기",
  lifelove_export: "생명사랑 엑셀 내려받기",
  records_purged: "3년 지난 기록 정리",
  customers_purged: "오래된 고객 정리",
  backup_exported: "백업 파일 내보내기",
  visit_backup: "방문 기록 백업 내려받기",
  backup_time_changed: "자동 백업 시각 바꾸기",
  update_started: "프로그램 업데이트 시작",
  db_restored: "백업 되살림",
  // 예전 앱 관리자 작업의 이름(옮겨 온 기록에만 있다).
  approveUser: "계정 승인",
  setRole: "역할 변경",
  deleteUser: "계정 삭제",
  // 예전 앱의 고객 기록(customerLogs)에 남은 이름. 새 앱과 이름이 같은 것은 위의 것을 쓴다.
  customer_add: "고객 등록",
  customer_bulk_deactivate: "명단에 없는 고객 중단",
  customer_bulk_upload: "고객 엑셀 올리기",
  lifelove_delete: "생명사랑 취소",
  product_delete: "상품 삭제",
  approval_request: "승인 요청",
  approval_approve: "요청 승인",
  approval_reject: "요청 거부",
};

/**
 * 예전 앱에서 옮겨 온 요청·기록은 종류 이름 앞에 legacy_가 붙어 있다. '예전 앱: '을 붙이고 나머지 이름으로 찾는다.
 * 옮기면서 종류를 알 수 없던 것(unknown, admin_action)과 모르는 이름도 영어만 덩그러니 보이지 않게 한다.
 */
function typeLabel(map: Readonly<Record<string, string>>, type: string): string {
  if (type.startsWith("legacy_")) {
    const rest = type.slice("legacy_".length);
    const known = ownLabel(map, rest) ?? (rest === "unknown" ? "종류를 모르는 일" : rest === "admin_action" ? "책임자가 한 일" : undefined);
    return `예전 앱: ${known ?? `그 밖의 일(${rest})`}`;
  }
  return ownLabel(map, type) ?? type;
}

export const auditTypeLabel = (type: string) => typeLabel(AUDIT_TYPE_LABEL, type);

const APPROVAL_TYPE_LABEL: Record<string, string> = {
  customer_add: "고객 등록",
  customer_update: "고객 수정",
  customer_delete: "고객 삭제",
  customer_bulk_upload: "고객 엑셀 올리기",
  provision_update: "제공 내역 수정",
  provision_delete: "제공 내역 삭제",
  lifelove_add: "생명사랑 표시",
  lifelove_delete: "생명사랑 취소",
  product_delete: "상품 삭제",
};
export const approvalTypeLabel = (type: string) => typeLabel(APPROVAL_TYPE_LABEL, type);

/** 유형 꼬리표의 색: 등록·올리기는 초록, 지우기·취소는 빨강, 나머지는 기본. */
export function approvalTone(type: string): "green" | "red" | "neutral" {
  if (type.endsWith("_add") || type.endsWith("_bulk_upload")) return "green";
  if (type.endsWith("_delete")) return "red";
  return "neutral";
}

const CUSTOMER_FIELD_LABEL: Record<string, string> = {
  name: "이름",
  birth: "생년월일",
  gender: "성별",
  status: "상태",
  region1: "행정구역",
  address: "주소",
  phonePrimary: "전화번호",
  phoneSecondary: "보조 전화번호",
  userType: "이용자구분",
  category: "이용자분류",
  note: "비고",
};
export const fieldLabel = (k: string) => ownLabel(CUSTOMER_FIELD_LABEL, k) ?? k;

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const shown = (v: unknown) => {
  const s = str(v).trim();
  return s === "" ? "(비움)" : s;
};
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const nameBirth = (name: unknown, birth: unknown) => {
  const b = str(birth);
  return b ? `${str(name)} (${formatDay(b)})` : str(name);
};

/**
 * 예전 앱에서 옮겨 온 요청(종류 legacy_…, 모두 취소됨). 내용은 예전 앱 모양 그대로라 새 요청 칸으로 읽지 않는다.
 * payload.payload가 예전 요청의 내용이다: 제공 요청은 displayTarget·displaySummary, 고객 등록은 name·birth, 엑셀 올리기는 rows.
 */
const isLegacy = (a: Approval) => a.type.startsWith("legacy_");
const legacyPayload = (a: Approval) => obj(obj(a.payload).payload);

function legacyTarget(a: Approval): string {
  const old = legacyPayload(a);
  const shownTarget = str(old.displayTarget).trim();
  if (shownTarget) return shownTarget;
  const name = str(old.name).trim();
  if (name) return [name, str(old.birth).trim()].filter(Boolean).join(" ");
  if (Array.isArray(old.rows)) return `${formatCount(old.rows.length)}줄`;
  return "-";
}

function changeLines(a: Approval): string[] {
  return Object.entries(obj(a.changes)).map(([k, c]) => {
    const v = (x: unknown) => (k === "birth" && str(x) ? formatDay(str(x)) : shown(x));
    return `${fieldLabel(k)}: ${v(obj(c).from)} → ${v(obj(c).to)}`;
  });
}

function legacySummary(a: Approval): string {
  const shownSummary = str(legacyPayload(a).displaySummary).trim();
  if (shownSummary) return shownSummary;
  const keys = Object.keys(obj(a.changes));
  if (keys.length) {
    const parts = keys.slice(0, 5).map((k) => `${fieldLabel(k)} → ${shown(obj(obj(a.changes)[k]).to)}`);
    return parts.join(", ") + (keys.length > 5 ? ` 외 ${keys.length - 5}개` : "");
  }
  return "-";
}

/** 승인 요청의 '대상' 칸. */
export function approvalTarget(a: Approval): string {
  if (isLegacy(a)) return legacyTarget(a);
  const p = obj(a.payload);
  switch (a.type) {
    case "customer_add": {
      const c = obj(p.customer);
      return nameBirth(c.name, c.birth) || "-";
    }
    case "customer_update":
    case "customer_delete":
      if (a.target) return nameBirth(a.target.name, a.target.birth);
      // 담당자가 지금 볼 수 없는 고객(비지원). 지금 이름은 오지 않고, 지우기 요청이면 요청할 때의 이름만 있다.
      if (a.targetHidden) return p.name ? `${nameBirth(p.name, p.birth)} · 지금 볼 수 없음` : "지금 볼 수 없는 고객";
      // 이미 지워진 고객. 지우기 요청에는 요청할 때의 이름이 남아 있다.
      return p.name ? `${nameBirth(p.name, p.birth)} · 지워짐` : "지워진 고객";
    case "customer_bulk_upload":
      return `${formatCount(Number(p.rowCount) || 0)}줄`;
    case "product_delete": {
      // 요청할 때의 상품(이름 · 분류).
      return [str(p.name), str(p.category)].filter(Boolean).join(" · ") || "-";
    }
    case "provision_update":
    case "provision_delete":
    case "lifelove_add":
    case "lifelove_delete": {
      const s = obj(p.summary);
      const at = str(s.providedAt);
      return [str(s.customerName), at ? formatDateTime(at) : ""].filter(Boolean).join(" · ") || "-";
    }
    default:
      return "-";
  }
}

/** 승인 요청의 '내용' 칸. */
export function approvalSummary(a: Approval): string {
  if (isLegacy(a)) return legacySummary(a);
  const p = obj(a.payload);
  switch (a.type) {
    case "customer_add": {
      const c = obj(p.customer);
      return ["새 고객", shown(c.status), str(c.userType), str(c.category)].filter(Boolean).join(" · ");
    }
    case "customer_update": {
      const keys = Object.keys(a.changes ?? {});
      const parts = keys.slice(0, 5).map((k) => `${fieldLabel(k)} → ${shown(a.changes![k]!.to)}`);
      return parts.length ? parts.join(", ") + (keys.length > 5 ? ` 외 ${keys.length - 5}개` : "") : "-";
    }
    case "customer_delete":
      return "고객 삭제";
    case "product_delete": {
      const price = Number(p.price);
      return [Number.isFinite(price) ? `${formatPoints(price)}점` : "", str(p.barcode) ? `바코드 ${str(p.barcode)}` : ""].filter(Boolean).join(" · ") || "상품 삭제";
    }
    case "customer_bulk_upload": {
      const s = obj(p.summary);
      const n = (k: string) => formatCount(Number(s[k]) || 0);
      const stop = Number(s.stop) > 0 ? `, 중단 ${n("stop")}` : "";
      const mode = p.mode === "file" ? undefined : ownLabel(IMPORT_MODE_TITLE, p.mode);
      return `새 고객 ${n("new")}, 고침 ${n("update")}${stop}${mode ? ` · ${mode}` : ""}`;
    }
    case "provision_update": {
      const s = obj(p.summary);
      const ch = obj(a.changes);
      const parts: string[] = [];
      if (swapOf(a)) parts.push(swapText(s));
      else if (ch.customerId) parts.push(`고객 → ${str(s.newCustomerName) || "-"}`);
      if (ch.handledBy) parts.push(`처리자 → ${shown(s.newHandlerName || obj(ch.handledBy).to)}`);
      // 요청한 사람이 '새 고객이 그 분기에 이미 생명사랑을 받음' 경고를 확인하고 보냈다.
      if (obj(p.confirm).lifeloveRepeat === true) parts.push("분기 생명사랑 중복 확인함");
      return parts.join(", ") || "-";
    }
    case "provision_delete":
      return "제공 내역 삭제";
    case "lifelove_add":
      return `${addedQuarter(a)} 생명사랑으로 표시${obj(p.confirm).lifeloveRepeat === true ? ", 분기 생명사랑 중복 확인함" : ""}`;
    case "lifelove_delete":
      return "생명사랑 표시 취소";
    default:
      return "-";
  }
}

/**
 * 승인하면 무엇이 되는지 한 줄씩. 승인 확인 창과 칸 풍선 도움말에 쓴다.
 * 고객 고치기(와 예전 앱 요청)는 바뀌는 칸 모두(전 → 후), 고객 추가는 적은 칸 모두, 엑셀 올리기는 고른 방식과 중단될 고객.
 */
export function approvalChanges(a: Approval): string[] {
  const p = obj(a.payload);
  if (a.type === "customer_add") {
    const c = obj(p.customer);
    return Object.keys(CUSTOMER_FIELD_LABEL)
      .filter((k) => str(c[k]) !== "")
      .map((k) => `${fieldLabel(k)}: ${fieldValue(k, c[k])}`);
  }
  if (a.type === "customer_bulk_upload") {
    const mode = ownLabel(IMPORT_MODE_TITLE, p.mode);
    const stop = Array.isArray(p.stop) ? p.stop.map((s) => nameBirth(obj(s).name, obj(s).birth)) : [];
    return [...(mode ? [`상태 처리: ${mode}`] : []), ...(stop.length ? [`중단될 고객 ${formatCount(stop.length)}명: ${stop.join(", ")}`] : [])];
  }
  if (a.type !== "customer_update" && !isLegacy(a)) return [];
  return changeLines(a);
}

/** 승인하면 무엇이 되는지 한 줄(승인 창). 지우는 요청은 무엇이 지워지고 남는지, 되돌릴 수 있는지까지 적는다. */
export function approvalEffect(a: Approval): string {
  const who = approvalWho(a).name;
  switch (a.type) {
    case "customer_delete":
      return `승인하면 ${who} 고객이 지워져요. \n고객 정보만 지워지고 제공·방문 기록은 남아요. 지운 고객은 되돌릴 수 없어요.`;
    case "product_delete":
      return `승인하면 ${josa(who, "이/가")} 상품 목록에서 지워져요. \n이미 남은 제공 기록은 그대로예요. 지운 상품은 되돌릴 수 없어요.`;
    case "provision_delete":
      return `승인하면 ${who} 고객의 제공 내역이 지워져요. 되돌릴 수 없어요. \n그날 이 고객의 다른 제공이 없으면 방문 기록도 함께 지워져요.`;
    case "lifelove_add":
      return `승인하면 ${who} 고객의 이 제공이 ${addedQuarter(a)} 생명사랑으로 들어가요. \n제공일시와 받은 것은 그대로예요.`;
    case "lifelove_delete":
      return "승인하면 생명사랑 표시만 떼고, 제공 내역은 그대로 남아요.";
    default:
      return "승인하면 바로 반영돼요.";
  }
}

/** 고객 칸의 값 하나를 화면 글로. 날짜와 전화번호는 다른 화면과 같은 모양으로. */
export function fieldValue(k: string, v: unknown): string {
  const s = str(v).trim();
  if (!s) return "비움";
  if (k === "birth") return formatDay(s);
  return k === "phonePrimary" || k === "phoneSecondary" ? formatPhone(s) : s;
}

export const isBulk = (a: Approval) => a.type === "customer_bulk_upload";
export const bulkOf = (a: Approval) => obj(a.payload) as BulkRequest;
/** 생명사랑 표시 요청이 들어갈 분기: 요청한 날이 아니라 제공한 날로 정한다. */
export const addedQuarter = (a: Approval) => quarterText(quarterOf(str(obj(obj(a.payload).summary).providedAt)));
const isProvision = (a: Approval) => ["provision_update", "provision_delete", "lifelove_add", "lifelove_delete"].includes(a.type);

/** 승인 표와 판의 '대상': 이름(굵게)과 덧붙이는 말. */
export function approvalWho(a: Approval): { name: string; meta: string } {
  if (isLegacy(a)) return { name: legacyTarget(a), meta: "" };
  const p = obj(a.payload);
  const birth = (v: unknown) => (str(v) ? formatDay(str(v)) : "");
  if (a.type === "customer_add") {
    const c = obj(p.customer);
    return { name: str(c.name) || "이름 없음", meta: birth(c.birth) };
  }
  if (a.type === "customer_update" || a.type === "customer_delete") {
    if (a.target) return { name: a.target.name, meta: birth(a.target.birth) };
    // 담당자가 지금 볼 수 없는 고객은 지워진 것이 아니다(approvalTarget과 같게).
    const [state, unnamed] = a.targetHidden ? ["지금 볼 수 없음", "지금 볼 수 없는 고객"] : ["지워짐", "지워진 고객"];
    return p.name ? { name: str(p.name), meta: [birth(p.birth), state].filter(Boolean).join(" · ") } : { name: unnamed, meta: "" };
  }
  if (isBulk(a)) {
    const b = bulkOf(a);
    const rows = `${formatCount(Number(b.rowCount) || 0)}명`;
    return b.fileName ? { name: b.fileName, meta: rows } : { name: `명단 ${rows}`, meta: "" };
  }
  if (a.type === "product_delete") {
    const price = Number(p.price);
    return { name: str(p.name) || "-", meta: [str(p.category), p.price != null && Number.isFinite(price) ? `${formatPoints(price)}점` : ""].filter(Boolean).join(" · ") };
  }
  if (isProvision(a)) {
    const s = obj(p.summary);
    return { name: str(s.customerName) || "-", meta: str(s.providedAt) ? `${shortWhen(str(s.providedAt))} 제공` : "" };
  }
  return { name: approvalTarget(a), meta: "" };
}

/** 창 제목·단추 이름에 쓰는 이름: "고객 수정(한여름)". */
export const approvalName = (a: Approval) => `${approvalTypeLabel(a.type)}(${approvalWho(a).name})`;

/** 받은 것 한 줄: "쌀 10kg 외 1개". */
export function itemsBrief(items: readonly { name: string }[]): string {
  return items.length > 1 ? `${items[0]!.name} 외 ${formatCount(items.length - 1)}개` : (items[0]?.name ?? "품목 없음");
}

/** 두 제공의 고객을 맞바꾸는 요청(#21)의 상대 제공. 그런 요청이 아니면 null. */
export function swapOf(a: Approval): { providedAt: string; total: number; items: { name: string }[] } | null {
  const s = a.type === "provision_update" ? obj(obj(a.payload).swap) : {};
  if (!str(s.providedAt)) return null;
  return { providedAt: str(s.providedAt), total: Number(s.total) || 0, items: Array.isArray(s.items) ? s.items.map((i) => ({ name: str(obj(i).name) })) : [] };
}
/** 맞바꾸기 요청 한마디: "고객 맞바꾸기 가나다 ↔ 라마바". */
export const swapText = (summary: Record<string, unknown>) => `고객 맞바꾸기 ${str(summary.customerName) || "-"} ↔ ${str(summary.newCustomerName) || "-"}`;
/** 맞바꾸기 요청 표의 둘째 줄 이름: 상대 제공의 고객. */
export const SWAP_OTHER = "맞바꿀 제공의 고객";

/** 고치기 요청의 바뀌는 칸(칸 · 지금 값 · 요청한 값). */
export function approvalDiff(a: Approval): { key: string; label: string; from: string; to: string }[] {
  const ch = obj(a.changes);
  if (a.type === "provision_update") {
    const s = obj(obj(a.payload).summary);
    return [
      ...(ch.customerId ? [{ key: "customerId", label: "고객", from: str(s.customerName) || "-", to: str(s.newCustomerName) || "-" }] : []),
      ...(swapOf(a) ? [{ key: "swap", label: SWAP_OTHER, from: str(s.newCustomerName) || "-", to: str(s.customerName) || "-" }] : []),
      ...(ch.handledBy ? [{ key: "handledBy", label: "처리자", from: str(s.handlerName) || str(obj(ch.handledBy).from) || "없음", to: str(s.newHandlerName) || str(obj(ch.handledBy).to) }] : []),
    ];
  }
  return Object.entries(ch).map(([k, c]) => ({ key: k, label: fieldLabel(k), from: fieldValue(k, obj(c).from), to: fieldValue(k, obj(c).to) }));
}

/** 승인 표의 '내용': 바뀌는 것 요약과 둘째 줄의 꼬리말. */
export function approvalBrief(a: Approval): { text: string; sub: string } {
  if (isLegacy(a)) return { text: legacySummary(a), sub: "" };
  const p = obj(a.payload);
  const sub: string[] = [];
  let text = approvalSummary(a);
  if (a.type === "customer_add") {
    const c = obj(p.customer);
    text = ["새 고객", str(c.region1), str(c.status), str(c.userType), str(c.category)].filter(Boolean).join(" · ");
    const at = a.batch?.findIndex((b) => b.id === a.id) ?? -1;
    if (at >= 0) sub.push(`함께 보낸 ${formatCount(a.batch!.length)}명 중 ${formatCount(at + 1)}`);
  } else if (a.type === "customer_update" || a.type === "provision_update") {
    const swap = swapOf(a);
    const diff = approvalDiff(a).filter((d) => !swap || d.key === "handledBy");
    text = [...(swap ? [swapText(obj(p.summary))] : []), ...diff.map((d) => `${d.label} ${d.from} → ${d.to}`)].join(" · ") || "-";
    if (a.savedNote !== undefined) sub.push("같이 고친 비고는 바로 저장됨");
    if (obj(p.confirm).lifeloveRepeat === true) sub.push("분기 생명사랑 중복 확인함");
  } else if (a.type === "customer_delete") text = "고객 지우기";
  else if (a.type === "product_delete") text = "상품 지우기";
  else if (a.type === "lifelove_add") {
    text = `${addedQuarter(a)} 생명사랑으로 표시`;
    if (obj(p.confirm).lifeloveRepeat === true) sub.push("분기 생명사랑 중복 확인함");
  } else if (a.type === "lifelove_delete") text = "생명사랑 표시만 떼기";
  else if (a.type === "provision_delete") text = a.provision ? `${itemsBrief(a.provision.items)} · ${formatPoints(Number(a.provision.total))}점` : "제공 내역 지우기";
  else if (isBulk(a)) {
    const { summary: s, mode } = bulkOf(a);
    const title = mode && mode !== "file" ? ` · ${IMPORT_MODE_SHORT[mode]}` : "";
    text = `새 ${formatCount(Number(s?.new) || 0)}명 · 고칠 ${formatCount(Number(s?.update) || 0)}명${title}`;
    if (Number(s?.stop) > 0) sub.push(`명단에 없는 지원 고객 ${formatCount(Number(s!.stop))}명 중단`);
  }
  if (a.fromDevice) sub.push(`${a.fromDevice}에서`);
  return { text, sub: sub.join(" · ") };
}
const IMPORT_MODE_SHORT = { file: "", "all-support": "상태: 모두 지원으로", "all-support-stop-others": "상태: 모두 지원으로" } as const;

/** 고객 등록 요청에 적은 칸 모두(빈 칸은 비고만 '없음'으로). */
export function customerAddRows(a: Approval): { label: string; value: string }[] {
  const c = obj(obj(a.payload).customer);
  const join = (...keys: string[]) => keys.map((k) => (str(c[k]).trim() ? fieldValue(k, c[k]) : "")).filter(Boolean).join(" · ");
  return [
    { label: "이름", value: join("name") },
    { label: "생년월일 · 성별", value: join("birth", "gender") },
    { label: "상태", value: join("status") },
    { label: "행정구역 · 주소", value: join("region1", "address") },
    { label: "전화번호", value: join("phonePrimary", "phoneSecondary") },
    { label: "이용자구분 · 분류", value: join("userType", "category") },
    { label: "비고", value: join("note") },
  ];
}

/** 승인하면 생길(바뀔) 고객의 이름·생년월일. 같은 고객 재확인에 쓴다. */
export function approvalResultPerson(a: Approval): string {
  const p = obj(a.payload);
  if (a.type === "customer_add") {
    const c = obj(p.customer);
    return nameBirth(c.name, c.birth);
  }
  if (a.type === "customer_update") {
    const ch = a.changes ?? {};
    return nameBirth("name" in ch ? ch.name!.to : a.target?.name, "birth" in ch ? ch.birth!.to : a.target?.birth);
  }
  return approvalTarget(a);
}

/** 예전 앱에서 옮기면서 닫은 요청. 취소로 남지만 요청한 사람이 취소한 것이 아니고, 까닭이 note에 있다. */
export const closedByMove = (a: Approval) => a.status === "cancelled" && !a.decidedBy && !!a.note;

export const APPROVAL_STATUS_LABEL = { pending: "대기", approved: "승인", rejected: "거부", cancelled: "취소" } as const;

const roleName = (v: unknown) => ownLabel(ROLE_LABEL, v) ?? str(v);
const statusName = (v: unknown) => ownLabel(USER_STATUS_LABEL, v) ?? str(v);
const pair = (v: unknown): [unknown, unknown] | null => (Array.isArray(v) && v.length === 2 ? [v[0], v[1]] : null);

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${formatCount(Math.max(1, Math.round(n / 1024)))}KB`;
  return `${formatCount(Math.round((n / 1024 / 1024) * 10) / 10)}MB`;
}

export const RECORD_LABEL: Record<keyof RecordCounts, string> = {
  provisions: "물품 제공 내역",
  visits: "방문 기록",
  approvals: "처리된 승인 요청",
  auditLogs: "감사 기록",
  loginEvents: "접속 기록",
  notifications: "확인한 알림",
  deletedRequests: "삭제 요청 기록",
};

/** 기록 건수의 합. 감사 기록·알림에는 고객 수나 기기 번호도 함께 있으므로 기록 칸만 더한다. */
export const sumCounts = (c: Partial<Record<keyof RecordCounts, unknown>>) => (Object.keys(RECORD_LABEL) as (keyof RecordCounts)[]).reduce((s, k) => s + (Number(c[k]) || 0), 0);

const PRODUCT_FIELD_LABEL: Record<string, string> = { name: "이름", category: "분류", price: "점수", barcode: "바코드" };

/** 감사 기록에 적힌 '누가 쓰는 PC'. 그때의 이름이다. 예전 종류의 기록이면 빈 글자. */
function pcUsers(d: Record<string, unknown>): string {
  if (d.kind !== "shared" && d.kind !== "managers") return "";
  return usersOf({ kind: d.kind, managers: (Array.isArray(d.managers) ? d.managers : []).map((name) => ({ name: str(name) })) });
}

/** 감사 기록에서 한 일의 자세한 것. 짧게, 알 수 있는 것만. */
export function auditDetail(l: AuditLog): string {
  const d = l.data ?? {};
  switch (l.type) {
    case "user_approved":
      return `역할: ${roleName(d.role)}`;
    case "user_updated": {
      const parts: string[] = [];
      const role = pair(d.role);
      const status = pair(d.status);
      if (role && role[0] !== role[1]) parts.push(`역할 ${roleName(role[0])} → ${roleName(role[1])}`);
      if (status && status[0] !== status[1]) parts.push(`${statusName(status[0])} → ${statusName(status[1])}`);
      return parts.join(", ");
    }
    case "device_revoked":
      return d.by === "self" ? "본인이 해제" : "책임자가 해제";
    case "device_invite_created":
      return [d.reregister ? "다시 등록" : "", pcUsers(d)].filter(Boolean).join(" · ");
    case "device_registered":
      return pcUsers(d);
    case "device_access_changed":
      return `${pcUsers(obj(d.from))} → ${pcUsers(obj(d.to))}`;
    case "user_renamed":
    case "device_renamed":
    case "backup_time_changed":
      return `${shown(d.from)} → ${shown(d.to)}`;
    case "user_created_main_pc":
      return `역할: ${roleName(d.role)}`;
    case "account_shared":
      return d.shared ? "공용 계정으로 정함" : "공용 계정 해제";
    case "pin_failed":
      return `${formatCount(Number(d.failed) || 0)}번째${d.during === "change" ? " · PIN 바꾸다가" : ""}`;
    case "approval_requested":
    case "approval_approved":
    case "approval_rejected":
    case "approval_cancelled":
      return `${approvalTypeLabel(str(d.type))} · 요청 ${str(d.approvalId)}번`;
    case "provision_update":
      return d.swappedProvisionId !== undefined ? "다른 제공과 고객 맞바꾸기" : "";
    case "lifelove_add":
      return [quarterText(str(d.quarter)), d.lifeloveRepeat === true ? "분기 중복 확인함" : ""].filter(Boolean).join(" · ");
    case "provision_note_changed":
    case "customer_note_changed":
      return `${shown(d.from)} → ${shown(d.to)}`;
    case "customer_update":
      return Array.isArray(d.fields) ? d.fields.map((f) => fieldLabel(str(f))).join(", ") : "";
    case "customer_import":
      return `새 고객 ${formatCount(Number(d.created) || 0)}, 고침 ${formatCount(Number(d.updated) || 0)}${Number(d.stopped) ? `, 중단 ${formatCount(Number(d.stopped))}` : ""}`;
    case "customer_export":
      return `${formatCount(Number(d.count) || 0)}명`;
    case "provision_export":
    case "visit_export":
    case "lifelove_export":
    case "visit_backup":
      return [
        d.quarter ? quarterText(str(d.quarter)) : `${formatDay(str(d.from))} ~ ${formatDay(str(d.to))}`,
        `${formatCount(Number(d.count) || 0)}${l.type === "visit_export" ? "명" : "건"}`,
      ].join(" · ");
    case "product_updated":
      return (Array.isArray(d.fields) ? d.fields : [])
        .map((f) => `${ownLabel(PRODUCT_FIELD_LABEL, f) ?? str(f)} ${shown(obj(d.before)[str(f)])} → ${shown(obj(d.after)[str(f)])}`)
        .join(", ");
    case "category_merged":
    case "category_renamed": {
      const from = (Array.isArray(d.from) ? d.from : []).map((f) => str(obj(f).category)).filter((c) => c !== d.to);
      return `${from.join(", ")} → ${str(d.to)} · 상품 ${formatCount(Number(d.products) || 0)}개`;
    }
    case "product_deleted":
      return str(d.name);
    case "records_purged":
      return `${formatDay(str(d.cutoff))} 이전 ${formatCount(sumCounts(d))}건${Number(d.customers) ? `, 고객 ${formatCount(Number(d.customers))}명` : ""}`;
    case "customers_purged":
      return `${formatDay(str(d.cutoff))} 기준 ${formatCount(Number(d.count) || 0)}명`;
    case "backup_exported":
      return typeof d.size === "number" ? formatBytes(d.size) : "";
    case "db_restored":
      return `PC ${formatCount(Number(d.devices) || 0)}대 중지`;
    default:
      return "";
  }
}

/** 감사 기록의 '종류' 꼬리표. */
export const auditGroupLabel = (g: AuditLog["group"]) => (g === null ? "그 밖" : AUDIT_GROUP_LABEL[g]);

/** 감사 기록의 '대상': 계정, 요청(유형 · 이름), 고객·상품·제공의 지금 이름. */
export function auditTarget(l: AuditLog): string {
  const d = l.data ?? {};
  if (l.group === "approvals") return [approvalTypeLabel(str(d.type)), l.subject].filter(Boolean).join(" · ");
  if (l.subject) return l.subject;
  if (l.target) return l.target.name ?? l.target.login ?? "-";
  if (l.group === "customers" && d.customerId !== undefined) return "지워진 고객";
  if (l.group === "provisions" && (d.provisionId ?? d.provision_id) !== undefined) return "지워진 제공 내역";
  if (l.group === "products" && d.product_id !== undefined) return "지워진 상품";
  return "-";
}

/** 감사 기록의 '내용': 한 일과 자세한 것, 어느 PC에서 했는지. */
export function auditContent(l: AuditLog): string {
  const d = l.data ?? {};
  const what = l.group === "legacy" ? auditTypeLabel(l.type).replace(/^예전 앱: /, "") : auditTypeLabel(l.type);
  const detail = l.group === "approvals" ? `요청 ${str(d.approvalId)}번` : l.type === "product_deleted" ? "" : auditDetail(l);
  const at = l.via && l.type !== "pin_login" ? `${l.via}에서` : "";
  return [what, l.device ?? "", detail, at].filter(Boolean).join(" · ");
}

/** 자동 백업 실패 이유별 안내(다음에 할 일까지). */
const BACKUP_FAIL_TEXT: Record<string, string> = {
  folder_missing: "백업 폴더를 찾지 못했어요. 외장 디스크가 꽂혀 있는지 확인하세요.",
  dump_unavailable: "메인 PC에서 pg_dump를 찾지 못했어요. 설정 파일의 PG_DUMP_BIN을 확인하세요.",
  dump_failed: "DB를 내보내지 못했어요. 메인 PC에서 pos backup으로 다시 해 보고 메시지를 확인하세요.",
  write_failed: "파일을 쓰지 못했어요. 백업 디스크의 남은 공간을 확인하세요.",
  verify_failed: "다 쓴 파일을 다시 읽어 확인하지 못했어요. 백업 디스크를 점검하세요.",
  timed_out: "백업이 정해진 시간 안에 끝나지 않아 그만뒀어요. 메인 PC에서 pos backup으로 다시 해 보세요.",
};
export const backupFailText = (reason: string) => ownLabel(BACKUP_FAIL_TEXT, reason) ?? "메인 PC에서 pos backup으로 다시 해 보세요.";

/** "오늘 17:10", "어제 17:10", 그 밖은 "12. 15. 17:10". */
function dayTime(iso: string, today: string): string {
  const day = todayKst(new Date(iso));
  const name = day === today ? "오늘" : day === addDays(today, -1) ? "어제" : day === addDays(today, 1) ? "내일" : "";
  return name ? `${name} ${formatDateTime(iso).slice(-5)}` : shortWhen(iso, today);
}

/** 마지막 자동 백업 한 줄. 오늘 화면과 데이터 관리에 같은 글로 보인다(#106). */
export function autoBackupText(b: AutoBackup, today = todayKst()): string {
  switch (b.state) {
    case "off":
      return "메인 PC에 자동 백업이 설정되어 있지 않아요.";
    case "running":
      return "자동 백업을 하고 있어요. 메인 PC를 끄지 마세요.";
    case "missed":
      return `${dayTime(b.missed!, today)}에 백업하지 못했어요. ${b.last ? `마지막 자동 백업은 ${dayTime(b.last.at, today)}이에요.` : "지금까지 된 자동 백업이 없어요."}`;
    case "failed":
      return `${dayTime(b.fail!.at, today)} 자동 백업이 실패했어요. ${backupFailText(b.fail!.reason ?? "").replace(/\. /, ".\n")}`;
    case "ok":
      return ["마지막 자동 백업", dayTime(b.last!.at, today), b.last!.size === null ? "" : formatBytes(b.last!.size).replace(/(KB|MB)$/, " $1")].filter(Boolean).join(" · ");
    default:
      return "자동 백업 기록이 아직 없어요.";
  }
}

/** 시각을 바꾼 뒤의 알림. next는 다음에 백업할 때, 없으면 지금 밀린 것이 있어 곧 한다. */
export const backupTimeSaved = (at: string, next: string | null, today = todayKst()) =>
  `매일 ${at}에 백업해요. ${next ? `다음 자동 백업은 ${dayTime(next, today)}이에요.` : "오늘은 10분 안에 한 번 해요."}`;

export type AdminTab = "approvals" | "users" | "devices" | "alerts" | "data" | "audit";

const NOTIFICATION_LABEL: Record<string, string> = {
  pending_approval: "승인 요청",
  old_records: "3년 지난 기록",
  old_customers: "오래된 비활성 고객",
  idle_device: "오래 안 쓴 PC",
  backup_exported: "백업 파일 내보냄",
  backup_failed: "백업 실패",
  backup_prune_failed: "백업 정리",
  old_backups: "오래된 백업",
  update_available: "새 버전",
  update_failed: "업데이트 실패",
  db_restored: "백업 되살림",
  local_port_taken: "주소 겹침",
  pin_locked: "PIN 잠김",
  request_approved: "승인 소식",
  request_rejected: "거부 소식",
};
export const notificationLabel = (kind: string) => ownLabel(NOTIFICATION_LABEL, kind) ?? kind;

/** 알림 내용과 보러 갈 탭. 개인 정보(고객 이름 등)는 담지 않는다. */
export function notificationText(n: Pick<Notification, "kind" | "detail" | "who">): { text: string; tab: AdminTab | null } {
  const d = n.detail ?? {};
  const who = n.who || "어떤 직원";
  switch (n.kind) {
    case "pending_approval":
      return { text: `${approvalTypeLabel(str(d.type))} 승인 요청이 왔어요.`, tab: "approvals" };
    case "old_records": {
      // 3년 지난 기록과 오래된 비활성 고객을 한 알림으로(#45). 기록 없이 고객만 있을 수도 있다.
      const records = sumCounts(d);
      const customers = Number(d.customers) || 0;
      const what = [records > 0 || customers === 0 ? `이전 기록 ${formatCount(records)}건` : "", customers > 0 ? `오래된 비활성 고객 ${formatCount(customers)}명` : ""].filter(Boolean).join("과 ");
      return { text: `${formatDay(str(d.cutoff))} ${records > 0 || customers === 0 ? "" : "기준 "}${what}을 정리할 수 있어요.`, tab: "data" };
    }
    case "old_customers":
      return { text: `3년 넘게 오지 않은 비활성 고객 ${formatCount(Number(d.count) || 0)}명을 정리할 수 있어요.`, tab: "data" };
    case "pin_locked":
      // pc가 없는 것은 PC마다 잠그기 전의 알림.
      return {
        text: `${d.pc ? `${str(d.pc)}에서 ` : ""}${who}의 PIN이 5번 틀려 ${d.pc ? "그 PC에서만 " : ""}잠겼어요. ${
          Number(d.pcs) > 1 ? `지금 PC ${formatCount(Number(d.pcs))}대에서 잠겨 있어요. 본인이 아니면 임시 PIN을 새로 주세요.` : "본인이 맞으면 잠금을 풀거나 임시 PIN을 주세요."
        }`,
        tab: "users",
      };
    // 직원에게 간 소식(#47). 관리 탭에서는 「지울 기록」에만 보인다.
    case "request_approved":
      return { text: "직원이 보낸 요청이 승인됐다고 알렸어요.", tab: null };
    case "request_rejected":
      return { text: "직원이 보낸 요청이 거부됐다고 알렸어요.", tab: null };
    case "idle_device":
      return { text: `${josa(str(d.nodeName), "을/를")} 90일 넘게 쓰지 않았어요. 필요 없으면 삭제하세요.`, tab: "devices" };
    case "backup_exported":
      return { text: `${josa(who, "이/가")} 전체 백업 파일${typeof d.size === "number" ? `(${formatBytes(d.size)})` : ""}을 내려받았어요.`, tab: null };
    case "backup_failed": {
      const failures = Number(d.failures) || 1;
      const when = str(d.at) ? formatDateTime(str(d.at)) : "";
      const what = d.kind === "nightly" || !d.kind ? "자동 백업" : "백업";
      const more = failures > 1 ? ` 확인하지 않은 실패가 ${formatCount(failures)}번이에요.` : "";
      return { text: `${when ? `${when} ` : ""}${what}에 실패했어요. ${backupFailText(str(d.reason))}${more}`, tab: null };
    }
    case "backup_prune_failed":
      return {
        text: `백업은 됐지만, 오래된 자동 백업 파일 ${formatCount(Number(d.count) || 0)}개를 지우지 못했어요. 다음 백업 때 다시 해 봐요. 계속 남으면 메인 PC에서 직접 지우세요.`,
        tab: null,
      };
    case "old_backups":
      return {
        text: `백업 폴더에 3년 지난 백업 파일이 ${formatCount(Number(d.count) || 0)}개 있어요. 앱이 저절로 지우지 않으니, 필요 없으면 메인 PC에서 직접 지우세요.`,
        tab: null,
      };
    case "update_available":
      return {
        text: `새 버전 ${josa(str(d.version), "이/가")} 나왔어요(지금 ${str(d.current)}). 이 화면의 ‘프로그램 버전’에서 업데이트할 수 있어요.`,
        tab: null,
      };
    case "update_failed": {
      const when = str(d.at) ? `${formatDateTime(str(d.at))} ` : "";
      return { text: `${when}${str(d.from)} → ${str(d.to)} 업데이트가 끝나지 않았어요. 메인 PC의 FoodBankPOS\\logs 폴더에서 업데이트 기록을 확인하세요.`, tab: null };
    }
    case "db_restored":
      return {
        text: `백업을 되살려 메인 PC 말고 모든 PC를 중지했어요${Number(d.devices) ? `(${formatCount(Number(d.devices))}대)` : ""}. PC 탭에서 쓰는 PC를 재연결하고, 직원 탭에서 그만둔 사람을 다시 지워 주세요.`,
        tab: "devices",
      };
    case "local_port_taken":
      return { text: `메인 PC의 다른 프로그램이 앱과 같은 번호(${str(d.port)})를 쓰고 있어요. 메인 PC에서는 바탕화면의 FoodBank POS로만 열어 주세요.`, tab: null };
    default:
      return { text: "", tab: null };
  }
}

/** 마지막 업데이트 결과 한 줄. */
export function updateRunText(run: UpdateRun, current: string): string {
  const when = run.finishedAt ? `${formatDateTime(run.finishedAt)} ` : "";
  if (run.ok) return run.from !== run.to && current === run.to ? `${when}${run.from} → ${run.to} 업데이트를 마쳤어요.` : `${when}확인해 보니 업데이트할 새 버전이 없었어요.`;
  return `${when}${run.from} → ${run.to} 업데이트를 하지 못했어요${run.message ? `: ${run.message}` : "."} 지금 버전은 ${josa(current, "이에요/예요")}.`;
}

