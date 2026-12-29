/** 글을 클립보드에 넣는다. 앱 안 브라우저처럼 새 방식이 막힌 곳에서는 예전 방식으로 한 번 더 해 본다. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const back = document.activeElement;
    const box = document.createElement("textarea");
    box.value = text;
    box.readOnly = true;
    box.style.cssText = "position:fixed;top:0;opacity:0";
    document.body.append(box);
    box.select();
    try {
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      box.remove();
      if (back instanceof HTMLElement) back.focus();
    }
  }
}
