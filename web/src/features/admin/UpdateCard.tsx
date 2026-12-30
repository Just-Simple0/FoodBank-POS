import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { checkUpdate, refreshAdmin, startUpdate, type UpdateInfo } from "../../api/admin";
import { meKey } from "../../api/me";
import { useMeClient } from "../../app/activeMe";
import { markUpdateStarted, startedHere } from "../../app/autoRenew";
import { Button, Spinner } from "../../components/Button";
import { Switch } from "../../components/Check";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { ErrorBox } from "../../components/ErrorBox";
import { Tag } from "../../components/Tag";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { josa } from "../../lib/josa";
import { ChangesDialog } from "../changes/ChangesDialog";
import { BeforeUpdate } from "./BeforeUpdate";
import { shortWhen, updateRunText } from "./labels";
import { Card, Hint, Quiet, Skeleton } from "./ui";

const CHECK_TOAST = "update-check";

interface Props {
  info: UpdateInfo | undefined;
  /** 마지막으로 물었을 때 실패했다(업데이트하는 동안 서버가 멈춰 있을 때 등). */
  failed: boolean;
  retrying: boolean;
  onRetry: () => void;
}

/**
 * 프로그램 버전과 업데이트(설계 6장, AD-13 왼쪽). 서버가 하루 한 번 새 버전을 확인해 알림을 남기고, 여기서 바로 확인할 수도 있다.
 * 저절로 업데이트하지 않는다. .exe로 설치한 메인 PC는 여기서 시작하고, 설치 파일로 깐 곳이 아니면(개발 PC 등) 안내만 보인다.
 */
export function UpdateCard({ info: d, failed, retrying, onRetry }: Props) {
  const qc = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [reading, setReading] = useState(false);
  /** 끝나면 모든 PC의 화면도 새로 고칠지. 물을 때마다 꺼짐에서 시작한다. */
  const [reload, setReload] = useState(false);
  const startRef = useRef<HTMLButtonElement>(null);
  const stateRef = useRef<HTMLDivElement>(null);

  // 이 창에서 누른 업데이트가 끝나면 1분을 기다리지 않고 내 상태를 물어, 새 화면으로 스스로 새로 고친다(app/autoRenew.ts).
  const meClient = useMeClient();
  const run = d?.run;
  useEffect(() => {
    if (run?.state !== "done" || !startedHere(run.to)) return;
    if (run.ok) void meClient.invalidateQueries({ queryKey: meKey, exact: true });
    else markUpdateStarted(null);
  }, [run?.state, run?.ok, run?.to, run?.finishedAt, meClient]);

  async function check() {
    setChecking(true);
    try {
      const r = await checkUpdate();
      qc.setQueryData(["admin", "update"], r);
      // 거듭 눌러도 같은 말이 쌓이지 않고 그 자리에서 바뀐다.
      if (r.checkError) toastError(null, `새 버전을 확인하지 못했어요. 메인 PC의 인터넷 연결을 확인하세요. (${r.checkError})`, CHECK_TOAST);
      else if (r.newer) toastInfo(`새 버전 ${josa(r.latest ?? "", "이/가")} 있어요.`, CHECK_TOAST);
      else toastSuccess("최신 버전이에요.", CHECK_TOAST);
    } catch (err) {
      toastError(err, undefined, CHECK_TOAST);
    } finally {
      setChecking(false);
      await refreshAdmin(qc);
    }
  }

  async function start() {
    const r = await startUpdate(reload);
    markUpdateStarted(r.run?.to ?? r.latest);
    qc.setQueryData(["admin", "update"], r);
    toastInfo("업데이트를 시작했어요. 몇 분 동안 앱이 멈췄다가 다시 켜져요.");
  }

  return (
    <Card
      title="프로그램 버전"
      description="새 버전은 메인 PC가 하루 한 번 확인해 알려 줘요. 저절로 바꾸지는 않아요."
      className="self-start max-[1279px]:w-full"
      aside={
        d && (
          <Button size="sm" icon="refresh" pending={checking} disabled={d.running} onClick={() => void check()}>
            지금 확인
          </Button>
        )
      }
    >
      {!d ? (
        failed ? (
          <ErrorBox title="버전 정보를 불러오지 못했어요" onRetry={onRetry} retrying={retrying} />
        ) : (
          <Skeleton rows={3} />
        )
      ) : (
        <>
          <Versions d={d} />
          <div ref={stateRef} tabIndex={-1} aria-live="polite" className="flex flex-col gap-2.5 outline-none empty:hidden">
            {d.running ? (
              <div className="flex items-start gap-2.5 rounded-note bg-warnbg2 px-3.5 py-3 text-[14.5px] text-warn2">
                <Spinner className="mt-1" />
                <span className="keep-lines min-w-0">
                  {`${josa(d.run?.to ?? "새 버전", "(으)로")} 업데이트하는 중이에요. \n앱이 잠깐 멈췄다가 다시 켜지면 결과가 여기 보여요.`}
                  {failed && " \n지금은 서버가 멈춰 있어요. 잠시만 기다리세요."}
                </span>
              </div>
            ) : (
              d.newer &&
              (d.mode === "screen" ? (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button ref={startRef} variant="primary" icon="dl" disabled={checking} onClick={() => (setReload(false), setConfirm(true))}>
                      {josa(d.latest ?? "새 버전", "(으)로")} 업데이트
                    </Button>
                    {!!d.notes?.length && <Button onClick={() => setReading(true)}>바뀌는 점</Button>}
                  </div>
                  {d.notes === null && <Hint>바뀌는 점은 아직 받지 못했어요. 그래도 업데이트할 수 있어요.</Hint>}
                  <Hint>업데이트하는 동안(보통 몇 분) 모든 PC에서 앱을 쓸 수 없어요. 응대하는 고객이 없을 때 하세요.</Hint>
                </>
              ) : (
                <Quiet>이 PC는 설치 파일(.exe)로 깐 메인 PC가 아니라서 여기서 업데이트할 수 없어요.</Quiet>
              ))
            )}
          </div>
          <ChangesDialog open={reading} onClose={() => setReading(false)} title={`${d.latest ?? "새 버전"}에서 바뀌는 점`} versions={d.notes ?? []} />
          <ConfirmDialog
            open={confirm}
            onOpenChange={setConfirm}
            title={`${josa(d.latest ?? "새 버전", "(으)로")} 업데이트할까요?`}
            description={
              <span className="keep-lines">
                {"업데이트하는 동안(보통 몇 분) 모든 PC에서 앱을 쓸 수 없어요. \n응대하는 고객이 없을 때 하세요. \n먼저 백업을 하고, 새 버전이 제대로 켜지지 않으면 지금 버전으로 되돌려요."}
              </span>
            }
            wide
            confirmLabel="업데이트 시작"
            onConfirm={start}
            // 시작하면 누른 단추가 사라진다. 진행 안내로 옮긴다.
            restoreFocus={() => (startRef.current ?? stateRef.current)?.focus()}
          >
            <div className="flex min-h-[150px] flex-col gap-4">
              <BeforeUpdate open={confirm} />
              <div>
                <Switch checked={reload} onChange={setReload}>
                  끝나면 모든 PC 자동 새로고침
                </Switch>
                <p className="mt-1.5 text-[12.5px] leading-normal text-mut">
                  {reload ? "다른 PC도 새 화면으로 저절로 바뀌어요. 적다 만 것이 있으면 저장할 때까지 기다려요." : "이 화면만 저절로 바뀌고, 다른 PC에는 「새 버전으로 새로 고침」 단추가 보여요."}
                </p>
              </div>
            </div>
          </ConfirmDialog>
        </>
      )}
    </Card>
  );
}

