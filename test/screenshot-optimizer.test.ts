import fs from 'fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ONE_BY_ONE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('screenshot-optimizer', () => {
  const createdFiles: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
    for (const file of createdFiles.splice(0, createdFiles.length)) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
  });

  it('passes through tiny non-image test placeholders without creating temp files', async () => {
    const { optimizeScreenshot } = await import('../src/main/services/mcp/screenshot-optimizer');
    const res = await optimizeScreenshot({
      dataBase64: 'AQID',
      mimeType: 'image/png',
      filePrefix: 'test-placeholder'
    });
    expect(res.dataBase64).toBe('AQID');
    expect(res.mimeType).toBe('image/png');
    expect(res.inlineOptimized).toBe(false);
    expect(res.filePath).toBeUndefined();
  });

  it('saves real image buffers to a temp file and extracts PNG dimensions even outside Electron', async () => {
    const { optimizeScreenshot } = await import('../src/main/services/mcp/screenshot-optimizer');
    const res = await optimizeScreenshot({
      dataBase64: ONE_BY_ONE_PNG_BASE64,
      mimeType: 'image/png',
      filePrefix: 'unit-real-png'
    });
    expect(res.widthPx).toBe(1);
    expect(res.heightPx).toBe(1);
    expect(res.filePath).toBeTruthy();
    if (res.filePath) {
      createdFiles.push(res.filePath);
      expect(fs.existsSync(res.filePath)).toBe(true);
      expect(fs.readFileSync(res.filePath).toString('base64')).toBe(ONE_BY_ONE_PNG_BASE64);
    }
  });

  it('downscales and JPEG-compresses oversized images under maxInlineBase64Chars when Electron nativeImage is available', async () => {
    const resizeCalls: Array<{ width?: number; height?: number }> = [];
    const jpegQualities: number[] = [];

    const mockNativeImage = {
      createFromBuffer: () => {
        let curW = 2560;
        let curH = 1600;
        const makeImg = (w: number, h: number): any => ({
          isEmpty: () => false,
          getSize: () => ({ width: w, height: h }),
          resize: (opts: { width?: number; height?: number }) => {
            curW = opts.width ?? w;
            curH = opts.height ?? h;
            resizeCalls.push({ width: curW, height: curH });
            return makeImg(curW, curH);
          },
          toJPEG: (q: number) => {
            jpegQualities.push(q);
            // First higher-quality / larger width fails budget; smaller quality passes
            const size = q > 65 && curW >= 1280 ? 90_000 : 12_000;
            return Buffer.alloc(size, 0xaa);
          },
          toPNG: () => Buffer.alloc(120_000, 0x89)
        });
        return makeImg(curW, curH);
      }
    };

    const { optimizeScreenshot } = await import('../src/main/services/mcp/screenshot-optimizer');
    const fakeBigPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(80_000, 1)]);
    const res = await optimizeScreenshot({
      buffer: fakeBigPng,
      mimeType: 'image/png',
      maxWidth: 1280,
      maxInlineBase64Chars: 24_000,
      quality: 80,
      filePrefix: 'unit-compress',
      nativeImageApi: mockNativeImage
    });
    if (res.filePath) createdFiles.push(res.filePath);

    expect(resizeCalls[0]).toEqual({ width: 1280, height: 800 });
    expect(jpegQualities).toContain(80);
    expect(jpegQualities).toContain(65);
    expect(res.mimeType).toBe('image/jpeg');
    expect(res.inlineOptimized).toBe(true);
    expect(res.dataBase64.length).toBeLessThanOrEqual(24_000);
    expect(res.originalWidthPx).toBe(2560);
    expect(res.originalHeightPx).toBe(1600);
    expect(res.widthPx).toBe(1280);
    expect(res.heightPx).toBe(800);
  });
});
