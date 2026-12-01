import {
  StreamInvariantViolationError,
  assertScreenAlwaysOnPolicy,
  type AndroidKeyCode,
  type MirrorSessionConfig,
  type VideoCodec
} from '../../../shared/mirror-types';

export const SCRCPY_CONTROL_MSG = {
  INJECT_KEYCODE: 0,
  INJECT_TEXT: 1,
  INJECT_TOUCH_EVENT: 2,
  INJECT_SCROLL_EVENT: 3,
  BACK_OR_SCREEN_ON: 4,
  EXPAND_NOTIFICATION_PANEL: 5,
  EXPAND_SETTINGS_PANEL: 6,
  COLLAPSE_PANELS: 7,
  GET_CLIPBOARD: 8,
  SET_CLIPBOARD: 9,
  SET_DISPLAY_POWER: 10,
  ROTATE_DEVICE: 11
} as const;

export const SCRCPY_DEVICE_MSG = {
  CLIPBOARD: 0,
  ACK_CLIPBOARD: 1
} as const;

export const SCRCPY_TOUCH_ACTION = {
  DOWN: 0,
  UP: 1,
  MOVE: 2,
  CANCEL: 3
} as const;

export const SCRCPY_KEY_ACTION = {
  DOWN: 0,
  UP: 1
} as const;

export const SCRCPY_KEYCODES: Record<AndroidKeyCode, number> = {
  HOME: 3,
  BACK: 4,
  RECENTS: 187,
  APP_SWITCH: 187,
  ENTER: 66,
  DEL: 67,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  TAB: 61,
  ESCAPE: 111,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  WAKEUP: 224
};

const CODEC_ID_H264 = 0x68323634;
const CODEC_ID_H265 = 0x68323635;
const CODEC_ID_AV1 = 0x00617631;
const CODEC_ID_OPUS = 0x6f707573;
const CODEC_ID_AAC = 0x00616163;

export function decodeCodecTag(tag: number): VideoCodec | 'opus' | 'aac' | 'raw' {
  if (tag === CODEC_ID_H264) return 'h264';
  if (tag === CODEC_ID_H265) return 'h265';
  if (tag === CODEC_ID_AV1 || tag === 0x61763031) return 'av1';
  if (tag === CODEC_ID_OPUS) return 'opus';
  if (tag === CODEC_ID_AAC) return 'aac';
  return 'raw';
}

export function buildScrcpyServerArgs(
  config: MirrorSessionConfig,
  scidHex: string,
  serverVersion = '1.0'
): readonly string[] {
  assertScreenAlwaysOnPolicy(config.powerPolicy);

  const args: string[] = [
    serverVersion,
    `scid=${scidHex}`,
    'log_level=info',
    `video_codec=${config.codec}`,
    `video_bit_rate=${Math.round(config.bitrateMbps * 1_000_000)}`,
    `max_fps=${config.targetFps}`,
    'video_codec_options=i-frame-interval=1,latency=0,max-bframes=0',
    'tunnel_forward=true',
    'send_frame_meta=true',
    'send_codec_meta=true',
    'send_device_meta=true',
    'control=true',
    `audio=${config.audioEnabled ? 'true' : 'false'}`,
    'audio_codec=opus',
    `show_touches=${config.showTouches ? 'true' : 'false'}`,
    // HARD INVARIANT: Physical phone screen stays ON and awake during the entire session
    'stay_awake=true',
    'power_off_on_close=false'
  ];

  if (config.maxSize > 0) args.push(`max_size=${config.maxSize}`);
  if (config.virtualDisplay) {
    const vd = config.virtualDisplay;
    args.push(`new_display=${vd.widthPx}x${vd.heightPx}/${vd.densityDpi}`);
    if (vd.launchPackage) args.push(`start_app=${vd.launchPackage}`);
  }
  return args;
}

export interface ScrcpyVideoHeader {
  readonly codec: VideoCodec;
  readonly widthPx: number;
  readonly heightPx: number;
}

