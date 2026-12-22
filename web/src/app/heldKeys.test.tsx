import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useNoHeldPress } from "./heldKeys";

function Page({ onKey }: { onKey: (what: string) => void }) {
  useNoHeldPress();
  return (
    <>
      <button onKeyDown={() => onKey("단추")}>승인</button>
      <a href="#x" onKeyDown={() => onKey("링크")}>
        오늘
      </a>
      <table>
        <tbody>
          <tr tabIndex={0} aria-label="줄" onKeyDown={(e) => e.target === e.currentTarget && onKey("줄")}>
            <td>
              <input aria-label="수량" onKeyDown={() => onKey("칸")} />
            </td>
          </tr>
        </tbody>
      </table>
    </>
  );
}

it("눌러 둔 Enter·Space는 단추·링크·표의 줄을 다시 누르지 않는다. 글자 칸은 그대로 되풀이된다", () => {
  const onKey = vi.fn();
  render(<Page onKey={onKey} />);
  const pressable = [screen.getByRole("button"), screen.getByRole("link"), screen.getByRole("row")];
  for (const el of pressable)
    for (const key of ["Enter", " "]) {
      // 막힌 키는 preventDefault되어 브라우저가 누르기로 바꾸지 않는다.
      expect(fireEvent.keyDown(el, { key, repeat: true })).toBe(false);
      expect(onKey).not.toHaveBeenCalled();
      expect(fireEvent.keyDown(el, { key })).toBe(true);
      expect(onKey).toHaveBeenCalledTimes(1);
      onKey.mockClear();
    }
  // 다른 키(↓로 줄 훑기)와 글자 칸은 되풀이된다.
  fireEvent.keyDown(screen.getByRole("row"), { key: "ArrowDown", repeat: true });
  fireEvent.keyDown(screen.getByLabelText("수량"), { key: "Enter", repeat: true });
  expect(onKey.mock.calls).toEqual([["줄"], ["칸"]]);
});
