import type { VideoCodec } from '../../../../shared/mirror-types';
import { VideoStreamDemuxer } from '../../../../shared/mirror/nal-demuxer';
import { OpusAudioDemuxer } from '../../../../shared/mirror/opus-demuxer';
import { decodeWireMediaPacket } from '../../../../shared/mirror/wire-frame-codec';
import { WebGL2FrameRenderer } from './webgl2-renderer';

export type WorkerControlInbound =
  | {
      readonly type: 'init';
      readonly canvas: OffscreenCanvas;
      readonly port: MessagePort;
      readonly codec: VideoCodec;
    }
  | {
      readonly type: 'attach-port';
      readonly port: MessagePort;
    }
  | {
      readonly type: 'capture-snapshot';
      readonly requestId: string;
      readonly maxWidth?: number;
      readonly quality?: number;
      readonly mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
    }
  | {
      readonly type: 'set-output-size';
      readonly widthPx: number;
      readonly heightPx: number;
    }
  | {
      readonly type: 'dispose';
    };

export type WorkerControlOutbound =
  | {
      readonly type: 'stats';
      readonly fps: number;
      readonly decodeLatencyMs: number;
      readonly widthPx: number;
      readonly heightPx: number;
      readonly droppedFrames: number;
      readonly codec: VideoCodec;
    }
  | {
      readonly type: 'audio-pcm';
      readonly sampleRate: number;
      readonly channels: number;
      readonly channelBuffers: readonly ArrayBuffer[];
    }
  | {
      readonly type: 'snapshot-result';
      readonly requestId: string;
      readonly mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
      readonly widthPx: number;
      readonly heightPx: number;
      readonly buffer: ArrayBuffer | null;
    }
  | {
      readonly type: 'first-frame';
      readonly widthPx: number;
      readonly heightPx: number;
    }
  | {
      readonly type: 'keyframe-needed';
    }
  | {
      readonly type: 'error';
      readonly message: string;
    };

export interface WorkerScopeLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<WorkerControlInbound>) => void): void;
}

/**
 * Dedicated Web Worker runtime decoding H.265/AV1/H.264 video via WebCodecs
 * (`optimizeForLatency: true`) and rendering directly to a transferred `OffscreenCanvas`
 * via WebGL2, keeping Neemo's UI thread completely free of video decode work.
 */
export class MirrorDecodeWorkerRuntime {
  private renderer: WebGL2FrameRenderer | null = null;
  private videoDecoder: VideoDecoder | null = null;
  private audioDecoder: AudioDecoder | null = null;
  private videoDemuxer = new VideoStreamDemuxer('h265');
  private opusDemuxer = new OpusAudioDemuxer();
  private activePort: MessagePort | null = null;
  private outputSize: { w: number; h: number } | null = null;

  private videoConfigured = false;
  private audioConfigured = false;
  private awaitingKeyframe = true;
  private activeCodec: VideoCodec = 'h265';

  private decodedFramesWindow = 0;
  private droppedFramesTotal = 0;
  private decodeLatencySumMs = 0;
  private decodeLatencySamples = 0;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pendingEnqueueTimes = new Map<number, number>();

