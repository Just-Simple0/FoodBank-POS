import { useNavigate } from "react-router";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { PageHeader } from "../components/PageHeader";
import { FillPage } from "../components/SidePanel";

/** 없는 주소(AC-11). 앱 안의 일이라 옆 줄은 그대로 두고, 다른 탭의 빈 상태와 같은 모양으로 알린다. */
export function NotFound() {
  const navigate = useNavigate();
  return (
    <FillPage>
      <PageHeader title="없는 화면" />
      <div className="flex min-h-0 flex-1 items-center justify-center rounded-panel bg-surface p-6 shadow-card">
        <EmptyState
          title="없는 화면이에요"
          action={
            <Button autoFocus variant="primary" keys={["Enter"]} onClick={() => void navigate("/")}>
              오늘 화면으로
            </Button>
          }
        >
          주소가 바뀌었거나 잘못 입력됐어요.
        </EmptyState>
      </div>
    </FillPage>
  );
}
