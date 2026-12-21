import type { CustomerStatus } from "../../api/customers";
import { Tag } from "../../components/Tag";

/** 고객 상태 꼬리표. 색은 지원(초록)에만 써서 지원 고객이 먼저 눈에 들어오게 한다. 사망은 줄을 긋는다. */
export function StatusTag({ status }: { status: CustomerStatus }) {
  return <Tag tone={status === "지원" ? "green" : "neutral"}>{status === "사망" ? <s>{status}</s> : status}</Tag>;
}
