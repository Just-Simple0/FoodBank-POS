import type { Approval } from "../../api/admin";
import { IMPORT_MODE_TITLE } from "../../api/customers";
import { formatCount, formatDateTime, formatDay, formatPhone, todayKst } from "../../lib/format";
import { formatPoints } from "../../lib/points";
import { addedQuarter, approvalChanges, approvalSummary, approvalTarget, approvalTypeLabel, closedByMove, SWAP_OTHER, swapOf, swapText } from "../admin/labels";
import { FIELD_LABEL, FIELDS } from "../customers/form";

/** 보낸 승인 요청의 글자들(내 요청 표와 오른쪽 판). 요청에 담긴 것만 쓴다. */

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const num = (v: unknown) => formatCount(Number(v) || 0);
/** 예전 앱에서 옮겨 온 요청(종류 legacy_…)은 담긴 모양이 달라 관리 화면의 글자를 그대로 쓴다. */
const isLegacy = (a: Approval) => a.type.startsWith("legacy_");

/** 시각을 짧게: 올해면 해를 뺀다("12. 18. 16:05"). */
export function shortWhen(iso: string | null | undefined): string {
  const full = formatDateTime(iso);
  const year = `${todayKst().slice(0, 4)}. `;
  return full.startsWith(year) ? full.slice(year.length) : full;
}

/** 유형 꼬리표 색: 등록·올리기 초록, 지우기·취소 빨강, 나머지 기본. */
export function requestTone(type: string): "green" | "red" | "neutral" {
  if (/_(add|upload)$/.test(type)) return "green";
  if (type.endsWith("_delete")) return "red";
  return "neutral";
}

/** 비고를 같이 고쳐 비고만 바로 저장된 요청인지(#34). */
export const noteWasSaved = (a: Approval) => obj(a.payload).noteSaved === true;

/** 고객·제공·상품 이름과 덧붙일 말. name이 null이면 지금 볼 수 없는 고객이다. */
export interface RequestTarget {
  name: string | null;
  meta: string;
}

export const HIDDEN_CUSTOMER = "지금 볼 수 없는 고객";

export function requestTarget(a: Approval): RequestTarget {
  if (isLegacy(a)) return { name: approvalTarget(a), meta: "" };
  const p = obj(a.payload);
  const day = (v: unknown) => (str(v) ? formatDay(str(v)) : "");
  switch (a.type) {
    case "customer_add": {
      const c = obj(p.customer);
      return { name: str(c.name) || "-", meta: day(c.birth) };
    }
    case "customer_update":
    case "customer_delete":
      if (a.target) return { name: a.target.name, meta: day(a.target.birth) };
      // 지원이 아니게 바뀌었거나 지워진 고객. 어느 쪽인지는 표에서 드러내지 않는다. 지우기 요청에는 요청할 때의 이름이 남아 있다.
      return str(p.name) ? { name: str(p.name), meta: [day(p.birth), "지금 볼 수 없음"].filter(Boolean).join(" · ") } : { name: null, meta: "" };
    case "customer_bulk_upload":
      return { name: str(p.fileName) || "고객 명단", meta: `${num(p.rowCount)}명` };
    case "product_delete":
      return { name: str(p.name) || "-", meta: [str(p.category), p.price !== undefined ? `${formatPoints(Number(p.price) || 0)}점` : ""].filter(Boolean).join(" · ") };
    case "provision_update":
    case "provision_delete":
    case "lifelove_add":
    case "lifelove_delete": {
      const s = obj(p.summary);
      return { name: str(s.customerName) || "-", meta: str(s.providedAt) ? `${shortWhen(str(s.providedAt))} 제공` : "" };
    }
    default:
      return { name: approvalTarget(a), meta: "" };
  }
}

/** 확인 창 제목과 단추 이름에 쓰는 한마디: 고객 수정(한여름). */
export const requestLabel = (a: Approval) => `${approvalTypeLabel(a.type)}(${requestTarget(a).name ?? HIDDEN_CUSTOMER})`;

/** 고객 칸의 값을 읽는 모양으로. 비었으면 빈 글자. */
export function customerValue(key: string, v: unknown): string {
  const s = str(v);
  if (!s) return "";
  if (key === "birth") return formatDay(s);
  return key === "phonePrimary" || key === "phoneSecondary" ? formatPhone(s) : s;
}
const fieldLabel = (k: string) => (Object.prototype.hasOwnProperty.call(FIELD_LABEL, k) ? FIELD_LABEL[k as keyof typeof FIELD_LABEL] : k);

/** 한 줄: [칸, 지금 값, 요청한 값]. 값이 비었으면 빈 글자(화면이 '없음'으로 보인다). */
export type ChangeRow = readonly [label: string, from: string, to: string];

/** 고치기 요청이 바꾸는 칸. */
export function changeRows(a: Approval): ChangeRow[] {
  const changes = obj(a.changes);
  if (a.type === "customer_update")
    return Object.entries(changes)
      .sort(([x], [y]) => FIELDS.indexOf(x as never) - FIELDS.indexOf(y as never))
      .map(([k, c]) => [fieldLabel(k), customerValue(k, obj(c).from), customerValue(k, obj(c).to)]);
  if (a.type === "provision_update") {
    const s = obj(obj(a.payload).summary);
    const rows: ChangeRow[] = [];
    if (changes.customerId) rows.push(["고객", str(s.customerName), str(s.newCustomerName)]);
    if (swapOf(a)) rows.push([SWAP_OTHER, str(s.newCustomerName), str(s.customerName)]);
    if (changes.handledBy) rows.push(["처리자", str(s.handlerName) || str(obj(changes.handledBy).from), str(s.newHandlerName) || str(obj(changes.handledBy).to)]);
    return rows;
  }
  return [];
}

