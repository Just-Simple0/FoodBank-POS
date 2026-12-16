import type { ReactNode } from "react";
import { PageHeader } from "../components/PageHeader";
import { useActiveMe } from "./Gate";

/** 관리직 화면. 숨기는 것은 보조이고, 실제로 막는 것은 API다. */
export function RequireManager({ children }: { children: ReactNode }) {
  const me = useActiveMe();
  if (me.user.role !== "manager") {
    return <PageHeader title="관리직만 볼 수 있어요" description="필요하면 관리직에게 요청하세요." />;
  }
  return <>{children}</>;
}
