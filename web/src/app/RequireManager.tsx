import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { FillPage } from "../components/SidePanel";
import { useDocumentTitle } from "../lib/useDocumentTitle";
import { useActiveMe } from "./Gate";

/** 책임자 화면. 숨기는 것은 보조이고, 실제로 막는 것은 API다. */
export function RequireManager({ children }: { children: ReactNode }) {
  const me = useActiveMe();
  return me.user.role === "manager" ? <>{children}</> : <ManagersOnly />;
}

function ManagersOnly() {
  const navigate = useNavigate();
  useDocumentTitle("책임자만 볼 수 있어요");
  return (
    <FillPage>
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 rounded-panel bg-surface p-6 text-center shadow-card">
        <Icon name="lock" size={40} className="text-forest" />
        <h1 className="text-[17px] font-bold text-forest">책임자만 볼 수 있어요</h1>
        <p className="mb-1 text-[14px] text-mut">필요하면 책임자에게 요청하세요.</p>
        <Button autoFocus onClick={() => void navigate("/")}>
          오늘로 가기
        </Button>
      </div>
    </FillPage>
  );
}
