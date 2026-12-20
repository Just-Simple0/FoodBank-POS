import { toast, type ExternalToast } from "sonner";
import { ApiError } from "../api/client";

/**
 * 짧은 알림(4판). 화면 위쪽 가운데에 한 번에 3개까지, 새 알림이 맨 위.
 * 잘 됐다는 알림은 3초쯤 뒤 사라지고, 오류는 닫을 때까지 남는다.
 * 4번째가 오면 가장 오래된 잘 됐다는 알림(안내 포함)부터 빼고, 모두 오류면 가장 오래된 오류를 뺀다.
 */
export const MAX_TOASTS = 3;

type Kind = "success" | "info" | "error";
const open: { id: string | number; kind: Kind }[] = [];
let seq = 0;

function forget(id: string | number) {
  const i = open.findIndex((t) => t.id === id);
  if (i >= 0) open.splice(i, 1);
}

function show(kind: Kind, message: string, options: ExternalToast) {
  while (open.length >= MAX_TOASTS) {
    const old = open.find((t) => t.kind !== "error") ?? open[0]!;
    forget(old.id);
    toast.dismiss(old.id);
  }
  const id = `t${++seq}`;
  open.push({ id, kind });
  const done = () => forget(id);
  toast[kind](message, { ...options, id, onDismiss: done, onAutoClose: done });
}

export function toastSuccess(message: string) {
  show("success", message, { duration: 3000 });
}

/** 할 일이 없었다는 안내(성공도 오류도 아닌 것). */
export function toastInfo(message: string) {
  show("info", message, { duration: 3000 });
}

/** 오류는 사람이 읽을 때까지 남겨 둔다. 서버가 준 안내 문구를 그대로 보여 준다. */
export function toastError(err: unknown, fallback = "처리하지 못했어요. 잠시 뒤 다시 시도하세요.") {
  const message = err instanceof ApiError ? err.message : fallback;
  show("error", message, { duration: Infinity, closeButton: true });
}

/** 시험용: 기억해 둔 알림 목록을 비운다. */
export function resetToastsForTest() {
  open.length = 0;
}
