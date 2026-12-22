/** 찾은 글자를 굵게(띄어쓰기·대소문자를 맞춰 주지 않고, 그대로 들어 있을 때만). */
export function Mark({ text, q }: { text: string; q: string }) {
  const k = q.trim();
  const at = k ? text.toLowerCase().indexOf(k.toLowerCase()) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-extrabold text-forest">{text.slice(at, at + k.length)}</mark>
      {text.slice(at + k.length)}
    </>
  );
}
