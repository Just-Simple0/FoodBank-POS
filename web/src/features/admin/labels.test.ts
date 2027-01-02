import { describe, expect, it } from "vitest";
import type { Approval, AuditLog, Notification } from "../../api/admin";
import type { AutoBackup } from "../../api/dashboard";
import type { ProvisionRow } from "../../api/stats";
import { firstBackupPreset, lastYearRange, provisionBackupSheet, visitBackupSheet } from "./backupSheets";
import { approvalBrief, approvalChanges, approvalDiff, approvalEffect, approvalName, approvalSummary, approvalTarget, approvalTone, approvalTypeLabel, approvalWho, auditContent, auditDetail, auditGroupLabel, auditTarget, auditTypeLabel, autoBackupText, backupTimeSaved, formatBytes, notificationLabel, notificationText, shortWhen, swapOf, updateRunText } from "./labels";
import { visitRange } from "../stats/periods";
import { askedText, changeRows, requestSummary, requestTarget, requestTone } from "../me/requestText";

// 모두 지어낸 가짜 데이터.

const approval = (over: Partial<Approval>): Approval => ({
  id: 1,
  type: "customer_add",
  targetId: null,
  payload: null,
  changes: null,
  status: "pending",
  requestedBy: "lee.staff@example.com",
  requestedByName: "이사무",
  requestedAt: "2026-12-16T01:00:00.000Z",
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  note: null,
  result: null,
  ...over,
});

