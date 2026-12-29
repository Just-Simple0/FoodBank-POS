/** 화면 밖에서 이어지는 일(창구가 뒤에서 보내는 것). 차례가 멈추고 이어질 때를 따른다. */
export interface TurnWork {
  /** 화면이 잠겼다. 이미 한 것만 마저 보내고 멈춘다. */
  pause(): void;
  /** 그 직원이 돌아왔다. */
  resume(): void;
  /** 마저 보내기가 끝났거나 더 보낼 수 없을 때. 그 뒤로는 돌아올 때까지 아무것도 내보내지 않는다. */
  done(): Promise<void>;
  /** 아직 보내지 못했거나, 보냈는데 됐는지 모르는 것이 있는지. */
  unsent(): boolean;
}

/**
 * 책상(직원 한 사람의 화면)의 차례. 화면을 잠그면 그 책상의 차례가 멈춘다.
 * 잠그기 전에 보낸 요청은 서버에서 그대로 끝나지만, 답은 그 직원이 돌아올 때까지 화면에 전하지 않는다.
 * 그래야 잠긴 화면이나 다음 직원의 화면에 앞사람의 알림이 뜨거나, 뒤에서 이어지는 요청이 다음 직원의 이름으로 가지 않는다.
 */
export class Turn {
  private readonly work = new Set<TurnWork>();
  private away: { back: Promise<void>; resume: () => void } | null = null;

  get paused() {
    return this.away !== null;
  }

  pause() {
    if (this.away) return;
    let resume = () => {};
    const back = new Promise<void>((r) => (resume = r));
    this.away = { back, resume };
    for (const w of this.work) w.pause();
  }

  resume() {
    const { away } = this;
    this.away = null;
    away?.resume();
    if (away) for (const w of this.work) w.resume();
  }

  /** 이 책상의 일로 건다. 돌려준 함수로 뺀다. */
  add(w: TurnWork): () => void {
    this.work.add(w);
    return () => void this.work.delete(w);
  }
  unsent(): boolean {
    return [...this.work].some((w) => w.unsent());
  }
  /** 하던 일을 마저 보내기를 기다린다(오래 걸리면 일이 스스로 그만둔다). 잠금 요청을 보내기 전에 부른다. 하던 일이 없으면 null. */
  finish(): Promise<unknown> | null {
    return this.work.size ? Promise.all([...this.work].map((w) => w.done())) : null;
  }

  /** 멈춰 있으면 돌아올 때까지 기다린다. 기다리는 동안 다시 잠겼으면 또 기다린다. */
  async mine(): Promise<void> {
    while (this.away) await this.away.back;
  }
}

/** 책상의 자료(QueryClient)로 그 책상의 차례를 찾는다. */
const turns = new WeakMap<object, Turn>();
export const giveTurn = (qc: object, turn: Turn) => void turns.set(qc, turn);
export const turnOf = (qc: object): Turn | undefined => turns.get(qc);

let current: Turn | null = null;

/** 지금 쓰는 책상의 차례. 직원 고르기 화면에서는 null. */
export const currentTurn = () => current;
export function setCurrentTurn(turn: Turn | null) {
  current = turn;
}

/**
 * 파일 읽기처럼 서버 요청이 아닌 오래 걸리는 일에서 쓴다. 시작할 때 부르고, 일이 끝나면 돌려받은 함수를 기다린다.
 * 그사이 화면이 잠겼으면 그 직원이 돌아온 뒤에 이어진다.
 */
export function myTurn(): () => Promise<void> {
  const turn = current;
  return () => turn?.mine() ?? Promise.resolve();
}
