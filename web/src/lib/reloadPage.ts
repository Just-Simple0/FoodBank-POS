/** 화면을 새로 고친다. 시험에서 바꿔 끼울 수 있게 따로 둔다(jsdom의 location.reload는 바꿀 수 없다). */
export function reloadPage() {
  window.location.reload();
}
