import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { ApiError } from "../../api/client";
import type { CustomerHit } from "../../api/provision";
import { editProvision, goneMessage, refreshAfterProvisionChange, type ProvisionRow } from "../../api/stats";
import { Button } from "../../components/Button";
import { Modal } from "../../components/Modal";
import { toastError, toastSuccess } from "../../components/toast";
import { formatDateTime, formatDay } from "../../lib/format";
import { CustomerSearch } from "../provision/CustomerSearch";
import { inputClass } from "../provision/Field";

/** 사무직 요청을 보낸 뒤 알림(고치기·지우기·생명사랑 취소 공통). */
export const REQUESTED = "승인 요청을 보냈어요. 관리직이 승인하면 반영돼요.";

/**
 * 제공 내역 고치기(예전 앱과 같음): 고객과 처리자만. 제공일시·품목은 고칠 수 없다.
 * 사무직이 저장하면 승인 요청이 된다.
 */
export function EditProvisionDialog({ target, manager, onClose }: { target: ProvisionRow | null; manager: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const id = useId();
  const [picked, setPicked] = useState<CustomerHit | null>(null);
  const [handler, setHandler] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPicked(null);
    setHandler("");
    setError(null);
  }, [target]);

  // 고객 찾기 칸이 자체 form이라 바깥은 form으로 감싸지 않는다(form 안에 form은 쓸 수 없다).
  async function submit() {
    if (!target || saving) return;
    const nextCustomer = picked && picked.id !== target.customerId ? picked.id : undefined;
    const nextHandler = handler.trim() && handler.trim() !== (target.handledBy ?? "") ? handler.trim() : undefined;
    if (nextCustomer === undefined && nextHandler === undefined) {
      setError("바뀐 내용이 없어요.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await editProvision(target.id, { version: target.version, customerId: nextCustomer, handledBy: nextHandler });
      toastSuccess(r.kind === "requested" ? REQUESTED : "제공 내역을 고쳤어요.");
      await refreshAfterProvisionChange(qc);
      onClose();
    } catch (err) {
      const gone = goneMessage(err);
      if (gone) {
        // 창은 옛 판을 들고 있어 다시 눌러도 같으므로, 목록을 새로 불러오고 닫는다.
        toastError(undefined, gone);
        await refreshAfterProvisionChange(qc);
        onClose();
      } else setError(err instanceof ApiError ? err.message : "저장하지 못했어요. 잠시 뒤 다시 시도하세요.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={target !== null}
      // 저장하는 동안은 닫지 않는다(늦게 온 답이 다음에 연 창을 닫지 않게).
      onOpenChange={(o) => !o && !saving && onClose()}
      title="제공 내역 고치기"
      description={manager ? undefined : "저장하면 관리직에게 승인 요청이 가요."}
      className="w-[min(92vw,32rem)]"
    >
      {target && (
        <div className="space-y-5">
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 text-[15px]">
            <dt className="text-ink-soft">제공일시</dt>
            <dd className="num">{formatDateTime(target.providedAt)}</dd>
            <dt className="text-ink-soft">지금 고객</dt>
            <dd>
              <span className="font-semibold">{target.customerName}</span>
              <span className="num ml-2 text-ink-soft">{formatDay(target.customerBirth)}</span>
            </dd>
          </dl>
          <p className="text-sm text-ink-faint">제공일시는 고칠 수 없어요.</p>

          <div>
            <CustomerSearch label="바꿀 고객" buttonLabel="찾기" onPick={(c) => setPicked(c)} />
            {picked && (
              <p className="mt-2 flex items-center gap-2 text-[15px]" aria-live="polite">
                <span>
                  바꿀 고객: <span className="font-semibold">{picked.name}</span>
                  <span className="num ml-2 text-ink-soft">{formatDay(picked.birth)}</span>
                </span>
                <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>
                  되돌리기
                </Button>
              </p>
            )}
            <p className="mt-1.5 text-sm text-ink-faint">지원 중인 고객만 찾을 수 있어요. 고객을 바꾸면 방문 기록도 새 고객으로 옮겨 가요.</p>
          </div>

          <div>
            <label htmlFor={`${id}-handler`} className="mb-1.5 block text-sm font-semibold">
              처리자
            </label>
            <input
              id={`${id}-handler`}
              name="handledBy"
              autoComplete="off"
              spellCheck={false}
              maxLength={100}
              placeholder={target.handledBy ? `${target.handledBy} (비우면 그대로)` : "비우면 그대로"}
              value={handler}
              onChange={(e) => setHandler(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void submit();
                }
              }}
              className={inputClass(false)}
            />
          </div>

          <p className="rounded-ctl bg-grain px-3 py-2 text-sm text-grain-ink">
            품목과 수량은 여기서 고칠 수 없어요. 품목을 바꿔야 하면 이 내역을 지운 뒤 다시 등록하세요.
          </p>

          {error && (
            <p role="alert" className="text-sm font-medium text-danger">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={onClose} disabled={saving}>취소</Button>
            <Button variant="primary" pending={saving} onClick={() => void submit()}>
              {manager ? "저장" : "승인 요청"}
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
