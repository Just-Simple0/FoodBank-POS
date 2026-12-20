import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { checkUpdate, refreshAdmin, startUpdate, useUpdateInfo, type UpdateInfo } from "../../api/admin";
import { Button } from "../../components/Button";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { toastError, toastInfo, toastSuccess } from "../../components/toast";
import { formatDateTime } from "../../lib/format";
import { updateRunText } from "./labels";
import { Panel } from "./ui";
import { josa } from "../../lib/josa";
import { Note } from "../../components/Note";

/**
 * 프로그램 버전과 업데이트(설계 6장). 서버가 하루 한 번 새 버전을 확인해 알림을 남기고, 여기서 바로 확인할 수도 있다.
 * 자동으로 업데이트하지 않는다. .exe로 설치한 메인 PC는 이 화면에서 시작한다. 설치 파일로 깐 곳이 아니면(개발 PC 등) 안내만 보인다.
 */
export function UpdatePanel() {
  const qc = useQueryClient();
  const info = useUpdateInfo();
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState(false);

  const d = info.data;
  if (d === null) return null; // 업데이트 안내를 모르는 서버
  if (info.isPending) return null;

  async function check() {
    setChecking(true);
    try {
      const r = await checkUpdate();
      qc.setQueryData(["admin", "update"], r);
      if (r.checkError) toastError(null, `새 버전을 확인하지 못했어요. 메인 PC의 인터넷 연결을 확인하세요. (${r.checkError})`);
      else if (r.newer) toastInfo(`새 버전 ${josa(r.latest ?? "", "이/가")} 있어요.`);
      else toastSuccess("최신 버전이에요.");
    } catch (err) {
      toastError(err);
    } finally {
      setChecking(false);
      await refreshAdmin(qc);
    }
  }

  async function start() {
    const r = await startUpdate();
    qc.setQueryData(["admin", "update"], r);
    toastInfo("업데이트를 시작했어요. 몇 분 동안 앱이 멈췄다가 다시 켜져요.");
  }

  return (
    <Panel title="프로그램 버전" description="새 버전은 서버가 하루 한 번 확인해 알려 줘요. 자동으로 바꾸지는 않아요.">
      {info.isError && !d ? (
        <p role="alert" className="text-red">
          버전 정보를 불러오지 못했어요. 잠시 뒤 다시 열어 보세요.
        </p>
      ) : d ? (
        <Body d={d} stale={info.isError} checking={checking} onCheck={check} onStart={() => setConfirm(true)} />
      ) : null}
      {d && (
        <ConfirmDialog
          open={confirm}
          onOpenChange={setConfirm}
          title={`${josa(d.latest ?? "새 버전", "(으)로")} 업데이트할까요?`}
          description={
            <>
              업데이트하는 동안(보통 몇 분) 모든 PC에서 앱을 쓸 수 없어요. 손님 응대가 없을 때 하세요.
              <br />
              먼저 백업을 하고, 새 버전이 제대로 켜지지 않으면 지금 버전으로 되돌려요.
            </>
          }
          confirmLabel="업데이트 시작"
          onConfirm={start}
        />
      )}
    </Panel>
  );
}

function Body({ d, stale, checking, onCheck, onStart }: { d: UpdateInfo; stale: boolean; checking: boolean; onCheck: () => void; onStart: () => void }) {
  const run = d.run;
  return (
    <div className="space-y-3" aria-live="polite">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[15px]">
        <dt className="text-mut">지금 버전</dt>
        <dd className="num font-semibold">{d.current}</dd>
        <dt className="text-mut">최신 버전</dt>
        <dd className="num">
          {d.latest ? (
            <>
              <span className="font-semibold">{d.latest}</span>
              {d.newer ? <span className="ml-2 font-semibold text-pine">새 버전 있음</span> : <span className="ml-2 text-mut">최신이에요</span>}
            </>
          ) : (
            <span className="text-mut">{d.checkError ? "확인하지 못했어요" : "아직 확인 안 함"}</span>
          )}
          {d.checkedAt && <span className="ml-2 text-sm text-mut">({formatDateTime(d.checkedAt)} 확인)</span>}
        </dd>
      </dl>

      {d.running ? (
        <Note tone="yellow">
          {josa(run?.to ?? "새 버전", "(으)로")} 업데이트하는 중이에요. 앱이 잠깐 멈췄다가 다시 켜지면 결과가 여기 보여요.
          {stale && " (지금은 서버가 멈춰 있어요. 잠시만 기다리세요.)"}
        </Note>
      ) : (
        run && run.state === "done" && (
          <p className={run.ok ? "text-mut" : "font-medium text-red"} role={run.ok ? undefined : "alert"}>
            {updateRunText(run, d.current)}
          </p>
        )
      )}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="quiet" pending={checking} disabled={d.running} onClick={onCheck}>
          지금 확인
        </Button>
        {d.newer && d.mode === "screen" && (
          <Button size="sm" disabled={d.running || checking} onClick={onStart}>
            {josa(d.latest ?? "새 버전", "(으)로")} 업데이트
          </Button>
        )}
      </div>
      {d.newer && d.mode === "unavailable" && (
        <p className="text-sm text-mut">이 PC는 설치 파일(.exe)로 깐 메인 PC가 아니라서 여기서 업데이트할 수 없어요.</p>
      )}
    </div>
  );
}