export function parseScrcpyVideoHeader(buf: Uint8Array): ScrcpyVideoHeader {
  if (buf.byteLength < 12) {
    throw new Error(`Expected 12 bytes for scrcpy video header, got ${buf.byteLength}`);
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const codecTag = view.getUint32(0, false);
  const decoded = decodeCodecTag(codecTag);
  const codec: VideoCodec = decoded === 'h265' || decoded === 'av1' ? decoded : 'h264';
  const widthPx = view.getUint32(4, false);
  const heightPx = view.getUint32(8, false);
  return { codec, widthPx, heightPx };
}

export interface ScrcpyParsedPacket {
  readonly ptsUs: bigint;
  readonly isConfig: boolean;
  readonly isKeyFrame: boolean;
  readonly payload: Uint8Array;
}

const FLAG_CONFIG = 1n << 63n;
const FLAG_KEYFRAME = 1n << 62n;
const PTS_MASK = (1n << 62n) - 1n;

export class ScrcpyPacketStreamParser {
  private buffer: Uint8Array = new Uint8Array(0);

  public push(chunk: Uint8Array): readonly ScrcpyParsedPacket[] {
    if (chunk.byteLength === 0) return [];
    if (this.buffer.byteLength === 0) {
      this.buffer = chunk;
    } else {
      const combined = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
      combined.set(this.buffer, 0);
      combined.set(chunk, this.buffer.byteLength);
      this.buffer = combined;
    }

    const packets: ScrcpyParsedPacket[] = [];
    let offset = 0;

    while (this.buffer.byteLength - offset >= 12) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + offset, 12);
      const ptsAndFlags = view.getBigUint64(0, false);
      const size = view.getUint32(8, false);
      if (size > 32 * 1024 * 1024) {
        throw new Error(`Corrupt scrcpy packet length: ${size}`);
      }
      if (this.buffer.byteLength - offset < 12 + size) break;

      const isConfig = (ptsAndFlags & FLAG_CONFIG) !== 0n;
      const isKeyFrame = (ptsAndFlags & FLAG_KEYFRAME) !== 0n;
      const ptsUs = ptsAndFlags & PTS_MASK;
      const payload = this.buffer.subarray(offset + 12, offset + 12 + size);
      packets.push({ ptsUs, isConfig, isKeyFrame, payload });
      offset += 12 + size;
    }

    if (offset > 0) {
      this.buffer = offset >= this.buffer.byteLength ? new Uint8Array(0) : this.buffer.slice(offset);
    }
    return packets;
  }
}

export function encodeInjectKeycode(action: 'down' | 'up', keyCode: number, repeat = 0, metaState = 0): Uint8Array {
  const buf = new Uint8Array(14);
  const view = new DataView(buf.buffer);
  buf[0] = SCRCPY_CONTROL_MSG.INJECT_KEYCODE;
  buf[1] = action === 'down' ? SCRCPY_KEY_ACTION.DOWN : SCRCPY_KEY_ACTION.UP;
  view.setInt32(2, keyCode, false);
  view.setInt32(6, repeat, false);
  view.setInt32(10, metaState, false);
  return buf;
}

export function encodeInjectText(text: string): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  const buf = new Uint8Array(5 + utf8.byteLength);
  const view = new DataView(buf.buffer);
  buf[0] = SCRCPY_CONTROL_MSG.INJECT_TEXT;
  view.setUint32(1, utf8.byteLength, false);
  buf.set(utf8, 5);
  return buf;
}

export function encodeInjectTouchEvent(params: {
  readonly action: 'down' | 'up' | 'move' | 'cancel';
  readonly pointerId: bigint;
  readonly xPx: number;
  readonly yPx: number;
  readonly screenWidthPx: number;
  readonly screenHeightPx: number;
  readonly pressure: number;
  readonly actionButton?: number;
  readonly buttons?: number;
}): Uint8Array {
  const buf = new Uint8Array(32);
  const view = new DataView(buf.buffer);
  buf[0] = SCRCPY_CONTROL_MSG.INJECT_TOUCH_EVENT;
  buf[1] =
    params.action === 'down'
      ? SCRCPY_TOUCH_ACTION.DOWN
      : params.action === 'up'
        ? SCRCPY_TOUCH_ACTION.UP
        : params.action === 'move'
          ? SCRCPY_TOUCH_ACTION.MOVE
          : SCRCPY_TOUCH_ACTION.CANCEL;
  view.setBigInt64(2, params.pointerId, false);
  view.setInt32(10, Math.round(params.xPx), false);
  view.setInt32(14, Math.round(params.yPx), false);
  view.setUint16(18, Math.max(1, Math.round(params.screenWidthPx)), false);
  view.setUint16(20, Math.max(1, Math.round(params.screenHeightPx)), false);
  const pressureFixed = Math.min(0xffff, Math.max(0, Math.round(params.pressure * 0xffff)));
  view.setUint16(22, pressureFixed, false);
  view.setInt32(24, params.actionButton ?? 1, false);
  view.setInt32(28, params.buttons ?? (params.action === 'up' ? 0 : 1), false);
  return buf;
}

