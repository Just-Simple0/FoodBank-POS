/** 목록에서 PC를 알아보게 도와주는 이름일 뿐이다. 브라우저가 보내는 값이라 무엇을 막거나 여는 데는 쓰지 않는다. */
export function describeUserAgent(ua: string | undefined): { browser: string; os: string } {
  const s = (ua ?? "").slice(0, 512);
  const browser = /Edg(e|A|iOS)?\//.test(s)
    ? "엣지"
    : /Whale\//.test(s)
      ? "웨일"
      : /SamsungBrowser\//.test(s)
        ? "삼성 인터넷"
        : /OPR\//.test(s)
          ? "오페라"
          : /Firefox\/|FxiOS\//.test(s)
            ? "파이어폭스"
            : /Chrome\/|CriOS\//.test(s)
              ? "크롬"
              : /Safari\//.test(s)
                ? "사파리"
                : "알 수 없는 브라우저";
  const os = /Windows NT/.test(s)
    ? "Windows"
    : /iPhone/.test(s)
      ? "iPhone"
      : /iPad/.test(s)
        ? "iPad"
        : /Android/.test(s)
          ? "안드로이드"
          : /CrOS/.test(s)
            ? "크롬북"
            : /Macintosh/.test(s)
              ? // iPad의 사파리도 기본으로 Mac이라고 한다.
                "Mac 또는 iPad"
              : /Linux/.test(s)
                ? "Linux"
                : "알 수 없음";
  return { browser, os };
}

/** 카카오톡 같은 앱 안에서 열린 브라우저. 저장소가 따로라 여기서 등록하면 크롬이나 엣지에서는 다시 등록해야 한다. */
export function isInAppBrowser(ua: string | undefined): boolean {
  return /KAKAOTALK|NAVER\(inapp|\bLine\/|FBAN|FBAV|Instagram|DaumApps|BAND\/|; wv\)/i.test(ua ?? "");
}
