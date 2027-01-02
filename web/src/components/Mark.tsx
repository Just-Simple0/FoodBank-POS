import { chosungRegex } from "../lib/chosung";

/** 찾은 글자를 굵게(띄어쓰기·대소문자를 맞춰 주지 않고, 그대로 들어 있을 때만). 초성으로 찾았으면 그 자리의 글자를. */
export function Mark({ text, q }: { text: string; q: string }) {
  const k = q.trim();
  const lower = text.toLowerCase();
  const initials = chosungRegex(k)?.exec(lower);
  const at = initials?.index ?? (k ? lower.indexOf(k.toLowerCase()) : -1);
  if (at < 0) return <>{text}</>;
  const end = at + (initials?.[0].length ?? k.length);
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-extrabold text-forest">{text.slice(at, end)}</mark>
      {text.slice(end)}
    </>
  );
}