describe("승인 요청 대상·내용", () => {
  it("고객 등록은 요청에 담긴 이름·생년월일", () => {
    const a = approval({ payload: { customer: { name: "박구름", birth: "1948-03-12", status: "지원" }, allowDuplicate: false } });
    expect(approvalTarget(a)).toBe("박구름 (1948. 3. 12.)");
    expect(approvalSummary(a)).toBe("새 고객 · 지원");
  });

  it("고객 수정은 지금 고객 이름과 바뀌는 칸(다섯 개까지)", () => {
    const changes = Object.fromEntries(
      ["name", "address", "phonePrimary", "note", "region1", "category"].map((k) => [k, { from: "x", to: k === "note" ? "" : `새 ${k}` }]),
    );
    const a = approval({ type: "customer_update", targetId: 3, payload: { version: "1" }, changes, target: { name: "김하늘", birth: null } });
    expect(approvalTarget(a)).toBe("김하늘");
    expect(approvalSummary(a)).toBe("이름 → 새 name, 주소 → 새 address, 전화번호 → 새 phonePrimary, 비고 → (비움), 행정구역 → 새 region1 외 1개");
  });

  it("이미 지워진 고객은 그렇게 알린다", () => {
    expect(approvalTarget(approval({ type: "customer_delete", targetId: 3, payload: { name: "김하늘", birth: "1950-01-02" }, target: null }))).toBe(
      "김하늘 (1950. 1. 2.) · 지워짐",
    );
    expect(approvalTarget(approval({ type: "customer_update", targetId: 3, payload: {}, target: null }))).toBe("지워진 고객");
    // 담당자가 지금 볼 수 없는 고객(비지원): 지워졌다고 하지 않고, 지우기 요청은 요청할 때의 이름만
    expect(approvalTarget(approval({ type: "customer_update", targetId: 3, payload: {}, target: null, targetHidden: true }))).toBe("지금 볼 수 없는 고객");
    expect(
      approvalTarget(approval({ type: "customer_delete", targetId: 3, payload: { name: "김하늘", birth: null }, target: null, targetHidden: true })),
    ).toBe("김하늘 · 지금 볼 수 없음");
  });

  it("엑셀 올리기는 줄 수와 요약", () => {
    const a = approval({ type: "customer_bulk_upload", payload: { rowCount: 12, mode: "file", summary: { total: 12, new: 3, update: 4, same: 5, error: 0, stop: 2 } } });
    expect(approvalTarget(a)).toBe("12줄");
    expect(approvalSummary(a)).toBe("새 고객 3, 고침 4, 중단 2");
  });

  it("고객 추가 요청의 상태·구분·분류와, 엑셀 올리기의 방식·중단될 고객이 보인다(#35)", () => {
    const add = approval({ payload: { customer: { name: "박구름", birth: "1950-07-01", gender: null, status: "중단", userType: "차상위계층", category: "독거어르신", note: "" } } });
    expect(approvalSummary(add)).toBe("새 고객 · 중단 · 차상위계층 · 독거어르신");
    expect(approvalChanges(add)).toEqual(["이름: 박구름", "생년월일: 1950. 7. 1.", "상태: 중단", "이용자구분: 차상위계층", "이용자분류: 독거어르신"]);
    const bulk = approval({
      type: "customer_bulk_upload",
      payload: {
        rowCount: 1,
        mode: "all-support-stop-others",
        summary: { total: 1, new: 0, update: 1, same: 0, error: 0, stop: 2 },
        stop: [{ id: 1, name: "문이슬", birth: "1949-10-21" }, { id: 2, name: "이바다", birth: null }],
      },
    });
    expect(approvalSummary(bulk)).toBe("새 고객 0, 고침 1, 중단 2 · 모두 지원으로, 명단에 없는 지원 고객은 중단");
    expect(approvalChanges(bulk)).toEqual(["상태 처리: 모두 지원으로, 명단에 없는 지원 고객은 중단", "중단될 고객 2명: 문이슬 (1949. 10. 21.), 이바다"]);
  });

  it("상품 삭제 요청은 요청할 때의 상품 이름·분류와 점수·바코드", () => {
    const a = approval({ type: "product_delete", targetId: 3, payload: { version: "v1", name: "두유", category: "음료", price: 1.5, barcode: "8801234567893" } });
    expect(approvalTypeLabel(a.type)).toBe("상품 삭제");
    expect(approvalTarget(a)).toBe("두유 · 음료");
    expect(approvalSummary(a)).toBe("1.5점 · 바코드 8801234567893");
    expect(approvalSummary({ ...a, payload: { name: "두유", category: "", price: 2, barcode: null } })).toBe("2점");
    expect(approvalTarget({ ...a, payload: { name: "두유", category: "", price: 2, barcode: null } })).toBe("두유");
  });

  it("제공 내역 수정은 고객·제공 시각과 바뀌는 것", () => {
    const a = approval({
      type: "provision_update",
      targetId: 7,
      payload: { version: 2, summary: { customerName: "김하늘", providedAt: "2026-12-16T01:05:00.000Z", newCustomerName: "박구름" } },
      changes: { customerId: { from: 3, to: 4 }, handledBy: { from: "a", to: "kim.manager@example.com" } },
    });
    expect(approvalTarget(a)).toMatch(/^김하늘 · 2026\. 12\. 16\. 10:05$/);
    expect(approvalSummary(a)).toBe("고객 → 박구름, 처리자 → kim.manager@example.com");
    // 요청할 때 함께 온 이름이 있으면 이름으로
    const named = { ...a, payload: { ...a.payload, summary: { customerName: "김하늘", newCustomerName: "박구름", handlerName: "이수아", newHandlerName: "김관리" } } };
    expect(approvalSummary(named)).toBe("고객 → 박구름, 처리자 → 김관리");
    expect(approvalDiff(named).find((d) => d.key === "handledBy")).toMatchObject({ from: "이수아", to: "김관리" });
    // 새 고객의 분기 생명사랑 중복을 확인하고 보낸 요청은 그렇게 보인다
    const confirmed = { ...a, payload: { ...a.payload, confirm: { lifeloveRepeat: true } }, changes: { customerId: { from: 3, to: 4 } } };
    expect(approvalSummary(confirmed)).toBe("고객 → 박구름, 분기 생명사랑 중복 확인함");
  });

  it("생명사랑 표시 요청은 제공한 날의 분기로 들어간다고 알린다(#110)", () => {
    // 한국 시간으로 12월 31일 23:30
    const a = approval({ type: "lifelove_add", targetId: 7, payload: { version: 0, summary: { customerName: "김하늘", providedAt: "2026-12-31T14:30:00.000Z" } } });
    expect([approvalTypeLabel(a.type), approvalTone(a.type)]).toEqual(["생명사랑 표시", "green"]);
    expect(approvalTarget(a)).toBe("김하늘 · 2026. 12. 31. 23:30");
    expect(approvalWho(a).name).toBe("김하늘");
    expect(approvalSummary(a)).toBe("2026년 4분기 생명사랑으로 표시");
    expect(approvalBrief(a)).toEqual({ text: "2026년 4분기 생명사랑으로 표시", sub: "" });
    expect(approvalEffect(a)).toMatch(/^승인하면 김하늘 고객의 이 제공이 2026년 4분기 생명사랑으로 들어가요\./);
    expect(requestTone(a.type)).toBe("green");
    expect(requestTarget(a).name).toBe("김하늘");
    expect(requestSummary(a).text).toBe("2026년 4분기 생명사랑으로 표시");
    expect(askedText(a)).toBe("빠뜨린 생명사랑 표시를 붙여 달라고 했어요. 2026년 4분기로 들어가요.");
    const confirmed = { ...a, payload: { ...a.payload, confirm: { lifeloveRepeat: true } } };
    expect(approvalBrief(confirmed).sub).toBe("분기 생명사랑 중복 확인함");
    expect(askedText(confirmed)).toMatch(/이미 받은 것을 확인하고 보냈어요\.$/);
  });

  it("두 제공의 고객을 맞바꾸는 요청은 두 고객을 함께 보인다(#21)", () => {
    const a = approval({
      type: "provision_update",
      targetId: 7,
      payload: {
        version: 2,
        summary: { customerName: "김하늘", providedAt: "2026-12-16T01:05:00.000Z", newCustomerName: "박구름" },
        swap: { id: 9, version: 0, providedAt: "2026-12-18T01:00:00.000Z", lifelove: false, total: 6, items: [{ name: "쌀", quantity: 1 }, { name: "김", quantity: 2 }] },
      },
      changes: { customerId: { from: 3, to: 4 } },
    });
    expect(approvalSummary(a)).toBe("고객 맞바꾸기 김하늘 ↔ 박구름");
    expect(approvalBrief(a).text).toBe("고객 맞바꾸기 김하늘 ↔ 박구름");
    expect(approvalDiff(a).map((d) => [d.label, d.from, d.to])).toEqual([
      ["고객", "김하늘", "박구름"],
      ["맞바꿀 제공의 고객", "박구름", "김하늘"],
    ]);
    expect(swapOf(a)).toMatchObject({ total: 6, items: [{ name: "쌀" }, { name: "김" }] });
    expect(requestSummary(a)).toEqual({ text: "고객 맞바꾸기 김하늘 ↔ 박구름", sub: undefined });
    expect(changeRows(a)).toEqual([
      ["고객", "김하늘", "박구름"],
      ["맞바꿀 제공의 고객", "박구름", "김하늘"],
    ]);
  });
});

