import { createColumnHelper } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { ApiError } from "../api/client";
import { displayNameOf, ROLE_LABEL, useMyDevices, useRevokeMyDevice, type Device } from "../api/me";
import { useActiveMe } from "../app/Gate";
import { PinChangeForm } from "../app/PinScreens";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DataTable } from "../components/DataTable";
import { PageHeader, Section } from "../components/PageHeader";
import { Tag } from "../components/Tag";
import { toastSuccess } from "../components/toast";
import { MyApprovals } from "../features/me/MyApprovals";
import { formatDateTime } from "../lib/format";

const col = createColumnHelper<Device>();

function DeviceStatus({ d }: { d: Device }) {
  if (d.current) return <Tag tone="leaf">지금 쓰는 기기</Tag>;
  if (d.status === "active") return <Tag>등록됨</Tag>;
  if (d.status === "pending") return <Tag tone="grain">등록 대기</Tag>;
  if (d.blocked) return <Tag tone="danger">관리직이 해제</Tag>;
  return <Tag>해제됨</Tag>;
}

export function MePage() {
  const me = useActiveMe();
  const devices = useMyDevices();
  const revoke = useRevokeMyDevice();
  // 닫히는 동안에도 제목이 비지 않게, 고른 기기는 창이 닫혀도 그대로 둔다.
  const [target, setTarget] = useState<Device | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const columns = useMemo(
    () => [
      col.accessor("name", { header: "기기 이름", cell: (c) => (
          <span translate="no" className="font-semibold break-all">
            {c.getValue()}
          </span>
        ),
      }),
      col.accessor("os", { header: "운영체제", cell: (c) => c.getValue() || "-" }),
      col.display({ id: "status", header: "상태", cell: (c) => <DeviceStatus d={c.row.original} /> }),
      col.accessor("lastSeen", {
        header: "마지막 접속",
        cell: (c) => <span className="num">{formatDateTime(c.getValue())}</span>,
        sortingFn: "datetime",
      }),
      col.accessor("firstSeen", {
        header: "처음 접속",
        cell: (c) => <span className="num">{formatDateTime(c.getValue())}</span>,
        sortingFn: "datetime",
      }),
      col.display({
        id: "actions",
        header: () => <span className="sr-only">기기 해제</span>,
        meta: { align: "right" },
        cell: (c) => {
          const d = c.row.original;
          if (d.current || d.status === "revoked") return null;
          return (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setTarget(d);
                setConfirmOpen(true);
              }}
              aria-label={`${d.name} 해제`}
            >
              해제
            </Button>
          );
        },
      }),
    ],
    [],
  );

  const activeCount = devices.data?.filter((d) => d.status === "active").length;

  return (
    <>
      <PageHeader title="내 정보" />

      <Section title="계정">
        <dl className="grid max-w-xl grid-cols-[7rem_1fr] gap-x-4 gap-y-2.5 rounded-panel border border-line bg-paper px-5 py-4">
          <dt className="text-ink-soft">이름</dt>
          <dd className="font-semibold">{displayNameOf(me)}</dd>
          <dt className="text-ink-soft">Tailscale 계정</dt>
          {me.user.mainPcOnly ? (
            <dd className="text-ink-soft">없음 · 메인 PC에서만 쓰는 계정</dd>
          ) : (
            <dd translate="no" className="break-all">
              {me.user.login}
            </dd>
          )}
          <dt className="text-ink-soft">역할</dt>
          <dd>{ROLE_LABEL[me.user.role]}</dd>
          <dt className="text-ink-soft">지금 기기</dt>
          <dd translate="no" className="break-all">
            {me.device.name}
          </dd>
        </dl>
      </Section>

      {me.user.pinSet && (
        <Section title="PIN" description="메인 PC에서 나를 고른 뒤 넣는 숫자 6자리예요. 다른 사람이 알게 됐으면 바꾸세요.">
          <div className="rounded-panel border border-line bg-paper px-5 py-4">
            <PinChangeForm />
          </div>
        </Section>
      )}

      {!me.user.mainPcOnly && (
      <Section
        title="내 기기"
        description={
          activeCount === undefined
            ? `기기는 ${me.maxDevices}대까지 등록돼요.`
            : `기기는 ${me.maxDevices}대까지 등록돼요. 지금 ${activeCount}대가 등록돼 있어요. 쓰지 않는 기기를 해제하면 관리직에게 알림이 가요.`
        }
      >
        {devices.isError ? (
          <div className="rounded-panel border border-line bg-paper px-5 py-8 text-center">
            <p className="text-ink-soft">{devices.error instanceof ApiError ? devices.error.message : "기기 목록을 불러오지 못했어요."}</p>
            <Button className="mt-3" size="sm" onClick={() => void devices.refetch()} pending={devices.isFetching}>
              다시 불러오기
            </Button>
          </div>
        ) : (
          <DataTable
            label="내 기기 목록"
            columns={columns}
            data={devices.data}
            getRowId={(d) => String(d.id)}
            loading={devices.isPending}
            refreshing={devices.isFetching}
            empty="등록된 기기가 없어요."
          />
        )}
      </Section>
      )}

      <Section
        title="내가 보낸 승인 요청"
        description="최근 100건까지 보여요. 관리직이 승인하거나 거부하면 결과가 여기에 나와요. 아직 처리되지 않은 요청은 취소할 수 있어요."
      >
        <MyApprovals />
      </Section>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={target ? `${target.name} 기기를 해제할까요?` : ""}
        description="해제한 기기로는 이 앱에 들어올 수 없어요. 그 기기로 다시 접속하면 자리가 있을 때 다시 등록돼요. 관리직에게 알림이 가요."
        confirmLabel="기기 해제"
        destructive
        onConfirm={async () => {
          if (!target) return;
          try {
            await revoke.mutateAsync(target.id);
            toastSuccess(`${target.name} 기기를 해제했어요.`);
          } catch (err) {
            // 다른 곳에서 이미 해제된 경우: 목록이 새로 바뀌니 창을 닫고 알려 준다.
            if (err instanceof ApiError && err.code === "DEVICE_NOT_FOUND") {
              toastSuccess(`${target.name} 기기는 이미 해제돼 있어요.`);
              return;
            }
            throw err;
          }
        }}
      />
    </>
  );
}
