import { useState } from "react";
import { useActiveMe } from "../../app/activeMe";
import { Button } from "../../components/Button";
import { toastError } from "../../components/toast";
import { ChangesDialog } from "../changes/ChangesDialog";
import { useChanges, type Changes } from "../changes/useChanges";
import { Card } from "./Card";

/** 지난 버전까지의 바뀐 점을 언제든 다시 보는 자리. */
export function ChangesCard() {
  const { news } = useActiveMe();
  const { load, markSeen } = useChanges();
  const [shown, setShown] = useState<Changes | null>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);

  async function show() {
    setPending(true);
    try {
      setShown(await load());
      setOpen(true);
    } catch (err) {
      toastError(err);
    } finally {
      setPending(false);
    }
  }

  return (
    <Card title="바뀐 점" description="업데이트하면서 달라진 것을 버전마다 다시 볼 수 있어요.">
      <Button className="self-start" pending={pending} onClick={() => void show()}>
        바뀐 점 보기
      </Button>
      {shown && (
        <ChangesDialog
          open={open}
          onClose={() => {
            setOpen(false);
            if (news) void markSeen(shown.current);
          }}
          title="바뀐 점"
          versions={shown.versions}
        />
      )}
    </Card>
  );
}
