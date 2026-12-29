// jsdom에는 Web Locks가 없다. 온 차례대로 하나씩 하는 것만 흉내 낸다.
let queue: Promise<unknown> = Promise.resolve();
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: { request: (_name: string, run: () => Promise<unknown>) => (queue = queue.then(run, run)) },
});

/** 탭을 닫거나 새로 고친 것처럼 쥔 차례를 놓는다. */
export function releaseLocks() {
  queue = Promise.resolve();
}