  private pendingFrame: VideoFrame | null = null;
  private presentScheduled = false;
  private firstFrameSent = false;
  private presentedFramesWindow = 0;
  private readonly rafImpl: ((cb: () => void) => unknown) | null =
    typeof (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame === 'function'
      ? cb => (globalThis as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame(cb)
      : null;

  constructor(private readonly scope: WorkerScopeLike) {}

  public start(): void {
    this.scope.addEventListener('message', event => {
      void this.handleControlMessage(event.data);
    });
  }

  private async handleControlMessage(msg: WorkerControlInbound): Promise<void> {
    switch (msg.type) {
      case 'init': {
        this.activeCodec = msg.codec;
        this.videoDemuxer.reset(msg.codec);
        this.renderer?.dispose();
        this.renderer = new WebGL2FrameRenderer(msg.canvas);
        if (this.outputSize) this.renderer.setOutputSize(this.outputSize.w, this.outputSize.h);
        this.attachDataPort(msg.port);
        this.startStatsLoop();
        break;
      }
      case 'attach-port': {
        this.attachDataPort(msg.port);
        break;
      }
      case 'capture-snapshot': {
        const snap = await this.renderer?.captureSnapshot({
          ...(msg.maxWidth !== undefined ? { maxWidth: msg.maxWidth } : {}),
          ...(msg.quality !== undefined ? { quality: msg.quality } : {}),
          ...(msg.mimeType !== undefined ? { mimeType: msg.mimeType } : {})
        });
        if (!snap) {
          this.scope.postMessage({
            type: 'snapshot-result',
            requestId: msg.requestId,
            mimeType: 'image/jpeg',
            widthPx: 0,
            heightPx: 0,
            buffer: null
          } satisfies WorkerControlOutbound);
          return;
        }
        const raw = snap.bytes.buffer.slice(
          snap.bytes.byteOffset,
          snap.bytes.byteOffset + snap.bytes.byteLength
        ) as ArrayBuffer;
        this.scope.postMessage(
          {
            type: 'snapshot-result',
            requestId: msg.requestId,
            mimeType: snap.mimeType,
            widthPx: snap.widthPx,
            heightPx: snap.heightPx,
            buffer: raw
          } satisfies WorkerControlOutbound,
          [raw]
        );
        break;
      }
      case 'set-output-size': {
        this.outputSize = { w: msg.widthPx, h: msg.heightPx };
        this.renderer?.setOutputSize(msg.widthPx, msg.heightPx);
        break;
      }
      case 'dispose': {
        this.dispose();
        break;
      }
    }
  }

  private attachDataPort(port: MessagePort): void {
    this.activePort?.close();
    this.activePort = port;
    this.resetVideoPipeline();
    port.onmessage = (event: MessageEvent<Uint8Array | ArrayBuffer>) => {
      const payload = event.data instanceof Uint8Array ? event.data : new Uint8Array(event.data);
      this.ingestBinaryWirePacket(payload);
    };
    port.start();
  }

  private ingestBinaryWirePacket(wireBytes: Uint8Array): void {
    let pkt;
    try {
      pkt = decodeWireMediaPacket(wireBytes);
    } catch (err) {
      this.scope.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : String(err)
      } satisfies WorkerControlOutbound);
      return;
    }

    if (pkt.kind === 'audio') {
      this.decodeAudioPacket(pkt.data, pkt.ptsUs, pkt.isConfig);
      return;
    }

    const codec = pkt.codec === 'h265' || pkt.codec === 'av1' ? pkt.codec : 'h264';
    if (codec !== this.activeCodec) {
      this.activeCodec = codec;
      this.videoDemuxer.reset(codec);
      this.videoConfigured = false;
      this.awaitingKeyframe = true;
    }

    const inspected = this.videoDemuxer.inspect(pkt.data, {
      isConfig: pkt.isConfig,
      isKeyFrame: pkt.isKeyFrame
    });
    const chunkData = this.videoDemuxer.prepareAnnexBChunkForDecoder(pkt.data, inspected);

    if (!this.videoDecoder || this.videoDecoder.state === 'closed') {
      this.createVideoDecoder();
    }

    if (!this.videoConfigured) {
      if (!inspected.isKeyFrame && !inspected.containsParameterSet) {
        return;
      }
      this.configureVideoDecoder(inspected.webCodecsCodecString);
    }

    if (this.awaitingKeyframe && !inspected.isKeyFrame) {
      return;
    }

    if (this.videoDecoder && this.videoDecoder.decodeQueueSize > 24 && !inspected.isKeyFrame) {
      this.droppedFramesTotal += 1;
      this.awaitingKeyframe = true;
      this.requestResync();
      return;
    }

    if (inspected.isKeyFrame) {
      this.awaitingKeyframe = false;
    }

    const timestampUs = Number(pkt.ptsUs);
    this.pendingEnqueueTimes.set(timestampUs, performance.now());

    try {
      this.videoDecoder?.decode(
        new EncodedVideoChunk({
          type: inspected.isKeyFrame ? 'key' : 'delta',
          timestamp: timestampUs,
          data: chunkData as unknown as BufferSource
        })
      );
    } catch {
      this.awaitingKeyframe = true;
      this.requestResync();
    }
  }

  private createVideoDecoder(): void {
    this.videoDecoder = new VideoDecoder({
      output: (frame: VideoFrame) => {
        const enqueueTime = this.pendingEnqueueTimes.get(frame.timestamp);
        if (enqueueTime !== undefined) {
          this.pendingEnqueueTimes.delete(frame.timestamp);
          this.decodeLatencySumMs += Math.max(0, performance.now() - enqueueTime);
          this.decodeLatencySamples += 1;
        }
        this.decodedFramesWindow += 1;
        this.queueFrameForPresent(frame);
      },
      error: err => {
        this.videoConfigured = false;
        this.awaitingKeyframe = true;
        this.requestResync();
        this.scope.postMessage({
          type: 'error',
          message: `VideoDecoder error: ${err.message}`
        } satisfies WorkerControlOutbound);
      }
    });
  }

  private queueFrameForPresent(frame: VideoFrame): void {
    if (!this.rafImpl) {
      this.presentFrame(frame);
      return;
    }
    if (this.pendingFrame) {
      this.pendingFrame.close();
      this.droppedFramesTotal += 1;
    }
    this.pendingFrame = frame;
    if (!this.presentScheduled) {
      this.presentScheduled = true;
      const present = () => {
        if (!this.presentScheduled) return;
        this.presentScheduled = false;
        clearTimeout(safety);
        const next = this.pendingFrame;
        this.pendingFrame = null;
        if (next) this.presentFrame(next);
      };
      const safety = setTimeout(present, 34);
      this.rafImpl(present);
    }
  }

