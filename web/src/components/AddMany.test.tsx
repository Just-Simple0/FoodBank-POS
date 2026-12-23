import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CheckPanel } from "./AddMany";

afterEach(() => vi.useRealTimers());

const none = () => {};
const panel = (over: Partial<Parameters<typeof CheckPanel>[0]>) => (
  <CheckPanel
    title="추가할 상품 점검"
    unit="건"
    listLabel="점검할 상품"
    empty="없어요"
    rows={[{ key: 1, name: "가지", meta: null, state: "ok", messages: [] }]}
    checking={false}
    saving={false}
    unsure={false}
    submitLabel="1건 추가"
    attention={null}
    editTitle={(n) => `${n}번째`}
    editor={() => null}
    onRemove={none}
    onBack={none}
    onCommit={none}
    onClose={none}
    onBarEscape={none}
    {...over}
  />
);
const go = () => screen.getByRole("button", { name: "1건 추가" });
const bad = [{ key: 1, name: "가지", meta: null, state: "error" as const, messages: ["이미 있는 바코드예요."] }];
const failed = { onRetry: none, retrying: false };

it("저장됐는지 모르는 동안에는 늦게 온 견준 결과가 있어도 앞서 보낸 것을 확인할 수 있다", () => {
  vi.useFakeTimers();
  const onCommit = vi.fn();
  const { rerender } = render(panel({ rows: bad, onCommit }));
  // 뜬 바로 뒤의 손놀림을 흘려보내는 시간이 지난 뒤에 본다
  act(() => void vi.advanceTimersByTime(1000));
  expect(go()).toBeDisabled();
  for (const late of [{ rows: bad }, { failed }, { checking: true }]) {
    onCommit.mockClear();
    rerender(panel({ unsure: true, onCommit, ...late }));
    expect(go()).toBeEnabled();
    expect(go()).not.toHaveAttribute("aria-disabled", "true");
    fireEvent.click(go());
    expect(onCommit).toHaveBeenCalledTimes(1);
    // 이때는 고치거나 뺄 수 없으니 단축키도 알리지 않는다
    expect(screen.queryByText("Delete")).not.toBeInTheDocument();
    expect(screen.getByRole("listitem")).not.toHaveAttribute("aria-keyshortcuts");
    expect(screen.getByText(/^저장됐는지 아직 몰라요\./)).toBeInTheDocument();
    expect(screen.queryByText(/^아직 저장 전이에요/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "다시 살펴보기" })).not.toBeInTheDocument();
  }
  // 결과를 알고 나면 다시 막는다
  rerender(panel({ failed }));
  expect(go()).toBeDisabled();
});
