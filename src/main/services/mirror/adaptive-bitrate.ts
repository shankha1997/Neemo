import type { MirrorConnectionType } from '../../../shared/mirror-types';

export interface AdaptiveBitrateDecision {
  readonly action: 'hold' | 'downshift' | 'upshift' | 'request_idr';
  readonly targetBitrateMbps: number;
  readonly jitterMs: number;
  readonly rttMs: number;
  readonly reason?: string;
}

export interface AdaptiveControllerOptions {
  readonly initialBitrateMbps: number;
  readonly minBitrateMbps?: number;
  readonly maxBitrateMbps?: number;
  readonly targetFps: number;
  readonly connectionType: MirrorConnectionType;
}

export class AdaptiveWirelessController {
  private currentBitrateMbps: number;
  private readonly minBitrateMbps: number;
  private readonly maxBitrateMbps: number;
  private readonly expectedIntervalMs: number;
  private readonly connectionType: MirrorConnectionType;

  private lastArrivalMs: number | null = null;
  private jitterEwmaMs = 0;
  private rttEwmaMs = 0;
  private stableWindowStartMs: number | null = null;
  private lastAdaptationMs = 0;
  private lastIdrRequestMs = 0;

  constructor(options: AdaptiveControllerOptions) {
    this.currentBitrateMbps = options.initialBitrateMbps;
    this.minBitrateMbps = options.minBitrateMbps ?? 4;
    this.maxBitrateMbps = options.maxBitrateMbps ?? Math.max(24, options.initialBitrateMbps);
    this.expectedIntervalMs = 1000 / Math.max(15, options.targetFps);
    this.connectionType = options.connectionType;
  }

  public getSnapshot(): { readonly bitrateMbps: number; readonly jitterMs: number; readonly rttMs: number } {
    return {
      bitrateMbps: this.currentBitrateMbps,
      jitterMs: Number(this.jitterEwmaMs.toFixed(2)),
      rttMs: Number(this.rttEwmaMs.toFixed(2))
    };
  }

  public onPacketArrival(nowMs: number, rttSampleMs?: number): AdaptiveBitrateDecision {
    if (rttSampleMs !== undefined && rttSampleMs >= 0) {
      this.rttEwmaMs = this.rttEwmaMs === 0 ? rttSampleMs : this.rttEwmaMs * 0.8 + rttSampleMs * 0.2;
    }

    if (this.lastArrivalMs === null) {
      this.lastArrivalMs = nowMs;
      this.stableWindowStartMs = nowMs;
      return { action: 'hold', targetBitrateMbps: this.currentBitrateMbps, jitterMs: 0, rttMs: this.rttEwmaMs };
    }

    const deltaMs = Math.max(0, nowMs - this.lastArrivalMs);
    this.lastArrivalMs = nowMs;

    const deviation = Math.abs(deltaMs - this.expectedIntervalMs);
    this.jitterEwmaMs = this.jitterEwmaMs + (deviation - this.jitterEwmaMs) / 16;

    if (this.connectionType === 'usb' || this.connectionType === 'emulator') {
      if (deltaMs > 180 && nowMs - this.lastIdrRequestMs > 1200) {
        this.lastIdrRequestMs = nowMs;
        return {
          action: 'request_idr',
          targetBitrateMbps: this.currentBitrateMbps,
          jitterMs: this.jitterEwmaMs,
          rttMs: this.rttEwmaMs,
          reason: `Wired frame gap ${Math.round(deltaMs)}ms`
        };
      }
      return { action: 'hold', targetBitrateMbps: this.currentBitrateMbps, jitterMs: this.jitterEwmaMs, rttMs: this.rttEwmaMs };
    }

    if (deltaMs > 150 && nowMs - this.lastIdrRequestMs > 1000) {
      this.lastIdrRequestMs = nowMs;
      this.stableWindowStartMs = nowMs;
      return {
        action: 'request_idr',
        targetBitrateMbps: this.currentBitrateMbps,
        jitterMs: this.jitterEwmaMs,
        rttMs: this.rttEwmaMs,
        reason: `Wireless packet stall (${Math.round(deltaMs)}ms gap)`
      };
    }

    if ((this.jitterEwmaMs > 16 || this.rttEwmaMs > 80) && nowMs - this.lastAdaptationMs > 2500 && this.currentBitrateMbps > this.minBitrateMbps) {
      this.currentBitrateMbps = Math.max(this.minBitrateMbps, Math.round(this.currentBitrateMbps * 0.7));
      this.lastAdaptationMs = nowMs;
      this.stableWindowStartMs = nowMs;
      return {
        action: 'downshift',
        targetBitrateMbps: this.currentBitrateMbps,
        jitterMs: this.jitterEwmaMs,
        rttMs: this.rttEwmaMs,
        reason: `Elevated wireless jitter (${this.jitterEwmaMs.toFixed(1)}ms)`
      };
    }

    if (this.jitterEwmaMs < 6 && this.rttEwmaMs < 35) {
      if (this.stableWindowStartMs === null) {
        this.stableWindowStartMs = nowMs;
      } else if (nowMs - this.stableWindowStartMs > 6000 && nowMs - this.lastAdaptationMs > 3000 && this.currentBitrateMbps < this.maxBitrateMbps) {
        this.currentBitrateMbps = Math.min(this.maxBitrateMbps, this.currentBitrateMbps + 2);
        this.lastAdaptationMs = nowMs;
        this.stableWindowStartMs = nowMs;
        return {
          action: 'upshift',
          targetBitrateMbps: this.currentBitrateMbps,
          jitterMs: this.jitterEwmaMs,
          rttMs: this.rttEwmaMs,
          reason: 'Wireless link stable'
        };
      }
    } else {
      this.stableWindowStartMs = nowMs;
    }

    return { action: 'hold', targetBitrateMbps: this.currentBitrateMbps, jitterMs: this.jitterEwmaMs, rttMs: this.rttEwmaMs };
  }
}