  private presentFrame(frame: VideoFrame): void {
    if (!this.renderer) {
      frame.close();
      return;
    }
    this.renderer.renderFrame(frame);
    this.presentedFramesWindow += 1;
    if (!this.firstFrameSent) {
      this.firstFrameSent = true;
      const dims = this.renderer.getDimensions();
      this.scope.postMessage({
        type: 'first-frame',
        widthPx: dims.widthPx,
        heightPx: dims.heightPx
      } satisfies WorkerControlOutbound);
    }
  }

  private lastResyncRequestMs = 0;

  private requestResync(): void {
    const now = performance.now();
    if (now - this.lastResyncRequestMs < 500) return;
    this.lastResyncRequestMs = now;
    this.scope.postMessage({ type: 'keyframe-needed' } satisfies WorkerControlOutbound);
  }

  private resetVideoPipeline(): void {
    this.videoConfigured = false;
    this.awaitingKeyframe = true;
    this.firstFrameSent = false;
    this.pendingEnqueueTimes.clear();
    this.pendingFrame?.close();
    this.pendingFrame = null;
    if (this.videoDecoder && this.videoDecoder.state === 'configured') {
      try {
        this.videoDecoder.reset();
      } catch {
        // decoder closed
      }
    }
  }

  private configureVideoDecoder(codecString: string): void {
    if (!this.videoDecoder || this.videoDecoder.state === 'closed') {
      this.createVideoDecoder();
    }
    this.videoDecoder!.configure({
      codec: codecString,
      optimizeForLatency: true,
      hardwareAcceleration: 'prefer-hardware'
    });
    this.videoConfigured = true;
  }

  private decodeAudioPacket(data: Uint8Array, ptsUs: bigint, isConfig: boolean): void {
    if (typeof AudioDecoder === 'undefined') return;
    const meta = this.opusDemuxer.inspectPacket(data, isConfig);

    if (!this.audioDecoder || this.audioDecoder.state === 'closed') {
      this.audioDecoder = new AudioDecoder({
        output: (audioData: AudioData) => {
          const channels = audioData.numberOfChannels;
          const frames = audioData.numberOfFrames;
          const buffers: ArrayBuffer[] = [];
          for (let ch = 0; ch < channels; ch++) {
            const f32 = new Float32Array(frames);
            audioData.copyTo(f32, { planeIndex: ch, format: 'f32-planar' });
            buffers.push(f32.buffer);
          }
          const sampleRate = audioData.sampleRate;
          audioData.close();
          this.scope.postMessage(
            {
              type: 'audio-pcm',
              sampleRate,
              channels,
              channelBuffers: buffers
            } satisfies WorkerControlOutbound,
            buffers
          );
        },
        error: () => {
          this.audioConfigured = false;
        }
      });
    }

    if (!this.audioConfigured || meta.isOpusHeadConfig) {
      const cfg = this.opusDemuxer.getDecoderConfig();
      this.audioDecoder.configure({
        codec: cfg.codec,
        sampleRate: cfg.sampleRate,
        numberOfChannels: cfg.numberOfChannels,
        ...(cfg.description ? { description: cfg.description as unknown as BufferSource } : {})
      });
      this.audioConfigured = true;
      if (meta.isOpusHeadConfig) return;
    }

    try {
      this.audioDecoder.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp: Number(ptsUs),
          data: meta.payload as unknown as BufferSource
        })
      );
    } catch {
      // Ignore transient Opus packet error
    }
  }

  private startStatsLoop(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = setInterval(() => {
      const dims = this.renderer?.getDimensions() ?? { widthPx: 0, heightPx: 0 };
      const avgDecodeMs =
        this.decodeLatencySamples > 0
          ? Number((this.decodeLatencySumMs / this.decodeLatencySamples).toFixed(2))
          : 0;

      this.scope.postMessage({
        type: 'stats',
        fps: this.presentedFramesWindow * 2,
        decodeLatencyMs: avgDecodeMs,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        droppedFrames: this.droppedFramesTotal,
        codec: this.activeCodec
      } satisfies WorkerControlOutbound);

      this.decodedFramesWindow = 0;
      this.presentedFramesWindow = 0;
      this.decodeLatencySumMs = 0;
      this.decodeLatencySamples = 0;
      if (this.pendingEnqueueTimes.size > 200) {
        this.pendingEnqueueTimes.clear();
      }
    }, 500);
  }

  public dispose(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    this.activePort?.close();
    this.activePort = null;
    this.pendingFrame?.close();
    this.pendingFrame = null;
    if (this.videoDecoder && this.videoDecoder.state !== 'closed') {
      this.videoDecoder.close();
    }
    if (this.audioDecoder && this.audioDecoder.state !== 'closed') {
      this.audioDecoder.close();
    }
    this.renderer?.dispose();
    this.renderer = null;
  }
}

export function bootstrapMirrorDecodeWorker(): MirrorDecodeWorkerRuntime {
  const runtime = new MirrorDecodeWorkerRuntime(globalThis as unknown as WorkerScopeLike);
  runtime.start();
  return runtime;
}

