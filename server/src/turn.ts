import type { HttpError } from "./errors.js";

/** 무거운 일을 온 차례대로 한 번에 하나씩. 도는 것과 기다리는 것이 max개면 더 받지 않고 full을 던진다. */
export class Turn {
  private last: Promise<unknown> = Promise.resolve();
  private count = 0;

  constructor(
    private readonly max: number,
    private readonly full: () => HttpError,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.count >= this.max) throw this.full();
    this.count++;
    const mine = this.last.then(fn).finally(() => this.count--);
    // 앞의 일이 실패해도 다음 차례는 그대로 온다.
    this.last = mine.catch(() => undefined);
    return mine;
  }
}
