/**
 * Re-assembles an arbitrary-chunked Annex-B H.264/H.265 byte stream (e.g. Android's
 * `screenrecord --output-format=h264` piped over ADB) into complete access units.
 */
export class AnnexBAccessUnitFramer {
  private buf: Uint8Array = new Uint8Array(0);
  private auNals: Uint8Array[] = [];
  private auHasVcl = false;
  private auIsKey = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFlushWasIdle = false;
  private discardUntilStartCode = false;
  private idleWindowMs: number;
  private cleanIdleFlushes = 0;

  private readonly maxIdleMs: number;
  private readonly onDesync: ((idleWindowMs: number) => void) | undefined;
  private awaitingKey = false;

  constructor(
    private readonly codec: 'h264' | 'h265',
    private readonly onAccessUnit: (au: Uint8Array, isKeyFrame: boolean) => void,
    options: {
      readonly initialIdleMs?: number;
      readonly maxIdleMs?: number;
      readonly onDesync?: (idleWindowMs: number) => void;
    } = {}
  ) {
    this.idleWindowMs = options.initialIdleMs ?? 8;
    this.maxIdleMs = options.maxIdleMs ?? 40;
    this.onDesync = options.onDesync;
  }

  public getIdleWindowMs(): number {
    return this.idleWindowMs;
  }

  public push(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    if (this.lastFlushWasIdle) {
      this.lastFlushWasIdle = false;
      if (!startsWithStartCode(chunk)) {
        this.idleWindowMs = Math.min(this.maxIdleMs, Math.max(this.idleWindowMs * 2, this.idleWindowMs + 4));
        this.cleanIdleFlushes = 0;
        this.discardUntilStartCode = true;
        this.awaitingKey = true;
        this.onDesync?.(this.idleWindowMs);
      } else if (++this.cleanIdleFlushes > 600 && this.idleWindowMs > 4) {
        this.idleWindowMs -= 1;
        this.cleanIdleFlushes = 0;
      }
    }

    let data = this.buf.byteLength > 0 ? concat(this.buf, chunk) : chunk;

    if (this.discardUntilStartCode) {
      const sc = findStartCode(data, 0);
      if (sc < 0) {
        this.buf = new Uint8Array(0);
        return;
      }
      data = data.subarray(sc);
      this.discardUntilStartCode = false;
    }

    let cur = findStartCode(data, 0);
    if (cur < 0) {
      this.buf = data.slice();
      this.armIdleFlush();
      return;
    }
    for (;;) {
      const next = findStartCode(data, cur + 3);
      if (next < 0) break;
      this.handleNal(data.subarray(cur, next));
      cur = next;
    }
    this.buf = data.slice(cur);
    this.armIdleFlush();
  }

  public flush(): void {
    if (this.buf.byteLength > 0) {
      this.handleNal(this.buf);
      this.buf = new Uint8Array(0);
    }
    this.emitAccessUnit();
  }

  public reset(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.buf = new Uint8Array(0);
    this.auNals = [];
    this.auHasVcl = false;
    this.auIsKey = false;
    this.lastFlushWasIdle = false;
    this.discardUntilStartCode = false;
    this.awaitingKey = false;
  }

  public dispose(): void {
    this.reset();
  }

  private armIdleFlush(): void {
    if (this.buf.byteLength === 0 && !this.auHasVcl) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      const hadTail = this.buf.byteLength > 0;
      this.flush();
      this.lastFlushWasIdle = hadTail;
    }, this.idleWindowMs);
  }

  private handleNal(nal: Uint8Array): void {
    const scLen = nal[2] === 1 ? 3 : 4;
    if (nal.byteLength <= scLen) return;
    const header = nal[scLen]!;
    let isVcl: boolean;
    let isKey = false;
    let firstSliceOfPicture = true;

    if (this.codec === 'h264') {
      const type = header & 0x1f;
      isVcl = type >= 1 && type <= 5;
      isKey = type === 5;
      if (isVcl) {
        const b = nal[scLen + 1] ?? 0x80;
        firstSliceOfPicture = (b & 0x80) !== 0;
      }
    } else {
      const type = (header >> 1) & 0x3f;
      isVcl = type <= 31;
      isKey = type >= 16 && type <= 21;
      if (isVcl) {
        const b = nal[scLen + 2] ?? 0x80;
        firstSliceOfPicture = (b & 0x80) !== 0;
      }
    }

    if (!isVcl) {
      if (this.auHasVcl) this.emitAccessUnit();
      this.auNals.push(nal.slice());
      return;
    }
    if (this.auHasVcl && firstSliceOfPicture) this.emitAccessUnit();
    this.auNals.push(nal.slice());
    this.auHasVcl = true;
    if (isKey) this.auIsKey = true;
  }

  private emitAccessUnit(): void {
    if (!this.auHasVcl || this.auNals.length === 0) return;
    const total = this.auNals.reduce((n, s) => n + s.byteLength, 0);
    const out = new Uint8Array(total);
    let pos = 0;
    for (const s of this.auNals) {
      out.set(s, pos);
      pos += s.byteLength;
    }
    const isKey = this.auIsKey;
    this.auNals = [];
    this.auHasVcl = false;
    this.auIsKey = false;
    if (this.awaitingKey) {
      if (!isKey) return;
      this.awaitingKey = false;
    }
    this.onAccessUnit(out, isKey);
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function startsWithStartCode(d: Uint8Array): boolean {
  if (d.byteLength >= 3 && d[0] === 0 && d[1] === 0 && d[2] === 1) return true;
  return d.byteLength >= 4 && d[0] === 0 && d[1] === 0 && d[2] === 0 && d[3] === 1;
}

function findStartCode(d: Uint8Array, from: number): number {
  const len = d.byteLength;
  for (let i = Math.max(0, from); i + 2 < len; i++) {
    if (d[i + 2]! > 1) {
      i += 2;
      continue;
    }
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1) {
      return i > 0 && d[i - 1] === 0 && i - 1 >= from ? i - 1 : i;
    }
  }
  return -1;
}

