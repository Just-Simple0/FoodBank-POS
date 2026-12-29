import fs from "node:fs";
import path from "node:path";

/**
 * 설치 마법사(Inno)가 읽는 상태 파일. 마법사는 도우미를 숨겨서 띄우고 타이머로 이 파일을 읽어 화면을 바꾼다.
 * UTF-8 BOM, CRLF, 한 줄에 `키=값`. 비밀값(백업 암호, PIN, DB 암호)은 넣지 않는다.
 */

export type StatusState = "running" | "done" | "stopped" | "failed";
export type StatusValues = Record<string, string | number | undefined>;

/** 쓰는 동안 마법사가 파일을 열고 있으면 Windows는 이름 바꾸기를 거절한다. */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
/** 상태 파일을 새로 쓰는 간격. 마법사는 seq가 20초 그대로면 도우미가 죽은 것으로 본다. */
const TICK_MS = 500;
const RETRY_MS = 30;

export interface StatusIo {
  write: (file: string, text: string) => void;
  rename: (from: string, to: string) => void;
  remove: (file: string) => void;
  sleep: (ms: number) => Promise<void>;
}

const realIo: StatusIo = {
  write: (file, text) => fs.writeFileSync(file, text, "utf8"),
  rename: (from, to) => fs.renameSync(from, to),
  remove: (file) => fs.rmSync(file, { force: true }),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** 한 줄로. 줄바꿈과 제어 문자는 빈칸으로 바꾸고 너무 긴 글은 자른다. */
const oneLine = (v: string | number) =>
  String(v)
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, 2000);

export class StatusFile {
  private seq = 0;
  private values: StatusValues = { state: "running", message: "", percent: -1, error: "", hint: "" };
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<boolean> | null = null;

  constructor(
    readonly file: string,
    private readonly redact: (s: string) => string = (s) => s,
    private readonly io: StatusIo = realIo,
  ) {}

  /** 첫 상태를 쓰고, 끝날 때까지 스스로 새로 쓴다(seq가 늘어난다). */
  async start(): Promise<void> {
    await this.write(5);
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(() => {
      // 앞의 쓰기가 아직 다시 해 보는 중이면 이번은 건너뛴다.
      if (!this.writing) void this.write(5);
    }, TICK_MS);
  }

  /** 값을 바꾼다(undefined면 그 키를 뺀다). 파일에는 다음 번에 함께 쓴다. */
  set(values: StatusValues): void {
    this.values = { ...this.values, ...values };
  }

  get(key: string): string | number | undefined {
    return this.values[key];
  }

  /** 마지막 상태. 마법사가 꼭 봐야 하므로 이름 바꾸기가 안 되면 더 오래(6초쯤) 다시 한다. */
  async end(state: Exclude<StatusState, "running">, values: StatusValues = {}): Promise<boolean> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.writing;
    this.set({ ...values, state });
    return this.write(200);
  }

  render(): string {
    const lines = [`seq=${this.seq}`];
    for (const [k, v] of Object.entries(this.values)) {
      if (v !== undefined && /^[A-Za-z]+$/.test(k)) lines.push(`${k}=${oneLine(this.redact(String(v)))}`);
    }
    return `\ufeff${lines.join("\r\n")}\r\n`;
  }

  private write(tries: number): Promise<boolean> {
    this.seq++;
    const text = this.render();
    const p = this.replace(text, tries).finally(() => {
      this.writing = null;
    });
    this.writing = p;
    return p;
  }

  /** 마법사가 반쯤 쓴 파일을 읽지 않게 임시 파일에 쓰고 바꿔 넣는다. 끝까지 안 되면 이번은 건너뛴다. */
  private async replace(text: string, tries: number): Promise<boolean> {
    const tmp = path.join(path.dirname(this.file), `${path.basename(this.file)}.${process.pid}.tmp`);
    for (let i = 0; i < tries; i++) {
      if (i > 0) await this.io.sleep(RETRY_MS);
      try {
        this.io.write(tmp, text);
        this.io.rename(tmp, this.file);
        return true;
      } catch (e) {
        if (!BUSY.has((e as NodeJS.ErrnoException).code ?? "")) break;
      }
    }
    try {
      this.io.remove(tmp);
    } catch {
      // 다음 번에 덮어쓴다.
    }
    return false;
  }
}

/** 기록과 상태 파일에서 비밀값을 가린다. */
export class Redactor {
  private secrets = new Set<string>();

  add(...values: (string | undefined)[]): void {
    for (const v of values) if (v) this.secrets.add(v);
  }

  readonly apply = (text: string): string => {
    let out = text;
    // 긴 것부터 가려야 다른 비밀값의 일부만 가리고 남기지 않는다.
    for (const s of [...this.secrets].sort((a, b) => b.length - a.length)) out = out.replaceAll(s, "***");
    return out
      .replace(/(postgres(?:ql)?:\/\/)[^\s@/]*(?::[^\s@]*)?@/gi, "$1***@")
      .replace(/\b(BACKUP_PASSWORD|POS_SETUP_PIN|PGPASSWORD)\s*=\s*\S+/gi, "$1=***")
      .replace(/\b(PASSWORD)\s+'[^']*'/gi, "$1 '***'");
  };
}

/** 설치 기록(비밀값 없음). 쓸 곳이 생길 때까지 모아 두고, write로 한꺼번에 파일에 더한다. */
export class InstallerLog {
  private lines: string[] = [];
  private file: string | null = null;

  constructor(
    private readonly redact: (s: string) => string,
    private readonly now: () => Date,
  ) {}

  add(text: string): void {
    const at = this.now().toISOString();
    for (const line of this.redact(text).split(/\r?\n/)) if (line.trim()) this.lines.push(`${at} ${line.trimEnd()}`);
  }

  /** logs 폴더에 남긴다. 폴더는 만들지 않는다(권한은 pos setup이 막는다). 못 써도 설치는 그대로. */
  write(logsDir: string): void {
    if (!this.lines.length || !fs.existsSync(logsDir)) return;
    this.file ??= path.join(logsDir, `installer-${this.now().toISOString().replace(/[:.]/g, "-")}.log`);
    try {
      fs.appendFileSync(this.file, `${this.lines.join("\r\n")}\r\n`, "utf8");
      this.lines = [];
    } catch {
      // 기록을 못 써도 설치는 그대로.
    }
  }
}
