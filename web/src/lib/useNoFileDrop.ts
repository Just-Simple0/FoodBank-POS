import { useEffect } from "react";

/** 놓는 자리를 빗나가면 브라우저가 앱 대신 그 파일을 연다. 엑셀 올리기 화면에 있는 동안에는 어디에 놓아도 막는다. */
export function useNoFileDrop() {
  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);
}
