import type { AutoBackup } from "../../api/dashboard";
import { Icon, type IconName } from "../../components/Icon";
import { cn } from "../../lib/cn";
import { useToday } from "../../lib/useToday";
import { autoBackupText } from "./labels";

const LOOK: Record<AutoBackup["state"], [IconName, string]> = {
  off: ["alert", "bg-warnbg2 text-warn"],
  none: ["info", "bg-surface2 text-mut"],
  running: ["refresh", "bg-surface2 text-ink2"],
  ok: ["check", "bg-mint2 text-pine"],
  failed: ["alert", "bg-redbg text-red"],
  missed: ["alert", "bg-warnbg2 text-warn"],
};

/** 마지막 자동 백업 한 줄(#106). 오늘 화면의 알림 카드와 데이터 관리가 같은 줄을 보인다. */
export function BackupLine({ b, className }: { b: AutoBackup; className?: string }) {
  const [icon, look] = LOOK[b.state];
  // 화면을 연 채 자정을 넘기면 「오늘」이 「어제」로 바뀌게.
  const [today] = useToday();
  return (
    <p role="status" className={cn("num flex items-start gap-2 rounded-ctl px-3 py-2.5 text-[13.5px] leading-[1.45]", look, className)}>
      <Icon name={icon} size={16} className="mt-px" />
      <span className="keep-lines min-w-0">{autoBackupText(b, today)}</span>
    </p>
  );
}