const log = (over: Partial<AuditLog>): AuditLog => ({
  id: 1,
  type: "user_updated",
  at: "2026-12-16T01:00:00.000Z",
  actor: "kim.manager@example.com",
  actorName: "김관리",
  target: null,
  group: "accounts",
  subject: null,
  device: null,
  data: {},
  source: "app",
  ...over,
});

describe("승인 표(4판)", () => {
  it("내용은 바뀌는 것 요약, 둘째 줄은 같이 저장된 것·보낸 곳", () => {
    const upd = approval({
      type: "customer_update",
      targetId: 3,
      payload: { version: "1" },
      changes: { phonePrimary: { from: "01000000001", to: "01000000002" }, note: { from: "", to: "문 앞" } },
      target: { name: "한여름", birth: "1947-03-02" },
      savedNote: "문 앞",
      fromDevice: "창구 2번 PC",
    });
    expect(approvalName(upd)).toBe("고객 수정(한여름)");
    expect(approvalDiff(upd).map((d) => [d.label, d.from, d.to])).toEqual([["전화번호", "010-0000-0001", "010-0000-0002"], ["비고", "비움", "문 앞"]]);
    expect(approvalBrief(upd).sub).toBe("같이 고친 비고는 바로 저장됨 · 창구 2번 PC에서");
    const batch = [{ id: 1, name: "문가을", status: "pending" as const }, { id: 2, name: "정하린", status: "pending" as const }];
    expect(approvalBrief(approval({ id: 2, payload: { customer: { name: "정하린", region1: "가나동", status: "지원" } }, batch }))).toEqual({
      text: "새 고객 · 가나동 · 지원",
      sub: "함께 보낸 2명 중 2",
    });
  });

  it("짧은 시각은 올해면 연도를 뺀다", () => {
    expect(shortWhen("2026-12-18T07:05:00.000Z", "2026-12-21")).toBe("12. 18. 16:05");
    expect(shortWhen("2025-12-31T16:30:00.000Z", "2026-12-21")).toBe("1. 1. 01:30");
    expect(shortWhen("2025-11-20T06:40:00.000Z", "2026-12-21")).toBe("2025. 11. 20. 15:40");
    expect(shortWhen(null)).toBe("-");
  });
});

