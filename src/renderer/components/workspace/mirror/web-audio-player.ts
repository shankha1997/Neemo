/**
 * Low-latency WebAudio player consuming decoded planar `Float32Array` PCM buffers
 * from `MirrorDecodeWorkerRuntime` with per-device mute and volume gain control.
 */
export class WebAudioPlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private nextPlayTimeSec = 0;
  private muted = false;
  private volume = 1.0;

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncGain();
  }

  public setVolume(volume: number): void {
    this.volume = Math.max(0, Math.min(1, volume));
    this.syncGain();
  }

  public enqueuePcm(
    sampleRate: number,
    channels: number,
    channelBuffers: readonly ArrayBuffer[]
  ): void {
    if (typeof AudioContext === 'undefined' || channelBuffers.length === 0) return;

    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate, latencyHint: 'interactive' });
      this.gainNode = this.ctx.createGain();
      this.gainNode.connect(this.ctx.destination);
      this.syncGain();
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }

    const firstCh = new Float32Array(channelBuffers[0]!);
    const frameCount = firstCh.length;
    if (frameCount === 0) return;

    const audioBuffer = this.ctx.createBuffer(channels, frameCount, sampleRate);
    for (let ch = 0; ch < channels; ch++) {
      const buf = channelBuffers[ch];
      if (buf) {
        audioBuffer.copyToChannel(new Float32Array(buf), ch);
      }
    }

    const source = this.ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.gainNode!);

    const now = this.ctx.currentTime;
    if (this.nextPlayTimeSec < now || this.nextPlayTimeSec - now > 0.08) {
      this.nextPlayTimeSec = now + 0.012;
    }
    source.start(this.nextPlayTimeSec);
    this.nextPlayTimeSec += audioBuffer.duration;
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.gainNode = null;
    }
  }

  private syncGain(): void {
    if (this.gainNode) {
      this.gainNode.gain.value = this.muted ? 0 : this.volume;
    }
  }
}

