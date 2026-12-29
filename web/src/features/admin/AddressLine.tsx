import { usePublicAddress, type Pc } from "../../api/admin";
import { Button } from "../../components/Button";
import { Tag } from "../../components/Tag";
import { toastInfo, toastSuccess } from "../../components/toast";
import { formatCount } from "../../lib/format";

const LINE = "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-mut";

/**
 * PC 목록 위의 한 줄: 다른 PC가 여는 앱 주소. 열리지 않으면 까닭과 할 일을 대신 적는다.
 * 등록은 브라우저가 주소마다 따로 가지므로, 주소가 바뀌기 전에 등록한 PC가 있으면 다시 등록하라고 알린다.
 */
export function AddressLine({ pcs }: { pcs: readonly Pc[] | undefined }) {
  const { data: a } = usePublicAddress();
  if (!a || a.state === "checking") return <p className={LINE}>등록한 PC에서만 앱을 열 수 있어요.</p>;
  if (a.localPortExposed)
    return (
      <p role="alert" className={LINE}>
        <Tag tone="red">위험</Tag>메인 PC 전용 주소가 인터넷에 열려 있어요. 메인 PC의 Tailscale serve와 Funnel 설정을 바로 끄세요.
      </p>
    );
  if (a.state === "off") return <p className={LINE}>지금은 메인 PC에서만 쓸 수 있어요. 다른 PC는 앱 주소를 켠 뒤에 등록해요.</p>;
  if (a.state !== "on" || !a.url)
    return (
      <p className={LINE}>
        <Tag tone="yellow">다른 PC에서 못 열어요</Tag>
        {a.message}
      </p>
    );
  const url = a.url;
  const left = a.changedAt === null ? 0 : (pcs ?? []).filter((p) => p.registeredAt !== null && Date.parse(p.registeredAt) < Date.parse(a.changedAt!)).length;
  const copy = () => navigator.clipboard.writeText(url).then(() => toastSuccess("앱 주소를 복사했어요."), () => toastInfo("복사하지 못했어요. 주소를 직접 골라 복사하세요."));
  return (
    <div className={LINE}>
      앱 주소
      <span translate="no" className="min-w-0 truncate font-bold text-ink2 select-all">
        {url.replace(/^https:\/\//, "").replace(/\/$/, "")}
      </span>
      <Button size="sm" onClick={() => void copy()}>
        주소 복사
      </Button>
      {left > 0 && <Tag tone="yellow">주소가 바뀌었어요. {formatCount(left)}대를 다시 등록하세요.</Tag>}
    </div>
  );
}