describe("감사 로그 내용", () => {
  it("대상은 지금 이름, 지워졌으면 그렇게. 어느 PC에서 했는지 덧붙인다", () => {
    expect(auditTarget(log({ group: "customers", type: "customer_updated", subject: "한여름", data: { customerId: 3 } }))).toBe("한여름");
    expect(auditTarget(log({ group: "customers", type: "customer_updated", data: { customerId: 3 } }))).toBe("지워진 고객");
    expect(auditTarget(log({ group: "approvals", type: "approval_approved", subject: "박구름", data: { approvalId: 4, type: "provision_update" } }))).toBe("제공 내역 수정 · 박구름");
    expect(auditTarget(log({ target: { id: 2, login: "lee.staff@example.com", name: null } }))).toBe("lee.staff@example.com");
    expect(auditContent(log({ type: "user_updated", via: "창구 1번 PC", data: { user_id: 2, role: ["staff", "manager"], status: ["active", "active"] } }))).toBe("직원 변경 · 역할 담당자 → 책임자 · 창구 1번 PC에서");
    expect(auditContent(log({ type: "pin_login", device: "창구 1번 PC", via: "창구 1번 PC", data: { user_id: 2 } }))).toBe("들어감 · 창구 1번 PC");
    expect(auditContent(log({ type: "device_suspended", device: "입구 PC", via: "메인 PC", data: { device_id: 5 } }))).toBe("PC 중지 · 입구 PC · 메인 PC에서");
    expect(auditGroupLabel("legacy")).toBe("예전 앱");
    expect(auditGroupLabel(null)).toBe("그 밖");
  });

  it("분류 합치기·이름 바꾸기는 어느 분류가 무엇이 됐는지와 바뀐 상품 수", () => {
    const from = ["라 면", "라면", "라면류"].map((category) => ({ category, products: 1, policy: null }));
    expect(auditContent(log({ type: "category_merged", data: { from, to: "라면", policy: null, products: 4, product_ids: [1, 2, 3, 4] } }))).toBe("분류 합치기 · 라 면, 라면류 → 라면 · 상품 4개");
    expect(auditContent(log({ type: "category_renamed", data: { from: [from[2]], to: "면류", policy: null, products: 0, product_ids: [] } }))).toBe("분류 이름 바꾸기 · 라면류 → 면류 · 상품 0개");
  });

  it("계정 변경은 바뀐 것만", () => {
    expect(auditDetail(log({ data: { user_id: 2, role: ["staff", "manager"], status: ["active", "active"] } }))).toBe("역할 담당자 → 책임자");
    expect(auditDetail(log({ data: { user_id: 2, role: ["staff", "staff"], status: ["active", "disabled"] } }))).toBe("사용 중 → 사용 중지");
  });

  it("정리·백업·요청", () => {
    expect(auditDetail(log({ type: "provision_update", data: { provisionId: 7, swappedProvisionId: 9 } }))).toBe("다른 제공과 고객 맞바꾸기");
    expect(auditDetail(log({ type: "provision_update", data: { provisionId: 7, handledBy: true } }))).toBe("");
    expect(auditDetail(log({ type: "records_purged", data: { cutoff: "2023-12-16", provisions: 3, visits: 2, auditLogs: 0 } }))).toBe("2023. 12. 16. 이전 5건");
    const period = { from: "2026-12-01", to: "2026-12-16" };
    expect(auditTypeLabel("provision_export")).toBe("제공 내역 엑셀 내려받기");
    expect(auditDetail(log({ type: "provision_export", data: { ...period, count: 1234 } }))).toBe("2026. 12. 1. ~ 2026. 12. 16. · 1,234건");
    expect(auditDetail(log({ type: "visit_export", data: { ...period, count: 12 } }))).toBe("2026. 12. 1. ~ 2026. 12. 16. · 12명");
    expect(auditTypeLabel("lifelove_add")).toBe("생명사랑 표시");
    expect(auditDetail(log({ type: "lifelove_add", data: { provisionId: 7, quarter: "2026-Q4", version: 1 } }))).toBe("2026년 4분기");
    expect(auditDetail(log({ type: "lifelove_add", data: { quarter: "2026-Q4", lifeloveRepeat: true } }))).toBe("2026년 4분기 · 분기 중복 확인함");
    expect(auditDetail(log({ type: "lifelove_export", data: { quarter: "2026-Q4", count: 3 } }))).toBe("2026년 4분기 · 3건");
    expect(auditDetail(log({ type: "visit_backup", data: { ...period, count: 4 } }))).toBe("2026. 12. 1. ~ 2026. 12. 16. · 4건");
    expect(auditTarget(log({ type: "provision_export", group: "provisions", target: null, data: { ...period, count: 1 } }))).toBe("-");
    expect(auditTarget(log({ type: "provision_delete", group: "provisions", target: null, data: { provisionId: 7 } }))).toBe("지워진 제공 내역");
    expect(auditDetail(log({ type: "backup_exported", data: { size: 3 * 1024 * 1024 } }))).toBe("3MB");
    expect(auditTypeLabel("provision_note_changed")).toBe("제공 비고 수정");
    expect(auditDetail(log({ type: "provision_note_changed", data: { provision_id: 3, from: "", to: "쌀은 다음에" } }))).toBe("(비움) → 쌀은 다음에");
    expect(auditDetail(log({ type: "provision_note_changed", data: { provision_id: 3, from: "쌀은 다음에", to: "" } }))).toBe("쌀은 다음에 → (비움)");
    expect(auditDetail(log({ type: "approval_approved", data: { approvalId: 4, type: "customer_delete" } }))).toBe("고객 삭제 · 요청 4번");
  });

  it("모르는 종류는 이름 그대로", () => {
    expect(auditTypeLabel("mystery_thing")).toBe("mystery_thing");
    expect(auditDetail(log({ type: "mystery_thing", data: { x: 1 } }))).toBe("");
  });

  it("예전 앱에서 옮겨 온 종류는 '예전 앱: '을 붙인다", () => {
    expect(approvalTypeLabel("legacy_customer_update")).toBe("예전 앱: 고객 수정");
    expect(auditTypeLabel("legacy_setRole")).toBe("예전 앱: 역할 변경");
    expect(auditTypeLabel("legacy_approveUser")).toBe("예전 앱: 계정 승인");
    expect(auditTypeLabel("legacy_deleteUser")).toBe("예전 앱: 계정 삭제");
    // 예전 앱이 고객 기록에 남기던 이름 모두(F246)
    const old = ["customer_add", "customer_update", "customer_delete", "customer_bulk_deactivate", "provision_update", "provision_delete", "lifelove_delete", "approval_request", "approval_approve", "approval_reject"];
    for (const type of [...old, "unknown", "admin_action"]) expect(auditTypeLabel(`legacy_${type}`)).not.toMatch(/[a-z]/);
    expect(auditContent(log({ type: "legacy_customer_add", group: "legacy", data: {} }))).toBe("고객 등록");
    // 모르는 것도 영어만 보이지 않게
    expect(auditTypeLabel("legacy_someJob")).toBe("예전 앱: 그 밖의 일(someJob)");
    expect(auditTypeLabel("legacy___proto__")).toBe("예전 앱: 그 밖의 일(__proto__)");
    expect(auditDetail(log({ type: "legacy_customer_update", data: { fields: ["name"] } }))).toBe("");
  });

  it("예전 앱 요청은 예전 내용으로 대상·내용을 보인다", () => {
    const upd = approval({
      type: "legacy_customer_update",
      status: "cancelled",
      payload: { payload: {}, legacyTargetId: "테스트1_19500101", legacyTargetCustomerId: 3 },
      changes: { note: { from: "", to: "확인 필요" }, birth: { from: "1950-01-01", to: "1950-01-02" } },
    });
    expect(approvalTarget(upd)).toBe("-");
    expect(approvalSummary(upd)).toBe("비고 → 확인 필요, 생년월일 → 1950-01-02");
    expect(approvalChanges(upd)).toEqual(["비고: (비움) → 확인 필요", "생년월일: 1950. 1. 1. → 1950. 1. 2."]);
    const add = approval({ type: "legacy_customer_add", status: "cancelled", payload: { payload: { name: "테스트99", birth: "1999.09.09" } } });
    expect(approvalTarget(add)).toBe("테스트99 1999.09.09");
    expect(approvalSummary(add)).toBe("-");
    const prov = approval({ type: "legacy_provision_delete", status: "cancelled", payload: { payload: { displayTarget: "테스트2 · 6/2", displaySummary: "라면 2개" } } });
    expect(approvalTarget(prov)).toBe("테스트2 · 6/2");
    expect(approvalSummary(prov)).toBe("라면 2개");
    const bulk = approval({ type: "legacy_customer_bulk_upload", status: "cancelled", payload: { payload: { rows: [{}, {}] } } });
    expect(approvalTarget(bulk)).toBe("2줄");
    // 모양이 다른 예전 값이어도 멈추지 않는다.
    expect(approvalTarget(approval({ type: "legacy_x", payload: { payload: "문자" }, changes: { a: 1 } as never }))).toBe("-");
    expect(approvalSummary(approval({ type: "legacy_x", payload: null }))).toBe("-");
  });

  it("물려받은 속성 이름과 같은 종류·값도 글자 그대로", () => {
    for (const t of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(auditTypeLabel(t)).toBe(t);
      expect(approvalTypeLabel(t)).toBe(t);
      expect(notificationLabel(t)).toBe(t);
    }
    expect(auditDetail(log({ type: "user_updated", data: { role: ["constructor", "__proto__"], status: ["toString", "active"] } }))).toBe(
      "역할 constructor → __proto__, toString → 사용 중",
    );
    expect(auditDetail(log({ type: "user_approved", data: { role: "valueOf" } }))).toBe("역할: valueOf");
  });
});

