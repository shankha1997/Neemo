import type { AudioCodec, EncodedMediaPacket, VideoCodec } from '../mirror-types';

const WIRE_MAGIC = 0x4d495246; // "MIRF"
const WIRE_HEADER_BYTES = 24;

function encodeCodecByte(codec: VideoCodec | AudioCodec): number {
  switch (codec) {
    case 'h264':
      return 1;
    case 'h265':
      return 2;
    case 'av1':
      return 3;
    case 'opus':
      return 4;
    case 'aac':
      return 5;
    case 'raw':
      return 6;
  }
}

function decodeCodecByte(byte: number): VideoCodec | AudioCodec {
  switch (byte) {
    case 1:
      return 'h264';
    case 2:
      return 'h265';
    case 3:
      return 'av1';
    case 4:
      return 'opus';
    case 5:
      return 'aac';
    default:
      return 'raw';
  }
}

/**
 * Encodes a media packet into a compact 24-byte binary header + payload `Uint8Array`
 * for zero-Base64 binary transfer over Electron `MessageChannelMain` -> Web Worker `MessagePort`.
 */
export function encodeWireMediaPacket(packet: EncodedMediaPacket): Uint8Array {
  const out = new Uint8Array(WIRE_HEADER_BYTES + packet.data.byteLength);
  const view = new DataView(out.buffer);

  view.setUint32(0, WIRE_MAGIC, false);
  out[4] = packet.kind === 'video' ? 1 : 2;
  out[5] = encodeCodecByte(packet.codec);
  out[6] = (packet.isConfig ? 1 : 0) | (packet.isKeyFrame ? 2 : 0);
  out[7] = 0;
  view.setBigInt64(8, packet.ptsUs, true);
  view.setFloat64(16, packet.captureTimestampMs, true);
  out.set(packet.data, WIRE_HEADER_BYTES);
  return out;
}

export function decodeWireMediaPacket(bytes: Uint8Array): EncodedMediaPacket {
  if (bytes.byteLength < WIRE_HEADER_BYTES) {
    throw new Error(`Invalid wire media packet length: ${bytes.byteLength}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = view.getUint32(0, false);
  if (magic !== WIRE_MAGIC) {
    throw new Error(`Invalid wire media packet magic: 0x${magic.toString(16)}`);
  }

  const kind = bytes[4] === 2 ? 'audio' : 'video';
  const codec = decodeCodecByte(bytes[5] ?? 1);
  const flags = bytes[6] ?? 0;
  const ptsUs = view.getBigInt64(8, true);
  const captureTimestampMs = view.getFloat64(16, true);
  const data = bytes.subarray(WIRE_HEADER_BYTES);

  return {
    kind,
    codec,
    ptsUs,
    isConfig: (flags & 1) !== 0,
    isKeyFrame: (flags & 2) !== 0,
    captureTimestampMs,
    data
  };
}

