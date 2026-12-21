import { useEffect, useRef, useState } from "react";
import { TODAY_CARDS, TODAY_EXTRAS, useSaveToday, type TodayExtra, type TodaySettings } from "../../api/dashboard";
import { Button } from "../../components/Button";
import { Switch } from "../../components/Check";
import { Modal } from "../../components/Modal";
import { toastError, toastSuccess } from "../../components/toast";

const OPTIONS: Record<TodayExtra, { title: string; text: string }> = {
  month: { title: "이번 달 방문", text: "이번 달 온 고객 수와 지원 고객 대비 방문률" },
  idle: { title: "오래 안 온 지원 고객", text: "지원 중인데 3개월 넘게 오지 않은 고객 수와 이름" },
  life: { title: "이번 분기 생명사랑", text: "이번 분기에 생명사랑을 받은 고객 수" },
};

/** 오늘 설정(#49). 켠 카드는 내 계정에만 저장된다. */
export function TodaySettingsDialog({
  open,
  onOpenChange,
  settings,
  manager,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  settings: TodaySettings;
  manager: boolean;
  restoreFocus: () => void;
}) {
  const [on, setOn] = useState<TodayExtra[]>(settings.extras);
  const [reset, setReset] = useState(false);
  const save = useSaveToday();
  const first = useRef<HTMLButtonElement>(null);

  // 열 때마다 지금 설정에서 시작한다.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setOn(settings.extras);
      setReset(false);
    }
  }

  const busy = useRef(false);
  async function submit() {
    if (busy.current) return;
    busy.current = true;
    // 켜 둔 카드는 옮겨 둔 순서 그대로, 새로 켠 카드는 뒤에. 처음 자리로면 처음 순서로.
    const added = TODAY_EXTRAS.filter((k) => on.includes(k) && !settings.extras.includes(k));
    const extras = reset ? TODAY_EXTRAS.filter((k) => on.includes(k)) : [...settings.extras.filter((k) => on.includes(k)), ...added];
    try {
      await save.mutateAsync(reset ? { extras, order: [...TODAY_CARDS] } : { extras });
      toastSuccess("오늘 설정을 저장했어요.");
      onOpenChange(false);
    } catch (err) {
      toastError(err, "오늘 설정을 저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.");
    } finally {
      busy.current = false;
    }
  }

  const latest = useRef(submit);
  useEffect(() => {
    latest.current = submit;
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      void latest.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <Modal
      open={open}
      // 저장하는 동안에는 닫지 않는다(실패했는데 닫혀 있으면 고른 것을 잃는다).
      onOpenChange={(o) => {
        if (!busy.current) onOpenChange(o);
      }}
      title="오늘 설정"
      description="내 오늘 화면에 더 보일 카드를 골라요. 다른 직원의 화면은 그대로예요."
      closeButton
      className="w-[min(92vw,600px)]"
      initialFocus={() => first.current}
      restoreFocus={restoreFocus}
      footer={
        <>
          <Button keys={["Esc"]} disabled={save.isPending} onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button variant="primary" keys={["Ctrl", "Enter"]} pending={save.isPending} onClick={() => void submit()}>
            저장
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <section className="flex flex-col gap-2">
          <h3 className="text-[13.5px] text-mut">늘 보이는 카드</h3>
          <p className="rounded-ctl bg-surface2 px-3.5 py-2.5 text-[14px]">
            이용 고객 수 · 오늘 제공된 물품 · {manager ? "승인 요청" : "내 요청"} · 최근 상품 내역 · 임박 기준일 · 알림
          </p>
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-[13.5px] text-mut">더 볼 카드</h3>
          {TODAY_EXTRAS.map((k, i) => (
            <Switch
              key={k}
              ref={i === 0 ? first : undefined}
              checked={on.includes(k)}
              onChange={(v) => setOn(v ? [...on, k] : on.filter((x) => x !== k))}
              className="w-full flex-row-reverse justify-between gap-4! rounded-note! bg-surface2 px-4 py-3"
            >
              <span className="min-w-0">
                <b className="block text-[15.5px] text-ink">{OPTIONS[k].title}</b> <small className="block text-[13px] text-mut">{OPTIONS[k].text}</small>
              </span>
            </Switch>
          ))}
        </section>
        <section className="flex flex-col gap-2">
          <h3 className="text-[13.5px] text-mut">카드 자리</h3>
          <div className="flex items-center justify-between gap-3 rounded-ctl bg-surface2 py-2.5 pr-2.5 pl-3.5 text-[14px]">
            <span aria-live="polite">{reset ? "저장하면 처음 자리로 돌아가요." : "오늘 화면에서 카드 제목 왼쪽 손잡이를 끌어 옮겨요."}</span>
            <Button size="sm" icon="undo" onClick={() => setReset(true)}>
              처음 자리로
            </Button>
          </div>
        </section>
      </div>
    </Modal>
  );
}