describe("직원과 PC의 감사 기록", () => {
  const l = (type: string, data: Record<string, unknown>, over: Partial<AuditLog> = {}) => log({ type, data, ...over });
  it("이름 바꾸기와 쓰는 사람 바꾸기는 전후를, 등록은 누가 쓰는 PC인지 적는다", () => {
    expect(auditDetail(l("user_renamed", { from: "이사무", to: "이사무 (오전)" }))).toBe("이사무 → 이사무 (오전)");
    expect(auditDetail(l("device_access_changed", { kind: "managers", from: { kind: "shared" }, to: { kind: "managers", managers: ["김관리", "정관리"] } }))).toBe("여러 직원 → 책임자만 · 김관리 외 1명");
    expect(auditDetail(l("device_registered", { kind: "managers", managers: ["정관리"] }))).toBe("책임자만 · 정관리");
    expect(auditDetail(l("device_invite_created", { kind: "shared", reregister: true }))).toBe("다시 등록 · 여러 직원");
    // 예전 종류의 기록은 적지 않는다
    expect(auditDetail(l("device_registered", {}))).toBe("");
    for (const t of ["user_renamed", "user_deleted", "device_access_changed", "device_reregistered"]) expect(auditTypeLabel(t)).not.toBe(t);
  });
});

describe("알림 내용", () => {
  const n = (kind: string, detail: Record<string, unknown>, who: string | null = null): Notification => ({ id: 1, kind, detail, who, createdAt: "2026-12-16T01:00:00.000Z", resolvedBy: null, resolvedAt: null });
  it("어느 탭에서 처리할지 함께", () => {
    expect(notificationText(n("pending_approval", { approvalId: 1, type: "customer_add" })).tab).toBe("approvals");
    expect(notificationText(n("old_records", { cutoff: "2023-12-16", provisions: 4, visits: 6 }))).toEqual({
      text: "2023. 12. 16. 이전 기록 10건을 정리할 수 있어요.",
      tab: "data",
    });
    // 오래된 비활성 고객은 기록 알림에 함께(#45)
    expect(notificationText(n("old_records", { cutoff: "2023-12-16", provisions: 4, visits: 6, customers: 3 })).text).toBe("2023. 12. 16. 이전 기록 10건과 오래된 비활성 고객 3명을 정리할 수 있어요.");
    expect(notificationText(n("old_records", { cutoff: "2023-12-16", customers: 3 })).text).toBe("2023. 12. 16. 기준 오래된 비활성 고객 3명을 정리할 수 있어요.");
    expect(notificationText(n("idle_device", { deviceId: 5, userId: 9, nodeName: "창고 PC" }))).toEqual({ text: "창고 PC를 90일 넘게 쓰지 않았어요. 필요 없으면 삭제하세요.", tab: "devices" });
  });

  it("직원 이름은 서버가 준 지금 이름이고, 모르면 어떤 직원", () => {
    expect(notificationText(n("pin_locked", { user_id: 2 }, "이사무")).text).toContain("이사무의 PIN이 5번 틀려 잠겼어요.");
    expect(notificationText(n("pin_locked", { user_id: 2, pc: "창구 2번 PC", pcs: 1 }, "이사무")).text).toBe("창구 2번 PC에서 이사무의 PIN이 5번 틀려 그 PC에서만 잠겼어요. 본인이 맞으면 잠금을 풀거나 임시 PIN을 주세요.");
    expect(notificationText(n("pin_locked", { user_id: 2, pc: "메인 PC", pcs: 2 }, "이사무")).text).toContain("지금 PC 2대에서 잠겨 있어요. 본인이 아니면 임시 PIN을 새로 주세요.");
    expect(notificationText(n("backup_exported", { userId: 9 })).text).toBe("어떤 직원이 전체 백업 파일을 내려받았어요.");
  });

  it("자동 백업 실패는 이유와 할 일을 함께", () => {
    expect(notificationText(n("backup_failed", { kind: "nightly", reason: "folder_missing", at: "2026-12-16T17:00:00.000Z", failures: 1 }))).toEqual({
      text: "2026. 12. 17. 02:00 자동 백업에 실패했어요. 백업 폴더를 찾지 못했어요. 외장 디스크가 꽂혀 있는지 확인하세요.",
      tab: null,
    });
    const again = notificationText(n("backup_failed", { kind: "nightly", reason: "write_failed", at: "2026-12-18T17:00:00.000Z", failures: 3 })).text;
    expect(again).toContain("남은 공간");
    expect(again).toContain("확인하지 않은 실패가 3번이에요.");
    // 모르는 이유나 프로토타입 이름이어도 안내가 비지 않는다.
    expect(notificationText(n("backup_failed", { reason: "toString" })).text).toBe("자동 백업에 실패했어요. 메인 PC에서 pos backup으로 다시 해 보세요.");
  });

  it("새 버전과 업데이트 실패는 할 일을 함께", () => {
    expect(notificationLabel("update_available")).toBe("새 버전");
    expect(notificationText(n("update_available", { version: "0.2.0", current: "0.1.0" }))).toEqual({
      text: "새 버전 0.2.0이 나왔어요(지금 0.1.0). 이 화면의 ‘프로그램 버전’에서 업데이트할 수 있어요.",
      tab: null,
    });
    expect(notificationText(n("update_failed", { from: "0.1.0", to: "0.2.0", at: "2026-12-16T17:00:00.000Z" })).text).toBe(
      "2026. 12. 17. 02:00 0.1.0 → 0.2.0 업데이트가 끝나지 않았어요. 메인 PC의 FoodBankPOS\\logs 폴더에서 업데이트 기록을 확인하세요.",
    );
  });

  it("백업을 되살렸으면 PC와 직원 탭에서 할 일을, 주소가 겹치면 여는 방법을 알린다", () => {
    expect(notificationLabel("db_restored")).toBe("백업 되살림");
    expect(notificationText(n("db_restored", { devices: 3 }))).toEqual({
      text: "백업을 되살려 메인 PC 말고 모든 PC를 중지했어요(3대). PC 탭에서 쓰는 PC를 재연결하고, 직원 탭에서 그만둔 사람을 다시 지워 주세요.",
      tab: "devices",
    });
    expect(notificationText(n("db_restored", { devices: 0 })).text).toContain("중지했어요. PC 탭");
    expect(notificationText(n("local_port_taken", { port: 3000 })).text).toBe("메인 PC의 다른 프로그램이 앱과 같은 번호(3000)를 쓰고 있어요. 메인 PC에서는 바탕화면의 FoodBank POS로만 열어 주세요.");
  });

  it("마지막 업데이트 결과", () => {
    const run = { state: "done" as const, from: "0.1.0", to: "0.2.0", startedAt: "2026-12-16T16:55:00.000Z", finishedAt: "2026-12-16T17:00:00.000Z" };
    expect(updateRunText({ ...run, ok: true }, "0.2.0")).toBe("2026. 12. 17. 02:00 0.1.0 → 0.2.0 업데이트를 마쳤어요.");
    expect(updateRunText({ ...run, ok: true, to: "0.1.0" }, "0.1.0")).toBe("2026. 12. 17. 02:00 확인해 보니 업데이트할 새 버전이 없었어요.");
    expect(updateRunText({ ...run, ok: false, message: "새 버전이 켜지지 않아 되돌렸어요." }, "0.1.0")).toBe(
      "2026. 12. 17. 02:00 0.1.0 → 0.2.0 업데이트를 하지 못했어요: 새 버전이 켜지지 않아 되돌렸어요. 지금 버전은 0.1.0이에요.",
    );
    expect(updateRunText({ ...run, ok: false, finishedAt: undefined }, "0.1.0")).toBe("0.1.0 → 0.2.0 업데이트를 하지 못했어요. 지금 버전은 0.1.0이에요.");
  });

  it("3년 지난 백업 파일은 개수만", () => {
    expect(notificationText(n("old_backups", { cutoff: "2023-12-16", count: 12 })).text).toBe(
      "백업 폴더에 3년 지난 백업 파일이 12개 있어요. 앱이 저절로 지우지 않으니, 필요 없으면 메인 PC에서 직접 지우세요.",
    );
  });

  it("지우지 못한 오래된 자동 백업은 개수와 할 일", () => {
    expect(notificationText(n("backup_prune_failed", { count: 2 })).text).toBe(
      "백업은 됐지만, 오래된 자동 백업 파일 2개를 지우지 못했어요. 다음 백업 때 다시 해 봐요. 계속 남으면 메인 PC에서 직접 지우세요.",
    );
  });
});

