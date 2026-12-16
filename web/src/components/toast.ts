import { toast } from "sonner";
import { ApiError } from "../api/client";

export function toastSuccess(message: string) {
  toast.success(message, { duration: 3000 });
}

/** 할 일이 없었다는 안내(성공도 오류도 아닌 것). */
export function toastInfo(message: string) {
  toast.info(message, { duration: 3000 });
}

/** 오류는 사람이 읽을 때까지 남겨 둔다. 서버가 준 안내 문구를 그대로 보여 준다. */
export function toastError(err: unknown, fallback = "처리하지 못했어요. 잠시 뒤 다시 시도하세요.") {
  const message = err instanceof ApiError ? err.message : fallback;
  toast.error(message, { duration: Infinity, closeButton: true });
}
