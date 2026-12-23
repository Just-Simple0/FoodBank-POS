import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useMyDevices, useRevokeMyDevice, type Device } from "../../api/me";
import { useActiveMe } from "../../app/Gate";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { DataTable } from "../../components/DataTable";
import { ErrorBox } from "../../components/ErrorBox";
import { Icon } from "../../components/Icon";
import { Kbd } from "../../components/Kbd";
import { Note } from "../../components/Note";
import { Tag } from "../../components/Tag";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatDateTime, formatDay, todayKst } from "../../lib/format";
import { osName } from "../../lib/osName";
import { withFallback } from "../stats/messages";
import { Card } from "./Card";

function DeviceStatus({ d }: { d: Device }) {
  if (d.current) return <Tag tone="green">지금 쓰는 기기</Tag>;
  if (d.status === "active") return <Tag>등록됨</Tag>;
  if (d.status === "pending") return <Tag tone="yellow">등록 대기</Tag>;
  if (d.blocked) return <Tag tone="red">책임자가 해제</Tag>;
  return <Tag>해제됨</Tag>;
}

const canRevoke = (d: Device) => !d.current && d.status !== "revoked";

/** 내 기기(ME-04)와 해제(ME-06). 메인 PC에서만 쓰는 직원은 기기가 없어 안내만 보인다. */
export function DevicesCard() {
  const me = useActiveMe();
  const mainPcOnly = me.user.mainPcOnly;
  const devices = useMyDevices(!mainPcOnly);
  const revoke = useRevokeMyDevice();
  const focusRows = useRef<((id?: string) => boolean | void) | null>(null);
  // 닫히는 동안에도 제목이 비지 않게, 고른 기기는 창이 닫혀도 그대로 둔다.
  const [target, setTarget] = useState<Device | null>(null);
  const [asking, setAsking] = useState(false);

  const columns = useMemo<ColumnDef<Device>[]>(
    () => [
      {
        id: "name",
        accessorKey: "name",
        header: "기기 이름",
        cell: ({ row: { original: d } }) => (
          <span translate="no" className={d.status === "revoked" ? "font-semibold break-all" : "font-bold break-all"}>
            {d.name}
          </span>
        ),
      },
      { id: "os", accessorKey: "os", header: "운영체제", meta: { className: "max-[1559px]:hidden" }, cell: ({ row }) => <span className="text-mut">{osName(row.original.os)}</span> },
      { id: "status", header: "상태", enableSorting: false, cell: ({ row }) => <DeviceStatus d={row.original} /> },
      {
        id: "lastSeen",
        accessorFn: (d) => (d.current ? "9" : d.lastSeen),
        header: "마지막 접속",
        cell: ({ row: { original: d } }) => <span className="num whitespace-nowrap">{d.current ? "지금" : formatDateTime(d.lastSeen)}</span>,
      },
      {
        id: "firstSeen",
        accessorKey: "firstSeen",
        header: "처음 접속",
        meta: { className: "max-[1759px]:hidden" },
        cell: ({ row }) => <span className="num whitespace-nowrap text-mut">{formatDay(todayKst(new Date(row.original.firstSeen)))}</span>,
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => <span className="sr-only">기기 해제</span>,
        meta: { align: "right", className: "w-[132px]" },
        // 고른 줄(또는 마우스가 올라간 줄)에만 보인다.
        cell: ({ row: { original: d } }) =>
          canRevoke(d) && (
            <span className="invisible inline-flex group-hover/row:visible group-data-active/row:visible">
              <Button
                size="sm"
                variant="danger-soft"
                keys={["Delete"]}
                aria-label={`${d.name} 해제`}
                onClick={() => {
                  setTarget(d);
                  setAsking(true);
                }}
              >
                해제
              </Button>
            </span>
          ),
      },
    ],
    [],
  );

  if (mainPcOnly)
    return (
      <Card title="내 기기">
        <p className="flex items-start gap-2.5 rounded-ctl bg-surface2 px-4 py-3.5 text-[14.5px] leading-[1.55] text-ink2">
          <Icon name="info" size={20} className="mt-0.5 text-pine" />
          메인 PC에서만 쓰는 계정이라 등록된 기기가 없어요. 내 기기로도 쓰려면 책임자에게 Tailscale 계정을 만들어 달라고 하세요.
        </p>
      </Card>
    );

  const active = devices.data?.filter((d) => d.status === "active").length;
  const limit = `기기는 ${me.maxDevices}대까지 등록돼요.`;
  return (
    <Card
      title="내 기기"
      description={active === undefined ? limit : `${limit} 지금 ${active}대가 등록돼 있어요. 쓰지 않는 기기를 해제하면 책임자에게 알림이 가요.`}
      className="min-h-[320px] flex-1"
    >
      {me.pin && <Note className="shrink-0">지금은 메인 PC에서 들어와 있어요. 메인 PC는 여럿이 함께 쓰는 기기라 이 목록에 없어요.</Note>}
      {devices.isError && !devices.data ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
          <ErrorBox title="기기 목록을 불러오지 못했어요" onRetry={() => void devices.refetch()} retrying={devices.isFetching} />
        </div>
      ) : (
        // 카드 안의 표라 그림자 대신 옅은 선으로 두른다.
        <div className="flex min-h-0 flex-1 flex-col [&>div]:border [&>div]:border-line [&>div]:shadow-none">
          <DataTable
            fill
            label="내 기기 목록"
            columns={columns}
            data={devices.data}
            getRowId={(d) => String(d.id)}
            loading={devices.isPending}
            refreshing={devices.isFetching}
            empty="등록된 기기가 없어요."
            rowNav
            rowClass={(d) => (d.status === "revoked" ? "text-dis [&_.text-mut]:text-dis" : undefined)}
            onRowKey={(e, d) => {
              if (e.key !== "Delete") return;
              e.preventDefault();
              if (e.repeat) return;
              if (d.current) toastError(null, "지금 쓰는 기기는 해제할 수 없어요.", "device-current");
              else if (canRevoke(d)) {
                setTarget(d);
                setAsking(true);
              }
            }}
            focusRowsRef={focusRows}
            footHint={
              <span className="flex items-center gap-1">
                <Kbd keys={["↑", "↓"]} /> 옮기기
                {/* 해제할 수 있는 기기가 있을 때만 알린다(지금 쓰는 기기 하나뿐이면 누를 일이 없다). */}
                {devices.data?.some(canRevoke) && (
                  <>
                    {" "}
                    · <Kbd keys={["Delete"]} /> 해제
                  </>
                )}
              </span>
            }
            countText={active === undefined ? undefined : `등록 ${active}대 · ${me.maxDevices}대까지`}
          />
        </div>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={target ? `${target.name} 기기를 해제할까요?` : ""}
        // 스스로 해제한 기기는 막히지 않는다(막는 것은 책임자의 해제뿐). 접속하면 자리가 있을 때 서버가 다시 등록한다.
        description="해제하면 등록된 기기에서 빠져 한 자리가 비어요. 그 기기로 다시 접속하면 자리가 있을 때 다시 등록돼요. 책임자에게 알림이 가요."
        confirmLabel="기기 해제"
        destructive
        // 해제하면 단추가 사라지므로 늘 그 기기의 줄로 돌아간다.
        restoreFocus={() => focusRows.current?.(String(target?.id))}
        onConfirm={async () => {
          if (!target) return;
          try {
            await revoke.mutateAsync(target.id);
            toastSuccess(`${target.name} 기기를 해제했어요.`);
          } catch (err) {
            // 다른 곳에서 이미 해제된 경우: 목록이 새로 바뀌니 창을 닫고 알려 준다.
            if (!(err instanceof ApiError && err.code === "DEVICE_NOT_FOUND")) throw withFallback(err, "기기를 해제하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
            toastInfo(`${target.name} 기기는 이미 해제돼 있어요.`);
          }
        }}
      />
    </Card>
  );
}