describe("엑셀 백업", () => {
  const prov: ProvisionRow = {
    id: 7,
    customerId: 3,
    customerName: "김하늘",
    customerBirth: "1950-01-02",
    providedAt: "2026-12-16T01:05:00.000Z",
    handledBy: null,
    handlerName: null,
    note: "",
    total: 6.5,
    lifelove: true,
    version: 1,
    items: [
      { name: "쌀 10kg", category: "곡류", price: 5, quantity: 1 },
      { name: "두부", category: "", price: 0.75, quantity: 2 },
    ],
  };

  it("제공 내역은 예전 앱의 칸 그대로", () => {
    const s = provisionBackupSheet([prov], "2026-03-01", "2027-02-28");
    expect(s.filename).toBe("물품제공내역_2026-03-01_2027-02-28.xlsx");
    expect(s.sheetName).toBe("제공내역");
    expect(s.header).toEqual(["No.", "제공일시", "이용자명", "생년월일", "품목 및 상세", "총액", "생명사랑", "처리자", "비고"]);
    expect(s.rows).toEqual([[1, "2026.12.16 10:05", "김하늘", "1950.01.02", "쌀 10kg(1), 두부(2)", 6.5, "O", "-", "-"]]);
    // 이번 제공 비고(#33)는 맨 끝 칸에.
    expect(provisionBackupSheet([{ ...prov, note: "쌀은 다음 방문 때 드리기로 함" }], "2026-03-01", "2027-02-28").rows[0]!.at(-1)).toBe("쌀은 다음 방문 때 드리기로 함");
  });

  it("방문 기록도", () => {
    const s = visitBackupSheet(
      [
        { day: "2026-12-16", customerId: 3, customerRef: "3", name: "김하늘" },
        { day: "2026-12-16", customerId: null, customerRef: "legacy-abc", name: null },
      ],
      "2026-12-01",
      "2026-12-16",
    );
    expect(s.filename).toBe("방문기록_2026-12-01_2026-12-16.xlsx");
    expect(s.rows).toEqual([
      [1, "2026-12-16", "3", "김하늘"],
      [2, "2026-12-16", "legacy-abc", "-"],
    ]);
  });

  it("처음 기간은 작년 3월에 시작한 회계연도: 1월과 2월에는 올해, 3월부터는 지난 회계연도(#105)", () => {
    const first = (today: string) => [firstBackupPreset(today), visitRange(firstBackupPreset(today), today)];
    expect(first("2027-01-02")).toEqual(["thisFiscal", { from: "2026-03-01", to: "2027-01-02" }]);
    expect(first("2027-02-28")).toEqual(["thisFiscal", { from: "2026-03-01", to: "2027-02-28" }]);
    expect(first("2028-02-29")).toEqual(["thisFiscal", { from: "2027-03-01", to: "2028-02-29" }]);
    expect(first("2027-03-01")).toEqual(["lastFiscal", { from: "2026-03-01", to: "2027-02-28" }]);
    expect(first("2028-03-01")).toEqual(["lastFiscal", { from: "2027-03-01", to: "2028-02-29" }]);
    expect(first("2026-12-31")).toEqual(["lastFiscal", { from: "2025-03-01", to: "2026-02-28" }]);
  });

  it("바로 고르기의 1년은 최근 7일처럼 오늘을 넣어 센다. 하루가 더 들어가지 않는다", () => {
    expect(lastYearRange("2026-12-23")).toEqual({ from: "2025-12-24", to: "2026-12-23" });
    expect(lastYearRange("2027-01-01")).toEqual({ from: "2026-01-02", to: "2027-01-01" });
    expect(lastYearRange("2028-02-29")).toEqual({ from: "2027-03-01", to: "2028-02-29" });
  });

  it("크기 표시", () => {
    expect(formatBytes(10)).toBe("1KB");
    expect(formatBytes(1536 * 1024)).toBe("1.5MB");
  });
});

