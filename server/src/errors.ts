export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** 화면이 안내를 그리는 데 필요한 값(개인정보는 넣지 않는다). */
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