export function encodeInjectScrollEvent(params: {
  readonly xPx: number;
  readonly yPx: number;
  readonly screenWidthPx: number;
  readonly screenHeightPx: number;
  readonly hScroll: number;
  readonly vScroll: number;
  readonly buttons?: number;
}): Uint8Array {
  const buf = new Uint8Array(21);
  const view = new DataView(buf.buffer);
  buf[0] = SCRCPY_CONTROL_MSG.INJECT_SCROLL_EVENT;
  view.setInt32(1, Math.round(params.xPx), false);
  view.setInt32(5, Math.round(params.yPx), false);
  view.setUint16(9, Math.max(1, Math.round(params.screenWidthPx)), false);
  view.setUint16(11, Math.max(1, Math.round(params.screenHeightPx)), false);
  const hClamped = Math.max(-1, Math.min(1, params.hScroll));
  const vClamped = Math.max(-1, Math.min(1, params.vScroll));
  view.setInt16(13, Math.round(hClamped * 0x7fff), false);
  view.setInt16(15, Math.round(vClamped * 0x7fff), false);
  view.setInt32(17, params.buttons ?? 0, false);
  return buf;
}

export function encodeSetClipboard(text: string, sequence: bigint, paste: boolean): Uint8Array {
  const utf8 = new TextEncoder().encode(text);
  const buf = new Uint8Array(14 + utf8.byteLength);
  const view = new DataView(buf.buffer);
  buf[0] = SCRCPY_CONTROL_MSG.SET_CLIPBOARD;
  view.setBigUint64(1, sequence, false);
  buf[9] = paste ? 1 : 0;
  view.setUint32(10, utf8.byteLength, false);
  buf.set(utf8, 14);
  return buf;
}

export function encodeRotateDevice(): Uint8Array {
  return new Uint8Array([SCRCPY_CONTROL_MSG.ROTATE_DEVICE]);
}

export function encodeExpandNotifications(): Uint8Array {
  return new Uint8Array([SCRCPY_CONTROL_MSG.EXPAND_NOTIFICATION_PANEL]);
}

export const DEVICE_MIRROR_REQUEST_KEYFRAME = 0x60;
export function encodeRequestKeyFrame(): Uint8Array {
  return new Uint8Array([DEVICE_MIRROR_REQUEST_KEYFRAME]);
}

export const DEVICE_MIRROR_SET_BITRATE = 0x61;
export function encodeSetBitrate(mbps: number): Uint8Array {
  const buf = new Uint8Array(5);
  buf[0] = DEVICE_MIRROR_SET_BITRATE;
  new DataView(buf.buffer).setUint32(1, Math.max(500_000, Math.round(mbps * 1_000_000)), false);
  return buf;
}

export const DEVICE_MIRROR_SERVER_PROTOCOL = '1.0';

export function encodeSetDisplayPower(powerOn: boolean): Uint8Array {
  if (!powerOn) {
    throw new StreamInvariantViolationError(
      'Attempted to encode SET_DISPLAY_POWER(OFF) while screen-always-on invariant is enforced.'
    );
  }
  return new Uint8Array([SCRCPY_CONTROL_MSG.SET_DISPLAY_POWER, 2]);
}

export type ScrcpyDeviceControlEvent =
  | { readonly kind: 'clipboard'; readonly text: string }
  | { readonly kind: 'ack_clipboard'; readonly sequence: bigint };

export class ScrcpyDeviceControlParser {
  private buffer = new Uint8Array(0);

  public push(chunk: Uint8Array): readonly ScrcpyDeviceControlEvent[] {
    if (chunk.byteLength === 0) return [];
    const combined = new Uint8Array(this.buffer.byteLength + chunk.byteLength);
    combined.set(this.buffer, 0);
    combined.set(chunk, this.buffer.byteLength);
    this.buffer = combined;

    const events: ScrcpyDeviceControlEvent[] = [];
    let offset = 0;

    while (offset < this.buffer.byteLength) {
      const type = this.buffer[offset];
      if (type === SCRCPY_DEVICE_MSG.CLIPBOARD) {
        if (this.buffer.byteLength - offset < 5) break;
        const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + offset);
        const len = view.getUint32(1, false);
        if (this.buffer.byteLength - offset < 5 + len) break;
        const text = new TextDecoder().decode(this.buffer.subarray(offset + 5, offset + 5 + len));
        events.push({ kind: 'clipboard', text });
        offset += 5 + len;
      } else if (type === SCRCPY_DEVICE_MSG.ACK_CLIPBOARD) {
        if (this.buffer.byteLength - offset < 9) break;
        const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + offset);
        const sequence = view.getBigUint64(1, false);
        events.push({ kind: 'ack_clipboard', sequence });
        offset += 9;
      } else {
        offset += 1;
      }
    }

    if (offset > 0) this.buffer = this.buffer.slice(offset);
    return events;
  }
}