/** 1.0.0 전은 베타다. 업데이트가 숫자 세 칸만 읽으므로 번호에는 붙이지 않는다. */
const isBeta = (v: string) => v.startsWith("0.");

function Versions({ d }: { d: UpdateInfo }) {
  const run = d.run?.state === "done" ? d.run : null;
  return (
    <>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-y-2.5 text-[15px] [&_dd]:flex [&_dd]:flex-wrap [&_dd]:items-center [&_dd]:gap-x-2 [&_dd]:gap-y-1 [&_dt]:text-[14px] [&_dt]:text-mut">
        <dt>지금 버전</dt>
        <dd className="num">
          <b>{d.current}</b>
          {isBeta(d.current) && <Tag>베타</Tag>}
        </dd>
        <dt>최신 버전</dt>
        <dd className="num">
          {d.latest ? (
            <>
              <b>{d.latest}</b>
              {isBeta(d.latest) && <Tag>베타</Tag>}
              {d.newer ? <Tag tone="yellow">새 버전 있음</Tag> : <Tag tone="green">최신이에요</Tag>}
            </>
          ) : (
            <span className="text-mut">{d.checkError ? "확인하지 못했어요" : "아직 확인 안 함"}</span>
          )}
          {d.checkedAt && <span className="text-[13.5px] text-mut">({shortWhen(d.checkedAt)} 확인)</span>}
        </dd>
        {run?.ok && (
          <>
            <dt>지난 업데이트</dt>
            <dd className="num">
              {run.from !== run.to && d.current === run.to ? `${run.from} → ${run.to} 마침` : "업데이트할 새 버전이 없었어요"}
              {run.finishedAt && <span className="text-[13.5px] text-mut">· {shortWhen(run.finishedAt)}</span>}
            </dd>
          </>
        )}
      </dl>
      {run && !run.ok && !d.running && (
        <p role="alert" className="num text-[14px] font-semibold break-words text-red">
          {updateRunText(run, d.current)}
        </p>
      )}
    </>
  );
}
