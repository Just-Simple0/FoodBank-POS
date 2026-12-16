import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { refreshAdmin, revokeDevice, unblockDevice, useUserDevices, type AdminUser } from "../../api/admin";
import { myDevicesKey, type Device } from "../../api/me";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Modal } from "../../components/Modal";
import { Tag } from "../../components/Tag";
import { toastError, toastSuccess } from "../../components/toast";
import { formatDateTime } from "../../lib/format";

function DeviceStatus({ d }: { d: Device }) {
  if (d.current) return <Tag tone="leaf">지금 쓰는 기기</Tag>;
  if (d.status === "active") return <Tag>등록됨</Tag>;
  if (d.status === "pending") return <Tag tone="grain">등록 대기</Tag>;
  if (d.blocked) return <Tag tone="danger">막아 둠</Tag>;
  return <Tag>해제됨</Tag>;
}

/**
 * 한 계정의 기기. 해제하면 그 기기로는 들어오지 못하고, 다시 허용하기 전까지 자동 등록도 되지 않는다
 * (잃어버린 기기를 막는 용도. 예전 앱의 강제 로그아웃 자리).
 */
export function DevicesDialog({ user, open, onOpenChange }: { user: AdminUser; open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const devices = useUserDevices(open ? user.id : null);
  const [target, setTarget] = useState<Device | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const name = user.displayName?.trim() || user.login;

  async function unblock(d: Device) {
    setBusy(d.id);
    try {
      await unblockDevice(d.id);
      toastSuccess(`${d.name}을(를) 다시 허용했어요. 다음에 접속할 때 자리가 있으면 등록돼요.`);
    } catch (err) {
      toastError(err);
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  /** 관리 화면과, 본인 기기면 '내 정보'의 기기 목록도 다시 받는다. */
  const refresh = () => Promise.all([refreshAdmin(qc), qc.invalidateQueries({ queryKey: myDevicesKey })]);

  return (
    <>
      <Modal open={open} onOpenChange={onOpenChange} title={`${name}의 기기`} className="w-[min(94vw,40rem)]" footer={<Button onClick={() => onOpenChange(false)}>닫기</Button>}>
        {devices.isPending ? (
          <p className="text-ink-soft">불러오는 중…</p>
        ) : devices.isError ? (
          <p role="alert" className="text-danger">
            기기 목록을 불러오지 못했어요. 잠시 뒤 다시 열어 보세요.
          </p>
        ) : devices.data.length === 0 ? (
          <p className="text-ink-soft">아직 접속한 기기가 없어요.</p>
        ) : (
          <ul className="divide-y divide-line rounded-panel border border-line">
            {devices.data.map((d) => (
              <li key={d.id} id={`device-${d.id}`} tabIndex={-1} className="outline-none focus-visible:ring-2 focus-visible:ring-leaf flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p translate="no" className="font-semibold break-all">
                    {d.name}
                  </p>
                  <p className="num text-[13px] text-ink-soft">
                    {d.os || "-"} · 마지막 접속 {formatDateTime(d.lastSeen)}
                  </p>
                </div>
                <DeviceStatus d={d} />
                {!d.current && d.status !== "revoked" && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${d.name} 해제`}
                    onClick={() => {
                      setTarget(d);
                      setConfirmOpen(true);
                    }}
                  >
                    해제
                  </Button>
                )}
                {d.blocked && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${d.name} 다시 허용`}
                    pending={busy === d.id}
                    disabled={busy !== null && busy !== d.id}
                    onClick={() => unblock(d)}
                  >
                    다시 허용
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Modal>
      {target && (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title={`${target.name} 해제`}
          description="이 기기로는 더 들어오지 못해요. 다시 쓰게 하려면 여기서 '다시 허용'을 누르세요."
          confirmLabel="기기 해제"
          destructive
          onConfirm={async () => {
            try {
              await revokeDevice(target.id);
              toastSuccess(`${target.name}을(를) 해제했어요.`);
            } finally {
              await refresh();
            }
          }}
          // 해제 버튼이 사라지므로 그 기기 줄로 초점을 돌린다.
          restoreFocus={() => document.getElementById(`device-${target.id}`)?.focus()}
        />
      )}
    </>
  );
}
