import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import type { CustomerHit } from "../../api/provision";
import { editProvision, goneMessage, refreshAfterProvisionChange, type ProvisionRow } from "../../api/stats";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { toastError, toastSuccess } from "../../components/toast";
import { formatDateTime, formatDay } from "../../lib/format";
import { CustomerSearch } from "../provision/CustomerSearch";
import { inputClass } from "../../components/Field";
import { Note } from "../../components/Note";

/** 담당자 요청을 보낸 뒤 알림(고치기·지우기·생명사랑 취소 공통). */
export const REQUESTED = "승인 요청을 보냈어요. 책임자가 승인하면 반영돼요.";

interface LifeloveAsk {
  provisionId: number;
  version: number;
  customerId: number;
  quarter: string;
}

/** 서버의 분기 키(2026-Q4)를 읽는 말로. */
function quarterText(q: string): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  return m ? `${m[1]}년 ${m[2]}분기` : q;
}

/**
 * 제공 내역 고치기(예전 앱과 같음): 고객과 처리자만. 제공일시·품목은 고칠 수 없다.
 * 담당자가 저장하면 승인 요청이 된다.
 * 고객을 바꾸면 서버가 새 고객의 한도를 본다(기능 추가 13): 그달에 이미 받아 갔으면 막고,
 * 생명사랑 제공인데 새 고객이 그 분기에 생명사랑을 받았으면 한 번 더 확인받는다.
 */
export function EditProvisionDialog({ target, manager, onClose }: { target: ProvisionRow | null; manager: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const id = useId();
  const [picked, setPicked] = useState<CustomerHit | null>(null);
  const [handler, setHandler] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * 서버가 확인을 요청한 생명사랑 중복. 어느 제공(번호·판)을 어느 고객으로 옮기다 받은 경고인지 함께 둔다.
   * 다음 저장의 제공·판·고객이 모두 같을 때만 확인을 붙인다.
   */
  const [lifeloveAsk, setLifeloveAsk] = useState<LifeloveAsk | null>(null);
  // 늦게 온 답이 그사이 바뀐 선택에 적용되지 않게, 지금 고른 고객을 답이 올 때 다시 본다.
  const pickedRef = useRef<CustomerHit | null>(null);
  pickedRef.current = picked;

  useEffect(() => {
    setPicked(null);
    setHandler("");
    setError(null);
    setLifeloveAsk(null);
  }, [target]);

  // 고객 찾기 칸이 자체 form이라 바깥은 form으로 감싸지 않는다(form 안에 form은 쓸 수 없다).
  /** confirmNow: 생명사랑 중복 확인 창에서 '그래도'를 눌러 보낼 때. 경고받은 제공·판·고객이 같을 때만 확인을 붙인다. */
  async function submit(confirmNow = false) {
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
      const confirmed =
        confirmNow &&
        lifeloveAsk !== null &&
        nextCustomer !== undefined &&
        lifeloveAsk.provisionId === target.id &&
        lifeloveAsk.version === target.version &&
        lifeloveAsk.customerId === nextCustomer;
      const r = await editProvision(target.id, {
        version: target.version,
        customerId: nextCustomer,
        handledBy: nextHandler,
        ...(confirmed ? { confirm: { lifeloveRepeat: true } } : {}),
      });
      toastSuccess(r.kind === "requested" ? REQUESTED : "제공 내역을 고쳤어요.");
      await refreshAfterProvisionChange(qc);
      onClose();
    } catch (err) {
      const gone = goneMessage(err);
      const repeat = err instanceof ApiError && err.code === "CONFIRM_REQUIRED" ? (err.details?.lifeloveRepeat as { quarter?: string } | null | undefined) : undefined;
      if (repeat?.quarter) {
        // 보내는 사이 고객을 다시 골랐으면 옛 경고는 버린다(새 고객은 다시 저장할 때 서버가 다시 본다).
        if (nextCustomer !== undefined && pickedRef.current?.id === nextCustomer) {
          setLifeloveAsk({ provisionId: target.id, version: target.version, customerId: nextCustomer, quarter: repeat.quarter });
        } else setLifeloveAsk(null);
        return;
      }
      // 다른 이유로 막혔으면 생명사랑 확인 안내와 '그래도' 버튼을 거둔다.
      setLifeloveAsk(null);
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
      description={manager ? undefined : "저장하면 책임자에게 승인 요청이 가요."}
      className="w-[min(92vw,32rem)]"
    >
      {target && (
        <div className="space-y-5">
          <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5 text-[15px]">
            <dt className="text-mut">제공일시</dt>
            <dd className="num">{formatDateTime(target.providedAt)}</dd>
            <dt className="text-mut">지금 고객</dt>
            <dd>
              <span className="font-semibold">{target.customerName}</span>
              <span className="num ml-2 text-mut">{formatDay(target.customerBirth)}</span>
            </dd>
            <dt className="text-mut">비고</dt>
            <dd className="break-words">{target.note || <span className="text-mut">없음</span>}</dd>
          </dl>
          <p className="text-sm text-mut">제공일시와 비고는 여기서 고칠 수 없어요. 비고를 바꾸려면 창구의 ‘물품 교환’을 써 주세요.</p>

          <div>
            <CustomerSearch
              label="바꿀 고객"
              buttonLabel="찾기"
              onPick={(c) => {
                setPicked(c);
                setLifeloveAsk(null);
              }}
            />
            {picked && (
              <p className="mt-2 flex items-center gap-2 text-[15px]" aria-live="polite">
                <span>
                  바꿀 고객: <span className="font-semibold">{picked.name}</span>
                  <span className="num ml-2 text-mut">{formatDay(picked.birth)}</span>
                </span>
                <Button
                  size="sm"
                  variant="quiet"
                  onClick={() => {
                    setPicked(null);
                    setLifeloveAsk(null);
                  }}
                >
                  되돌리기
                </Button>
              </p>
            )}
            <p className="mt-1.5 text-sm text-mut">
              지원 중인 고객만 찾을 수 있어요. 고객을 바꾸면 방문 기록도 새 고객으로 옮겨 가요. 이 제공의 달에 이미 받아 간 고객으로는 바꿀 수 없어요.
            </p>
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

          <Note tone="yellow">
            품목과 수량은 여기서 고칠 수 없어요. 품목을 바꿔야 하면 이 내역을 지운 뒤 다시 등록하세요.
          </Note>

          {error && (
            <p role="alert" className="text-sm font-medium text-red">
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
      {/* 새 제공·교환의 경고와 같은 확인 창: 처음 초점이 취소에 있어 Enter를 다시 눌러도 바로 확인되지 않는다. */}
      <ConfirmDialog
        open={lifeloveAsk !== null}
        onOpenChange={(o) => !o && setLifeloveAsk(null)}
        title="그래도 이 고객으로 옮길까요?"
        description={
          lifeloveAsk ? `바꿀 고객은 이 제공의 분기(${quarterText(lifeloveAsk.quarter)})에 이미 생명사랑을 받았어요.` : ""
        }
        confirmLabel={manager ? "그래도 저장" : "그래도 승인 요청"}
        onConfirm={() => submit(true)}
      />
    </Modal>
  );
}
