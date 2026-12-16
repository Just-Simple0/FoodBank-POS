import { Toaster as Sonner } from "sonner";

/** 화면 아래 가운데에 짧은 결과 안내. 오류는 닫을 때까지 남는다(toastError). */
export function Toaster() {
  return (
    <Sonner
      position="bottom-center"
      gap={8}
      offset={20}
      containerAriaLabel="알림"
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-[min(92vw,24rem)] items-start gap-3 rounded-panel bg-ink px-4 py-3 text-[15px] text-white shadow-[0_8px_24px_-8px_rgb(27_35_30/0.45)]",
          title: "font-semibold",
          description: "text-white/80",
          error: "!bg-danger-strong",
          closeButton: "!static order-last ml-auto !border-0 !bg-transparent !text-white/80",
        },
      }}
    />
  );
}
