import type { VideoCodec } from '../mirror-types';

export interface NalUnitSlice {
  readonly startCodeLength: 3 | 4;
  readonly headerByte: number;
  readonly payload: Uint8Array; // includes start code
  readonly nalBody: Uint8Array; // excludes start code
}

export interface InspectedVideoUnit {
  readonly codec: VideoCodec;
  readonly webCodecsCodecString: string;
  readonly containsParameterSet: boolean;
  readonly isKeyFrame: boolean;
  readonly nalTypes: readonly number[];
  readonly parameterSetBytes: Uint8Array | null;
}

/**
 * Zero-copy Annex-B NAL unit scanner supporting both 3-byte (`00 00 01`)
 * and 4-byte (`00 00 00 01`) start codes for H.264 and H.265 streams.
 */
export function scanAnnexBNalUnits(annexBData: Uint8Array): readonly NalUnitSlice[] {
  const starts: Array<{ readonly offset: number; readonly startCodeLen: 3 | 4 }> = [];
  const len = annexBData.byteLength;

  let i = 0;
  while (i + 3 < len) {
    if (annexBData[i] === 0 && annexBData[i + 1] === 0) {
      if (annexBData[i + 2] === 1) {
        starts.push({ offset: i, startCodeLen: 3 });
        i += 3;
        continue;
      }
      if (i + 4 < len && annexBData[i + 2] === 0 && annexBData[i + 3] === 1) {
        starts.push({ offset: i, startCodeLen: 4 });
        i += 4;
        continue;
      }
    }
    i += 1;
  }

  if (starts.length === 0) {
    if (len === 0) return [];
    return [
      {
        startCodeLength: 4,
        headerByte: annexBData[0] ?? 0,
        payload: annexBData,
        nalBody: annexBData
      }
    ];
  }

  const slices: NalUnitSlice[] = [];
  for (let idx = 0; idx < starts.length; idx++) {
    const cur = starts[idx]!;
    const nextOffset = idx + 1 < starts.length ? starts[idx + 1]!.offset : len;
    const bodyStart = cur.offset + cur.startCodeLen;
    if (bodyStart >= nextOffset) continue;
    slices.push({
      startCodeLength: cur.startCodeLen,
      headerByte: annexBData[bodyStart] ?? 0,
      payload: annexBData.subarray(cur.offset, nextOffset),
      nalBody: annexBData.subarray(bodyStart, nextOffset)
    });
  }
  return slices;
}

function toHex2(n: number): string {
  return (n & 0xff).toString(16).padStart(2, '0');
}

export class VideoStreamDemuxer {
  private cachedConfigHeader: Uint8Array | null = null;
  private cachedCodecString: string;

  constructor(private codec: VideoCodec = 'h265') {
    this.cachedCodecString = VideoStreamDemuxer.defaultCodecString(codec);
  }

  public static defaultCodecString(codec: VideoCodec): string {
    switch (codec) {
      case 'h265':
        return 'hev1.1.6.L150.90';
      case 'av1':
        return 'av01.0.08M.08';
      case 'h264':
        return 'avc1.640033';
    }
  }

  public getCodecString(): string {
    return this.cachedCodecString;
  }

  public getCachedConfigHeader(): Uint8Array | null {
    return this.cachedConfigHeader;
  }

  public reset(codec?: VideoCodec): void {
    if (codec) this.codec = codec;
    this.cachedConfigHeader = null;
    this.cachedCodecString = VideoStreamDemuxer.defaultCodecString(this.codec);
  }

  public inspect(
    data: Uint8Array,
    hints: { readonly isConfig?: boolean; readonly isKeyFrame?: boolean } = {}
  ): InspectedVideoUnit {
    if (this.codec === 'av1') {
      return this.inspectAv1(data, hints);
    }

    const nals = scanAnnexBNalUnits(data);
    const nalTypes: number[] = [];
    const configSlices: Uint8Array[] = [];
    let hasParamSet = Boolean(hints.isConfig);
    let isKey = Boolean(hints.isKeyFrame);

    for (const nal of nals) {
      if (this.codec === 'h264') {
        const nalType = nal.headerByte & 0x1f;
        nalTypes.push(nalType);
        if (nalType === 7 || nalType === 8) {
          hasParamSet = true;
          configSlices.push(nal.payload);
          if (nalType === 7 && nal.nalBody.byteLength >= 4) {
            this.cachedCodecString = `avc1.${toHex2(nal.nalBody[1]!)}${toHex2(nal.nalBody[2]!)}${toHex2(nal.nalBody[3]!)}`;
          }
        } else if (nalType === 5) {
          isKey = true;
        }
      } else {
        const nalType = (nal.headerByte >> 1) & 0x3f;
        nalTypes.push(nalType);
        if (nalType === 32 || nalType === 33 || nalType === 34) {
          hasParamSet = true;
          configSlices.push(nal.payload);
        } else if (nalType >= 16 && nalType <= 21) {
          isKey = true;
        }
      }
    }

    if (configSlices.length > 0) {
      const total = configSlices.reduce((sum, s) => sum + s.byteLength, 0);
      const merged = new Uint8Array(total);
      let pos = 0;
      for (const s of configSlices) {
        merged.set(s, pos);
        pos += s.byteLength;
      }
      this.cachedConfigHeader = merged;
    } else if (hints.isConfig && data.byteLength > 0) {
      this.cachedConfigHeader = data.slice();
    }

    return {
      codec: this.codec,
      webCodecsCodecString: this.cachedCodecString,
      containsParameterSet: hasParamSet,
      isKeyFrame: isKey,
      nalTypes,
      parameterSetBytes: this.cachedConfigHeader
    };
  }

  public prepareAnnexBChunkForDecoder(
    data: Uint8Array,
    inspected: InspectedVideoUnit
  ): Uint8Array {
    if (this.codec === 'av1') return data;
    if (!inspected.isKeyFrame || inspected.containsParameterSet || !this.cachedConfigHeader) {
      return data;
    }
    const merged = new Uint8Array(this.cachedConfigHeader.byteLength + data.byteLength);
    merged.set(this.cachedConfigHeader, 0);
    merged.set(data, this.cachedConfigHeader.byteLength);
    return merged;
  }

  private inspectAv1(
    data: Uint8Array,
    hints: { readonly isConfig?: boolean; readonly isKeyFrame?: boolean }
  ): InspectedVideoUnit {
    const obuTypes: number[] = [];
    let hasSeqHeader = Boolean(hints.isConfig);
    let isKey = Boolean(hints.isKeyFrame);

    if (data.byteLength > 0) {
      const header = data[0]!;
      const obuType = (header >> 3) & 0x0f;
      obuTypes.push(obuType);
      if (obuType === 1) {
        hasSeqHeader = true;
        this.cachedConfigHeader = data.slice();
      } else if (obuType === 3 || obuType === 6) {
        if (data.byteLength >= 2) {
          const hasExt = (header & 0x04) !== 0;
          const payloadByte = data[hasExt ? 2 : 1] ?? 0xff;
          if ((payloadByte & 0xe0) === 0) {
            isKey = true;
          }
        }
      }
    }

    return {
      codec: 'av1',
      webCodecsCodecString: this.cachedCodecString,
      containsParameterSet: hasSeqHeader,
      isKeyFrame: isKey,
      nalTypes: obuTypes,
      parameterSetBytes: this.cachedConfigHeader
    };
  }
}