describe("매일 자동 백업(#106)", () => {
  const b = (over: Partial<AutoBackup>): AutoBackup => ({ at: "17:10", state: "ok", last: { at: "2026-12-18T08:12:00Z", size: 12.4 * 1024 * 1024 }, fail: null, missed: null, ...over });
  const say = (over: Partial<AutoBackup>, today = "2026-12-18") => autoBackupText(b(over), today);

  it("날짜는 한국 시간으로 오늘, 어제, 그 전은 날짜로", () => {
    expect(say({})).toBe("마지막 자동 백업 · 오늘 17:12 · 12.4 MB");
    expect(say({}, "2026-12-19")).toBe("마지막 자동 백업 · 어제 17:12 · 12.4 MB");
    expect(say({}, "2026-12-20")).toBe("마지막 자동 백업 · 12. 18. 17:12 · 12.4 MB");
    // UTC로는 17일이지만 한국 시간으로는 18일 새벽이다.
    expect(say({ last: { at: "2026-12-17T17:00:00Z", size: null } })).toBe("마지막 자동 백업 · 오늘 02:00");
  });

  it("하는 중, 실패, 놓쳤을 때, 기록이 없을 때, 꺼져 있을 때", () => {
    expect(say({ state: "running" })).toBe("자동 백업을 하고 있어요. 메인 PC를 끄지 마세요.");
    expect(say({ state: "failed", fail: { at: "2026-12-18T08:12:00Z", reason: "folder_missing" } })).toBe(
      "오늘 17:12 자동 백업이 실패했어요. 백업 폴더를 찾지 못했어요.\n외장 디스크가 꽂혀 있는지 확인하세요.",
    );
    const missed = "2026-12-18T08:10:00Z";
    expect(say({ state: "missed", missed, last: { at: "2026-12-17T08:12:00Z", size: 1 } })).toBe("오늘 17:10에 백업하지 못했어요. 마지막 자동 백업은 어제 17:12이에요.");
    expect(say({ state: "missed", missed, last: null })).toBe("오늘 17:10에 백업하지 못했어요. 지금까지 된 자동 백업이 없어요.");
    expect(say({ state: "none", last: null })).toBe("자동 백업 기록이 아직 없어요.");
    expect(say({ state: "off", at: null, last: null })).toBe("메인 PC에 자동 백업이 설정되어 있지 않아요.");
  });

  it("바꾼 뒤에는 다음에 언제 하는지 알린다", () => {
    expect(backupTimeSaved("17:30", "2026-12-18T08:30:00Z", "2026-12-18")).toBe("매일 17:30에 백업해요. 다음 자동 백업은 오늘 17:30이에요.");
    expect(backupTimeSaved("17:30", "2026-12-19T08:30:00Z", "2026-12-18")).toBe("매일 17:30에 백업해요. 다음 자동 백업은 내일 17:30이에요.");
    expect(backupTimeSaved("09:00", null, "2026-12-18")).toBe("매일 09:00에 백업해요. 오늘은 10분 안에 한 번 해요.");
  });

  it("변경 이력", () => {
    const l = { id: 1, type: "backup_time_changed", group: "data", at: "", actor: null, actorName: null, target: null, subject: null, device: null, via: null, data: { from: "02:00", to: "17:10" }, source: "app" } as AuditLog;
    expect(auditContent(l)).toBe("자동 백업 시각 바꾸기 · 02:00 → 17:10");
  });
});
