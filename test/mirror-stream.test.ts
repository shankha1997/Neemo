import { describe, expect, it } from 'vitest';
import {
  IMMUTABLE_SCREEN_ALWAYS_ON_POLICY,
  StreamInvariantViolationError,
  assertScreenAlwaysOnPolicy,
  createMirrorSessionConfig
} from '../src/shared/mirror-types';
import { mapClientPointToDevice, mapDevicePointToOverlayCss } from '../src/shared/mirror/coordinate-mapper';
import { VideoStreamDemuxer, scanAnnexBNalUnits } from '../src/shared/mirror/nal-demuxer';
import { OpusAudioDemuxer } from '../src/shared/mirror/opus-demuxer';
import { decodeWireMediaPacket, encodeWireMediaPacket } from '../src/shared/mirror/wire-frame-codec';
import { filterLogEntries, parseDisplayMetrics, parseLogcatLine, parseUiAutomatorXml } from '../src/main/services/mirror/adb-parsers';
import { AnnexBAccessUnitFramer } from '../src/main/services/mirror/annexb-framer';
import {
  ScrcpyPacketStreamParser,
  buildScrcpyServerArgs,
  encodeInjectTouchEvent
} from '../src/main/services/mirror/scrcpy-protocol';

describe('Device Mirror invariants, demuxers, protocol, and ADB parsers', () => {
  it('enforces the physical screen always-ON invariant at runtime and in server args', () => {
    const cfg = createMirrorSessionConfig({ deviceId: 'R58N1234', targetFps: 90, bitrateMbps: 16 });
    expect(cfg.powerPolicy).toEqual(IMMUTABLE_SCREEN_ALWAYS_ON_POLICY);

    expect(() =>
      assertScreenAlwaysOnPolicy({ stayAwake: false, turnScreenOff: false, powerOffOnClose: false } as unknown as typeof IMMUTABLE_SCREEN_ALWAYS_ON_POLICY)
    ).toThrow(StreamInvariantViolationError);
    expect(() =>
      assertScreenAlwaysOnPolicy({ stayAwake: true, turnScreenOff: true, powerOffOnClose: false } as unknown as typeof IMMUTABLE_SCREEN_ALWAYS_ON_POLICY)
    ).toThrow(StreamInvariantViolationError);

    const args = buildScrcpyServerArgs(cfg, '00abcdef');
    expect(args).toContain('stay_awake=true');
    expect(args).toContain('power_off_on_close=false');
    expect(args).not.toContain('turn_screen_off=true');
  });

  it('round-trips MIRF binary packets across main->worker wire boundary', () => {
    const payload = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x80, 0x1e]);
    const encoded = encodeWireMediaPacket({
      kind: 'video',
      codec: 'h264',
      ptsUs: 123_456n,
      isConfig: true,
      isKeyFrame: false,
      captureTimestampMs: 1700000000.5,
      data: payload
    });
    const decoded = decodeWireMediaPacket(encoded);
    expect(decoded.kind).toBe('video');
    expect(decoded.codec).toBe('h264');
    expect(decoded.ptsUs).toBe(123_456n);
    expect(decoded.isConfig).toBe(true);
    expect(decoded.isKeyFrame).toBe(false);
    expect(Array.from(decoded.data)).toEqual(Array.from(payload));
  });

  it('extracts Annex-B SPS/PPS config sets and prepends them to IDR keyframes', () => {
    const demuxer = new VideoStreamDemuxer('h264');
    const spsPps = new Uint8Array([
      0, 0, 0, 1, 0x67, 0x64, 0x00, 0x2a,
      0, 0, 0, 1, 0x68, 0xee, 0x3c, 0x80
    ]);
    const nals = scanAnnexBNalUnits(spsPps);
    expect(nals).toHaveLength(2);

    const cfgInspect = demuxer.inspect(spsPps, { isConfig: true });
    expect(cfgInspect.containsParameterSet).toBe(true);
    expect(cfgInspect.webCodecsCodecString).toBe('avc1.64002a');

    const idrOnly = new Uint8Array([0, 0, 0, 1, 0x65, 0x88, 0x84, 0x21]);
    const idrInspect = demuxer.inspect(idrOnly, { isKeyFrame: true });
    expect(idrInspect.isKeyFrame).toBe(true);
    const prepared = demuxer.prepareAnnexBChunkForDecoder(idrOnly, idrInspect);
    expect(prepared.byteLength).toBe(spsPps.byteLength + idrOnly.byteLength);
  });

  it('parses OpusHead configuration header into AudioDecoderConfig', () => {
    const demuxer = new OpusAudioDemuxer();
    const head = new Uint8Array(19);
    head.set(new TextEncoder().encode('OpusHead'), 0);
    head[8] = 1;
    head[9] = 2;
    const view = new DataView(head.buffer);
    view.setUint32(12, 48000, true);

    const info = demuxer.inspectPacket(head, true);
    expect(info.isOpusHeadConfig).toBe(true);
    const cfg = demuxer.getDecoderConfig();
    expect(cfg.codec).toBe('opus');
    expect(cfg.sampleRate).toBe(48000);
    expect(cfg.numberOfChannels).toBe(2);
    expect(cfg.description?.byteLength).toBe(19);
  });

  it('reassembles split Annex-B screenrecord chunks cleanly into access units', () => {
    const aus: Uint8Array[] = [];
    const framer = new AnnexBAccessUnitFramer('h264', au => aus.push(au));
    // SPS + IDR (one AU) followed by non-IDR P-frame
    const stream = new Uint8Array([
      0, 0, 0, 1, 0x67, 0x42, 0x80, 0x1e,
      0, 0, 0, 1, 0x65, 0x88, 0x99,
      0, 0, 0, 1, 0x41, 0x9a, 0x11
    ]);
    framer.push(stream.subarray(0, 6));
    framer.push(stream.subarray(6));
    framer.flush();
    expect(aus).toHaveLength(2);
  });

  it('parses framed scrcpy stream packets across chunk splits and encodes HID touch events', () => {
    const parser = new ScrcpyPacketStreamParser();
    const payload = new Uint8Array([1, 2, 3, 4]);
    const frame = new Uint8Array(12 + payload.byteLength);
    const view = new DataView(frame.buffer);
    // KEYFRAME bit (bit 62) + pts=500
    view.setBigUint64(0, (1n << 62n) | 500n, false);
    view.setUint32(8, payload.byteLength, false);
    frame.set(payload, 12);

    expect(parser.push(frame.subarray(0, 7))).toHaveLength(0);
    const parsed = parser.push(frame.subarray(7));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.isKeyFrame).toBe(true);
    expect(parsed[0]!.ptsUs).toBe(500n);
    expect(Array.from(parsed[0]!.payload)).toEqual([1, 2, 3, 4]);

    const touch = encodeInjectTouchEvent({
      action: 'down',
      pointerId: -1n,
      xPx: 540,
      yPx: 1200,
      screenWidthPx: 1080,
      screenHeightPx: 2400,
      pressure: 1
    });
    expect(touch.byteLength).toBe(32);
    expect(touch[0]).toBe(2);
  });

  it('maps client coordinates to physical device pixels and overlays inversely', () => {
    const pt = mapClientPointToDevice(150, 300, { left: 100, top: 100, width: 200, height: 400 }, 1080, 2400);
    expect(pt.xPx).toBe(240);
    expect(pt.yPx).toBe(1200);
    expect(pt.insideViewport).toBe(true);

    const css = mapDevicePointToOverlayCss(240, 1200, 200, 400, 1080, 2400);
    expect(Math.round(css.cssX)).toBe(50);
    expect(Math.round(css.cssY)).toBe(200);
  });

  it('parses ADB display metrics, UIAutomator accessibility XML, and Logcat entries', () => {
    const metrics = parseDisplayMetrics('Physical size: 1080x2400\nOverride size: 720x1600', 'Physical density: 420', 'mRotation=1 fps=120.0');
    expect(metrics.display.widthPx).toBe(720);
    expect(metrics.display.refreshRateHz).toBe(120);
    expect(metrics.orientation).toBe(90);

    const xml = `<hierarchy rotation="0"><node index="0" text="Sign In" resource-id="com.app:id/login" class="android.widget.Button" package="com.app" content-desc="" clickable="true" scrollable="false" focused="false" enabled="true" checked="false" bounds="[100,200][500,320]"/></hierarchy>`;
    const tree = parseUiAutomatorXml('dev-1', xml);
    expect(tree.flatNodes).toHaveLength(1);
    expect(tree.flatNodes[0]!.center).toEqual([300, 260]);

    const log = parseLogcatLine('11-30 22:01:02.123  1234  5678 E ReactNativeJS: Unhandled Promise');
    expect(log?.priority).toBe('E');
    expect(log?.tag).toBe('ReactNativeJS');
    expect(filterLogEntries([log!], { priority: 'E', searchRegex: 'Promise' })).toHaveLength(1);
  });
});

