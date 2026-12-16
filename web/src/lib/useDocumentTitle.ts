import { useEffect } from "react";

/** 브라우저 탭 제목을 지금 보이는 화면에 맞춘다. */
export function useDocumentTitle(title: string) {
  useEffect(() => {
    document.title = `${title} · FoodBank POS`;
  }, [title]);
}
