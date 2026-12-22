import { isEan13 } from "../../lib/points";

/** 가게 안에서만 쓰는 번호: 2로 시작하는 EAN-13(GS1이 20~29를 매장 안 전용으로 비워 둔 범위). */
export const isStoreBarcode = (code: string) => code.startsWith("2") && isEan13(code);

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const R = L.map((c) => [...c].map((b) => (b === "1" ? "0" : "1")).join(""));
const G = R.map((c) => [...c].reverse().join(""));
/** 첫 숫자는 막대로 그리지 않고, 왼쪽 여섯 숫자를 L·G 가운데 어느 것으로 그렸는지로 나타낸다. */
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** 막대 95칸(1이 검은 칸). 바코드가 틀렸으면 빈 글자. */
export function eanBits(code: string): string {
  if (!isEan13(code)) return "";
  const d = [...code].map(Number);
  const left = d.slice(1, 7).map((n, i) => (PARITY[d[0]!]![i] === "L" ? L : G)[n]);
  const right = d.slice(7).map((n) => R[n]);
  return `101${left.join("")}01010${right.join("")}101`;
}

/** SVG path(가로 95칸). 양 끝과 가운데 막대는 guard까지, 나머지는 bar까지 내려 긋는다. */
export function eanPath(code: string, bar: number, guard: number): string {
  const bits = eanBits(code);
  let out = "";
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== "1") continue;
    let end = i;
    while (bits[end + 1] === "1") end++;
    const isGuard = i < 3 || (i >= 45 && i < 50) || i >= 92;
    out += `M${i} 0h${end - i + 1}v${isGuard ? guard : bar}h-${end - i + 1}z`;
    i = end;
  }
  return out;
}
