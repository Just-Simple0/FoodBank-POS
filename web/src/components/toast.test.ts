import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ shown: [] as { kind: string; id: string; opts: Record<string, unknown> }[], dismissed: [] as string[] }));
vi.mock("sonner", () => {
  const make = (kind: string) => (_msg: string, opts: Record<string, unknown> & { id: string }) => {
    calls.shown.push({ kind, id: opts.id, opts });
    return opts.id;
  };
  return { toast: { success: make("success"), info: make("info"), error: make("error"), dismiss: (id: string) => calls.dismissed.push(id) } };
});

import { dismissToast, MAX_TOASTS, resetToastsForTest, toastError, toastInfo, toastSuccess, toastUndo } from "./toast";

describe("짧은 알림", () => {
  beforeEach(() => {
    calls.shown.length = 0;
    calls.dismissed.length = 0;
    resetToastsForTest();
  });

  it("한 번에 3개까지. 4번째가 오면 가장 오래된 잘 됐다는 알림부터 뺀다", () => {
    expect(MAX_TOASTS).toBe(3);
    toastError(new Error("x"));
    toastSuccess("첫째");
    toastInfo("둘째");
    expect(calls.dismissed).toEqual([]);
    toastSuccess("넷째");
    // 오류(맨 먼저 온 것)는 남기고, 그다음으로 오래된 잘 됐다는 알림을 뺀다
    expect(calls.dismissed).toEqual([calls.shown[1]!.id]);
  });

  it("모두 오류면 가장 오래된 오류를 뺀다", () => {
    toastError(new Error("a"));
    toastError(new Error("b"));
    toastError(new Error("c"));
    toastError(new Error("d"));
    expect(calls.dismissed).toEqual([calls.shown[0]!.id]);
  });

  it("닫지 않은 오류 3개가 있으면 잘 됐다는 알림·안내는 띄우지 않고 오류를 그대로 둔다", () => {
    toastError(new Error("a"));
    toastError(new Error("b"));
    toastError(new Error("c"));
    toastSuccess("됐어요");
    toastInfo("할 일이 없었어요");
    expect(calls.dismissed).toEqual([]);
    expect(calls.shown.map((t) => t.kind)).toEqual(["error", "error", "error"]);
  });

  it("잘 됐다는 알림은 3초 뒤 사라지고, 오류는 닫을 때까지 남으며 닫기 단추가 있다", () => {
    toastSuccess("됐어요");
    toastError(new Error("안 됐어요"));
    expect(calls.shown[0]!.opts.duration).toBe(3000);
    expect(calls.shown[1]!.opts).toMatchObject({ duration: Infinity, closeButton: true });
  });

  it("key가 같은 알림과 안내는 쌓지 않고 그 자리에서 바뀐다", () => {
    toastInfo("날짜를 알아보지 못했어요", "day");
    toastInfo("날짜를 알아보지 못했어요", "day");
    toastSuccess("지웠어요", "delete");
    toastSuccess("지웠어요", "delete");
    expect(calls.shown.map((t) => t.id)).toEqual(["day", "day", "delete", "delete"]);
    toastSuccess("셋째");
    // 두 장으로만 센다
    expect(calls.dismissed).toEqual([]);
  });

  it("되돌리기가 있는 알림은 조금 더 오래 두고, 되돌릴 수 없게 되면 거둘 수 있다", () => {
    const undo = vi.fn();
    const id = toastUndo("뺐어요", undo);
    expect(calls.shown[0]).toMatchObject({ kind: "success", id });
    const opts = calls.shown[0]!.opts as { duration: number; action: { label: string; onClick: () => void } };
    expect(opts.duration).toBeGreaterThan(3000);
    expect(opts.action.label).toBe("되돌리기");
    opts.action.onClick();
    expect(undo).toHaveBeenCalledTimes(1);
    dismissToast(toastUndo("뺐어요", undo));
    expect(calls.dismissed).toEqual([calls.shown[1]!.id]);
  });

  it("되돌리기가 있는 알림은 오류 3개가 있어도 가장 오래된 오류 자리에 띄운다", () => {
    toastError(new Error("a"));
    toastError(new Error("b"));
    toastError(new Error("c"));
    const id = toastUndo("뺐어요", vi.fn());
    expect(calls.dismissed).toEqual([calls.shown[0]!.id]);
    expect(calls.shown.at(-1)).toMatchObject({ kind: "success", id });
  });

  it("되돌리기 알림은 떠 있는 것을 그 자리에서 바꿀 수 있고, 누르지 않은 채 사라지면 알려 준다", () => {
    const gone = vi.fn();
    const id = toastUndo("하나 뺐어요", () => {});
    expect(toastUndo("둘 뺐어요", () => {}, { replace: id, onGone: gone })).toBe(id);
    expect(calls.shown.map((t) => t.id)).toEqual([id, id]);
    (calls.shown[1]!.opts.onAutoClose as () => void)();
    expect(gone).toHaveBeenCalledTimes(1);
    // 이미 사라진 것은 바꿀 수 없으니 새로 띄운다
    expect(toastUndo("셋 뺐어요", () => {}, { replace: id })).not.toBe(id);
  });

  it("닫히거나 저절로 사라진 알림은 세지 않는다", () => {
    toastSuccess("1");
    toastSuccess("2");
    toastSuccess("3");
    (calls.shown[0]!.opts.onAutoClose as () => void)();
    (calls.shown[1]!.opts.onDismiss as () => void)();
    toastSuccess("4");
    toastSuccess("5");
    expect(calls.dismissed).toEqual([]);
  });
});
