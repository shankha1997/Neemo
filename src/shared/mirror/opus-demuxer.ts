export interface OpusFrameMetadata {
  readonly isOpusHeadConfig: boolean;
  readonly sampleRateHz: number;
  readonly channels: number;
  readonly frameDurationMs: number;
  readonly framesPerPacket: number;
  readonly payload: Uint8Array;
}

const OPUS_HEAD_MAGIC = [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]; // "OpusHead"

const OPUS_CONFIG_FRAME_MS: readonly number[] = [
  10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 40, 60, 10, 20, 10, 20,
  2.5, 5, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20, 2.5, 5, 10, 20
];

export class OpusAudioDemuxer {
  private opusHeadBytes: Uint8Array | null = null;
  private sampleRateHz = 48_000;
  private channels = 2;

  public getCachedConfigHeader(): Uint8Array | null {
    return this.opusHeadBytes;
  }

  public getDecoderConfig(): {
    readonly codec: 'opus';
    readonly sampleRate: number;
    readonly numberOfChannels: number;
    readonly description?: Uint8Array;
  } {
    return {
      codec: 'opus',
      sampleRate: this.sampleRateHz,
      numberOfChannels: this.channels,
      ...(this.opusHeadBytes ? { description: this.opusHeadBytes } : {})
    };
  }

  public inspectPacket(data: Uint8Array, isConfigHint = false): OpusFrameMetadata {
    if (this.isOpusHead(data) || isConfigHint) {
      if (this.isOpusHead(data) && data.byteLength >= 19) {
        this.opusHeadBytes = data.slice();
        this.channels = data[9] || 2;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const inputRate = view.getUint32(12, true);
        this.sampleRateHz = inputRate > 0 ? 48_000 : 48_000;
      }
      return {
        isOpusHeadConfig: true,
        sampleRateHz: this.sampleRateHz,
        channels: this.channels,
        frameDurationMs: 20,
        framesPerPacket: 1,
        payload: data
      };
    }

    const toc = data[0] ?? 0;
    const configIdx = (toc >> 3) & 0x1f;
    const stereo = (toc & 0x04) !== 0;
    const code = toc & 0x03;
    const frameDurationMs = OPUS_CONFIG_FRAME_MS[configIdx] ?? 20;
    const framesPerPacket = code === 0 ? 1 : code === 1 || code === 2 ? 2 : 1;

    return {
      isOpusHeadConfig: false,
      sampleRateHz: this.sampleRateHz,
      channels: stereo ? 2 : this.channels,
      frameDurationMs,
      framesPerPacket,
      payload: data
    };
  }

  private isOpusHead(data: Uint8Array): boolean {
    if (data.byteLength < 8) return false;
    for (let i = 0; i < 8; i++) {
      if (data[i] !== OPUS_HEAD_MAGIC[i]) return false;
    }
    return true;
  }
}