/** 새 고객으로 적은 칸 모두. */
export function addedRows(a: Approval): (readonly [string, string])[] {
  const c = obj(obj(a.payload).customer);
  const v = (k: string) => customerValue(k, c[k]);
  const join = (...xs: string[]) => xs.filter(Boolean).join(" · ");
  return [
    ["이름", v("name")],
    ["생년월일 · 성별", join(v("birth"), v("gender"))],
    ["상태", v("status")],
    ["행정구역", v("region1")],
    ["주소", v("address")],
    ["전화번호", join(v("phonePrimary"), v("phoneSecondary"))],
    ["이용자구분 · 분류", join(v("userType"), v("category"))],
    ["비고", v("note")],
  ];
}

const STOP_MODE = "all-support-stop-others";

/** 엑셀 올리기 요청의 숫자와 고른 상태 처리 방식. */
export function uploadRows(a: Approval): (readonly [string, string])[] {
  const p = obj(a.payload);
  const s = obj(p.summary);
  const mode = str(p.mode);
  return [
    ["새 고객", `${num(s.new)}명`],
    ["고칠 고객", `${num(s.update)}명`],
    ["상태 처리", (IMPORT_MODE_TITLE as Record<string, string>)[mode] ?? mode],
    ...(mode === STOP_MODE || Number(s.stop) > 0 ? [["중단될 고객", `${num(s.stop)}명`] as const] : []),
  ];
}

/** 지우기와 생명사랑 표시 요청이 무엇을 해 달라는지 한 줄. */
export function askedText(a: Approval): string | null {
  switch (a.type) {
    case "customer_delete":
      return "이 고객을 지워 달라고 했어요. 지난 제공·방문 기록은 남아요.";
    case "product_delete": {
      const barcode = str(obj(a.payload).barcode);
      return `이 상품을 지워 달라고 했어요.${barcode ? ` 바코드 ${barcode}` : ""}`;
    }
    case "provision_delete":
      return "이 제공 내역을 지워 달라고 했어요.";
    case "lifelove_add":
      return `빠뜨린 생명사랑 표시를 붙여 달라고 했어요. ${addedQuarter(a)}로 들어가요.${obj(obj(a.payload).confirm).lifeloveRepeat === true ? " 그 분기에 이미 받은 것을 확인하고 보냈어요." : ""}`;
    case "lifelove_delete":
      return "제공 내역은 두고 생명사랑 표시만 떼 달라고 했어요.";
    default:
      return null;
  }
}

/** 모르는 종류(예전 앱에서 옮겨 온 요청 등)는 관리 화면이 읽는 대로 한 줄씩. */
export function otherLines(a: Approval): string[] {
  const lines = approvalChanges(a);
  return lines.length ? lines : [approvalSummary(a)];
}

/** 표의 '내용' 칸: 한 줄과 꼬리말. */
export function requestSummary(a: Approval): { text: string; sub?: string } {
  const p = obj(a.payload);
  switch (a.type) {
    case "customer_add": {
      const c = obj(p.customer);
      return { text: ["새 고객", str(c.status), str(c.region1)].filter(Boolean).join(" · ") };
    }
    case "customer_update":
    case "provision_update": {
      const rows = changeRows(a);
      if (swapOf(a)) return { text: swapText(obj(p.summary)), sub: rows.length > 2 ? "처리자도 바꿈" : undefined };
      const [label, from, to] = rows[0] ?? ["", "", ""];
      const text = rows.length ? `${label} ${from || "없음"} → ${to || "없음"}${rows.length > 1 ? ` 외 ${rows.length - 1}칸` : ""}` : "-";
      return { text, sub: noteWasSaved(a) ? "비고는 바로 저장" : undefined };
    }
    case "customer_delete":
      return { text: "고객 지우기" };
    case "product_delete":
      return { text: "상품 지우기", sub: str(p.barcode) ? `바코드 ${str(p.barcode)}` : undefined };
    case "provision_delete":
      return { text: "제공 내역 지우기" };
    case "lifelove_add":
      return { text: `${addedQuarter(a)} 생명사랑으로 표시` };
    case "lifelove_delete":
      return { text: "생명사랑 표시만 떼기" };
    case "customer_bulk_upload": {
      const s = obj(p.summary);
      const mode = str(p.mode);
      const text = mode === STOP_MODE ? `모두 지원으로 · 명단에 없는 지원 고객 ${num(s.stop)}명 중단` : ((IMPORT_MODE_TITLE as Record<string, string>)[mode] ?? "고객 엑셀 올리기");
      return { text, sub: `새 고객 ${num(s.new)}명 · 고칠 고객 ${num(s.update)}명` };
    }
    default:
      return { text: approvalSummary(a) };
  }
}

/** 처리한 사람 · 시각. 스스로 취소했으면 '내가 취소 · 시각'. */
export function decidedText(a: Approval, when: (iso: string | null) => string = shortWhen): string {
  const who = closedByMove(a) ? "옮기면서 닫음" : a.status === "cancelled" ? "내가 취소" : (a.decidedByName ?? a.decidedBy ?? "-");
  return `${who} · ${when(a.decidedAt)}`;
}
