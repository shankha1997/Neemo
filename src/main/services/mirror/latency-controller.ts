export interface LatencyControllerOptions {
  readonly initialMbps: number;
  readonly maxMbps: number;
  readonly minMbps?: number;
  readonly onBitrateChange: (mbps: number) => void;
}

export interface LatencySnapshot {
  readonly queueMs: number;
  readonly targetMbps: number;
}

const BASELINE_BUCKET_MS = 5_000;
const DECREASE_COOLDOWN_MS = 1_000;
const INCREASE_COOLDOWN_MS = 2_000;
const CALM_BEFORE_INCREASE_MS = 3_000;

export class LatencyBitrateController {
  private targetMbps: number;
  private readonly maxMbps: number;
  private readonly minMbps: number;

  private bucketMin = Number.POSITIVE_INFINITY;
  private prevBucketMin = Number.POSITIVE_INFINITY;
  private bucketStartMs = 0;

  private windowOffsets: number[] = [];
  private lastFrameArrivalMs = 0;
  private lastQueueMs = 0;
  private lastChangeMs = 0;
  private calmSinceMs = 0;

  constructor(private readonly options: LatencyControllerOptions) {
    this.maxMbps = Math.max(0.5, options.maxMbps);
    this.minMbps = Math.min(this.maxMbps, options.minMbps ?? 1);
    this.targetMbps = clamp(options.initialMbps, this.minMbps, this.maxMbps);
  }

  public onFrame(arrivalMs: number, devicePtsMs: number): void {
    const offset = arrivalMs - devicePtsMs;
    if (!Number.isFinite(offset)) return;
    if (this.bucketStartMs === 0) this.bucketStartMs = arrivalMs;
    if (arrivalMs - this.bucketStartMs >= BASELINE_BUCKET_MS) {
      this.prevBucketMin = this.bucketMin;
      this.bucketMin = Number.POSITIVE_INFINITY;
      this.bucketStartMs = arrivalMs;
    }
    if (offset < this.bucketMin) this.bucketMin = offset;
    this.windowOffsets.push(offset);
    this.lastFrameArrivalMs = arrivalMs;
  }

  public tick(nowMs: number): LatencySnapshot {
    const baseline = Math.min(this.bucketMin, this.prevBucketMin);
    const samples = this.windowOffsets;
    this.windowOffsets = [];
    if (samples.length > 0 && Number.isFinite(baseline)) {
      samples.sort((a, b) => a - b);
      const median = samples[samples.length >> 1]!;
      this.lastQueueMs = Math.max(0, Math.round(median - baseline));
    } else if (this.lastFrameArrivalMs > 0) {
      const gap = nowMs - this.lastFrameArrivalMs;
      if (gap < 400) return { queueMs: this.lastQueueMs, targetMbps: this.targetMbps };
      this.lastQueueMs = Math.round(gap);
    } else {
      return { queueMs: 0, targetMbps: this.targetMbps };
    }

    const q = this.lastQueueMs;
    let next = this.targetMbps;
    if (q > 120) {
      this.calmSinceMs = 0;
      if (nowMs - this.lastChangeMs >= DECREASE_COOLDOWN_MS) {
        next = this.targetMbps * (q > 300 ? 0.55 : 0.75);
      }
    } else if (q < 50) {
      if (this.calmSinceMs === 0) this.calmSinceMs = nowMs;
      if (nowMs - this.calmSinceMs >= CALM_BEFORE_INCREASE_MS && nowMs - this.lastChangeMs >= INCREASE_COOLDOWN_MS) {
        next = this.targetMbps * 1.15;
      }
    } else {
      this.calmSinceMs = 0;
    }

    next = clamp(next, this.minMbps, this.maxMbps);
    if (Math.abs(next - this.targetMbps) / this.targetMbps > 0.03) {
      this.targetMbps = Math.round(next * 100) / 100;
      this.lastChangeMs = nowMs;
      this.options.onBitrateChange(this.targetMbps);
    }
    return { queueMs: q, targetMbps: this.targetMbps };
  }

  public getTargetMbps(): number {
    return this.targetMbps;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

