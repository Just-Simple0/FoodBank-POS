import { toast, type ExternalToast } from "sonner";
import { ApiError } from "../api/client";

/**
 * 짧은 알림(4판). 화면 위쪽 가운데에 한 번에 3개까지, 새 알림이 맨 위.
 * 잘 됐다는 알림은 3초쯤 뒤 사라지고, 오류는 닫을 때까지 남는다.
 * 4번째가 오면 가장 오래된 잘 됐다는 알림(안내 포함)부터 뺀다. 닫지 않은 오류 3개가 떠 있으면
 * 새 잘 됐다는 알림·안내는 띄우지 않고(오류를 밀어내지 않는다), 새 오류와 되돌리기가 있는 알림만 가장 오래된 오류 자리에 띄운다.
 * 되돌리기는 그 알림에만 있어서, 띄우지 않으면 되돌릴 길이 없다.
 */
export const MAX_TOASTS = 3;

type Kind = "success" | "info" | "error";
const open: { id: string | number; kind: Kind }[] = [];
let seq = 0;

function forget(id: string | number) {
  const i = open.findIndex((t) => t.id === id);
  if (i >= 0) open.splice(i, 1);
}

function show(kind: Kind, message: string, options: ExternalToast, id = `t${++seq}`, gone?: () => void) {
  // 오류는 닫을 때까지 남긴다: 오류로 꽉 찼으면 잘 됐다는 알림·안내는 띄우지 않는다.
  if (kind !== "error" && !options.action && open.length >= MAX_TOASTS && open.every((t) => t.kind === "error")) return;
  while (open.length >= MAX_TOASTS) {
    const old = open.find((t) => t.kind !== "error") ?? open[0]!;
    forget(old.id);
    toast.dismiss(old.id);
  }
  open.push({ id, kind });
  const done = () => {
    forget(id);
    gone?.();
  };
  toast[kind](message, { ...options, id, onDismiss: done, onAutoClose: done });
}

/** key가 같은 알림은 쌓지 않고 그 자리에서 바뀐다(카드를 잇달아 옮길 때처럼 같은 말이 이어질 때). */
export function toastSuccess(message: string, key?: string) {
  if (key) forget(key);
  show("success", message, { duration: 3000 }, key);
}

/**
 * 되돌리기가 있는 알림(잘못 뺐을 때 다시 넣기). 누를 틈이 있게 조금 더 오래 둔다. 되돌릴 수 없게 되면 돌려준 번호로 거둔다.
 * replace에 떠 있는 알림의 번호를 주면 쌓지 않고 그 자리에서 바뀌며 시간도 처음부터 센다. onGone은 누르지 않은 채 사라졌을 때.
 */
export function toastUndo(message: string, undo: () => void, { replace, onGone }: { replace?: string | null; onGone?: () => void } = {}): string {
  const id = replace && open.some((t) => t.id === replace) ? replace : `t${++seq}`;
  forget(id);
  const options: ExternalToast = {
    duration: 6000,
    action: {
      label: "되돌리기",
      onClick: () => {
        forget(id);
        undo();
      },
    },
  };
  show("success", message, options, id, onGone);
  return id;
}

export function dismissToast(id: string) {
  forget(id);
  toast.dismiss(id);
}

/** 할 일이 없었다는 안내(성공도 오류도 아닌 것). key는 toastSuccess와 같다. */
export function toastInfo(message: string, key?: string) {
  if (key) forget(key);
  show("info", message, { duration: 3000 }, key);
}

/** 오류는 사람이 읽을 때까지 남겨 둔다. 서버가 준 안내 문구를 그대로 보여 준다. key는 toastSuccess와 같다(막힌 키를 거듭 누를 때처럼). */
export function toastError(err: unknown, fallback = "처리하지 못했어요. 잠시 뒤 다시 시도하세요.", key?: string) {
  // 등록 안 된 PC, 멈춘 PC는 화면이 통째로 바뀌며 알린다(app/DeviceDoor.tsx).
  if (err instanceof ApiError && (err.code === "NOT_REGISTERED" || err.code === "DEVICE_SUSPENDED")) return;
  const message = err instanceof ApiError ? err.message : fallback;
  if (key) forget(key);
  show("error", message, { duration: Infinity, closeButton: true }, key);
}

/** 떠 있는 알림을 모두 거둔다(이 PC를 더 쓸 수 없게 됐을 때. 고객 이름이 적힌 알림도 있다). */
export function dismissAllToasts() {
  open.length = 0;
  toast.dismiss();
}

/** 시험용: 기억해 둔 알림 목록을 비운다. */
export function resetToastsForTest() {
  open.length = 0;
}
