import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';

export const DEFAULT_MAX_INLINE_BASE64_CHARS = 68_000;
export const DEFAULT_DESKTOP_SCREENSHOT_MAX_WIDTH = 1280;
export const DEFAULT_DEVICE_SCREENSHOT_MAX_WIDTH = 1080;
export const DEFAULT_MAX_SCREENSHOT_HEIGHT = 2000;

const SCREENSHOT_DIR_NAME = 'neemo-screenshots';
const MAX_SCREENSHOT_FILES = 50;
const MAX_SCREENSHOT_AGE_MS = 30 * 60_000;
const CLEANUP_INTERVAL_MS = 60_000;

let lastCleanupAt = 0;

interface NativeImageInstance {
  isEmpty(): boolean;
  getSize(): { width: number; height: number };
  resize(options: { width?: number; height?: number; quality?: 'good' | 'better' | 'best' }): NativeImageInstance;
  toJPEG(quality: number): Buffer;
  toPNG(): Buffer;
}

interface NativeImageApi {
  createFromBuffer(buffer: Buffer): NativeImageInstance;
}

export interface OptimizeScreenshotInput {
  readonly buffer?: Buffer;
  readonly dataBase64?: string;
  readonly mimeType: string;
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly maxInlineBase64Chars?: number;
  readonly quality?: number;
  readonly saveToFile?: boolean;
  readonly filePrefix?: string;
  /** Optional NativeImage override for unit tests outside Electron. */
  readonly nativeImageApi?: NativeImageApi;
}

export interface OptimizeScreenshotResult {
  readonly dataBase64: string;
  readonly mimeType: string;
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly originalWidthPx?: number;
  readonly originalHeightPx?: number;
  readonly originalBytes: number;
  readonly inlineBytes: number;
  readonly filePath?: string;
  readonly inlineOptimized: boolean;
}

function getNativeImageApi(): NativeImageApi | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { nativeImage?: NativeImageApi };
    if (electron?.nativeImage && typeof electron.nativeImage.createFromBuffer === 'function') {
      return electron.nativeImage;
    }
  } catch {
    // Running outside Electron (for example, in unit tests).
  }
  return null;
}

function hasKnownImageMagic(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  // PNG
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true;
  // JPEG
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true;
  // WEBP (RIFF....WEBP)
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return true;
  return false;
}

function extFromMimeType(mimeType: string): 'png' | 'jpg' | 'webp' {
  const lower = mimeType.toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  return 'png';
}

function parsePngDimensions(buf: Buffer): { widthPx?: number; heightPx?: number } {
  if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return {
      widthPx: buf.readUInt32BE(16),
      heightPx: buf.readUInt32BE(20)
    };
  }
  return {};
}

function parseJpegDimensions(buf: Buffer): { widthPx?: number; heightPx?: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return {};
  let offset = 2;
  while (offset + 9 < buf.length) {
    if (buf[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    const marker = buf[offset + 1]!;
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(offset + 2);
    if (segLen < 2 || offset + 2 + segLen > buf.length) break;
    // SOF0..SOF3 markers contain frame dimensions
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3) {
      if (offset + 9 <= buf.length) {
        return {
          heightPx: buf.readUInt16BE(offset + 5),
          widthPx: buf.readUInt16BE(offset + 7)
        };
      }
      break;
    }
    offset += 2 + segLen;
  }
  return {};
}

export function parseImageDimensions(buf: Buffer, mimeType: string): { widthPx?: number; heightPx?: number } {
  if (mimeType.toLowerCase().includes('png') || (buf[0] === 0x89 && buf[1] === 0x50)) {
    return parsePngDimensions(buf);
  }
  if (mimeType.toLowerCase().includes('jpeg') || mimeType.toLowerCase().includes('jpg') || (buf[0] === 0xff && buf[1] === 0xd8)) {
    return parseJpegDimensions(buf);
  }
  return {};
}

export function getScreenshotTempDir(): string {
  return path.join(os.tmpdir(), SCREENSHOT_DIR_NAME);
}

async function cleanupScreenshotDir(dir: string): Promise<void> {
  const now = Date.now();
  if (now - lastCleanupAt < CLEANUP_INTERVAL_MS) return;
  lastCleanupAt = now;
  try {
    const names = await fs.readdir(dir);
    const stats = await Promise.all(
      names.map(async name => {
        const fullPath = path.join(dir, name);
        try {
          const st = await fs.stat(fullPath);
          return { fullPath, mtimeMs: st.mtimeMs, isFile: st.isFile() };
        } catch {
          return null;
        }
      })
    );
    const files = stats
      .filter((item): item is { fullPath: string; mtimeMs: number; isFile: boolean } => Boolean(item && item.isFile))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    const removals: Promise<void>[] = [];
    for (let i = 0; i < files.length; i++) {
      const entry = files[i]!;
      if (i >= MAX_SCREENSHOT_FILES || now - entry.mtimeMs > MAX_SCREENSHOT_AGE_MS) {
        removals.push(fs.unlink(entry.fullPath).catch(() => {}));
      }
    }
    await Promise.all(removals);
  } catch {
    // Ignore cleanup errors.
  }
}

export async function saveScreenshotToTempFile(
  buffer: Buffer,
  mimeType: string,
  prefix = 'shot'
): Promise<string | undefined> {
  if (buffer.length === 0) return undefined;
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32) || 'shot';
  const dir = getScreenshotTempDir();
  const ext = extFromMimeType(mimeType);
  const filePath = path.join(dir, `${safePrefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`);
  try {
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(filePath, buffer);
    void cleanupScreenshotDir(dir);
    return filePath;
  } catch {
    return undefined;
  }
}

function normalizeJpegQuality(quality: number | undefined): number {
  if (typeof quality !== 'number' || !Number.isFinite(quality) || quality <= 0) return 78;
  const pct = quality <= 1 ? Math.round(quality * 100) : Math.round(quality);
  return Math.max(35, Math.min(92, pct));
}

function resolveScaledDimensions(
  origW: number,
  origH: number,
  maxWidth: number | undefined,
  maxHeight: number | undefined,
  extraScale = 1
): { width: number; height: number; resized: boolean } {
  let scale = extraScale;
  if (maxWidth && origW * scale > maxWidth) {
    scale = Math.min(scale, maxWidth / origW);
  }
  if (maxHeight && origH * scale > maxHeight) {
    scale = Math.min(scale, maxHeight / origH);
  }
  if (scale >= 0.999) {
    return { width: origW, height: origH, resized: false };
  }
  return {
    width: Math.max(1, Math.round(origW * scale)),
    height: Math.max(1, Math.round(origH * scale)),
    resized: true
  };
}

/**
 * Persist full-resolution image bytes to a temporary file (when real image data is present)
 * and ensure inline base64 stays compact enough for MCP transports and LLM token budgets.
 */
export async function optimizeScreenshot(input: OptimizeScreenshotInput): Promise<OptimizeScreenshotResult> {
  const rawBuf = input.buffer ?? Buffer.from(input.dataBase64 ?? '', 'base64');
  const originalBase64 = input.dataBase64 ?? rawBuf.toString('base64');
  const parsedDims = parseImageDimensions(rawBuf, input.mimeType);
  const initialWidth = input.widthPx && input.widthPx > 0 ? input.widthPx : parsedDims.widthPx;
  const initialHeight = input.heightPx && input.heightPx > 0 ? input.heightPx : parsedDims.heightPx;

  const shouldSave = input.saveToFile !== false && (hasKnownImageMagic(rawBuf) || rawBuf.length >= 64);
  const filePath = shouldSave ? await saveScreenshotToTempFile(rawBuf, input.mimeType, input.filePrefix) : undefined;

  const maxChars = Math.max(8_192, input.maxInlineBase64Chars ?? DEFAULT_MAX_INLINE_BASE64_CHARS);
  const maxHeight = input.maxHeight ?? DEFAULT_MAX_SCREENSHOT_HEIGHT;

  const ni = input.nativeImageApi ?? getNativeImageApi();
  if (!ni || rawBuf.length === 0) {
    return {
      dataBase64: originalBase64,
      mimeType: input.mimeType,
      ...(initialWidth ? { widthPx: initialWidth, originalWidthPx: initialWidth } : {}),
      ...(initialHeight ? { heightPx: initialHeight, originalHeightPx: initialHeight } : {}),
      originalBytes: rawBuf.length,
      inlineBytes: rawBuf.length,
      ...(filePath ? { filePath } : {}),
      inlineOptimized: false
    };
  }

  let img: NativeImageInstance;
  try {
    img = ni.createFromBuffer(rawBuf);
  } catch {
    return {
      dataBase64: originalBase64,
      mimeType: input.mimeType,
      ...(initialWidth ? { widthPx: initialWidth, originalWidthPx: initialWidth } : {}),
      ...(initialHeight ? { heightPx: initialHeight, originalHeightPx: initialHeight } : {}),
      originalBytes: rawBuf.length,
      inlineBytes: rawBuf.length,
      ...(filePath ? { filePath } : {}),
      inlineOptimized: false
    };
  }

  if (!img || img.isEmpty()) {
    return {
      dataBase64: originalBase64,
      mimeType: input.mimeType,
      ...(initialWidth ? { widthPx: initialWidth, originalWidthPx: initialWidth } : {}),
      ...(initialHeight ? { heightPx: initialHeight, originalHeightPx: initialHeight } : {}),
      originalBytes: rawBuf.length,
      inlineBytes: rawBuf.length,
      ...(filePath ? { filePath } : {}),
      inlineOptimized: false
    };
  }

  const size = img.getSize();
  const origW = size.width > 0 ? size.width : (initialWidth ?? 0);
  const origH = size.height > 0 ? size.height : (initialHeight ?? 0);

  const needsDimensionClamp =
    origW > 0 &&
    origH > 0 &&
    ((typeof input.maxWidth === 'number' && origW > input.maxWidth) || origH > maxHeight);
  const needsSizeReduction = originalBase64.length > maxChars;

  if (!needsDimensionClamp && !needsSizeReduction) {
    return {
      dataBase64: originalBase64,
      mimeType: input.mimeType,
      ...(origW > 0 ? { widthPx: origW, originalWidthPx: origW } : {}),
      ...(origH > 0 ? { heightPx: origH, originalHeightPx: origH } : {}),
      originalBytes: rawBuf.length,
      inlineBytes: rawBuf.length,
      ...(filePath ? { filePath } : {}),
      inlineOptimized: false
    };
  }

  const startQ = normalizeJpegQuality(input.quality);
  const qualitySteps = Array.from(new Set([startQ, Math.min(startQ, 65), 52, 40]));
  const scaleSteps = [1, 0.8, 0.65, 0.5, 0.35];

  let bestBuf = rawBuf;
  let bestBase64 = originalBase64;
  let bestW = origW;
  let bestH = origH;

  outer: for (const scale of scaleSteps) {
    const dims = origW > 0 && origH > 0
      ? resolveScaledDimensions(origW, origH, input.maxWidth, maxHeight, scale)
      : { width: 0, height: 0, resized: false };
    const candidateImg = dims.resized
      ? img.resize({ width: dims.width, height: dims.height, quality: 'better' })
      : img;

    for (const q of qualitySteps) {
      const encoded = candidateImg.toJPEG(q);
      const b64 = encoded.toString('base64');
      bestBuf = encoded;
      bestBase64 = b64;
      bestW = dims.width || origW;
      bestH = dims.height || origH;
      if (b64.length <= maxChars) {
        break outer;
      }
    }
  }

  return {
    dataBase64: bestBase64,
    mimeType: 'image/jpeg',
    ...(bestW > 0 ? { widthPx: bestW } : {}),
    ...(bestH > 0 ? { heightPx: bestH } : {}),
    ...(origW > 0 ? { originalWidthPx: origW } : {}),
    ...(origH > 0 ? { originalHeightPx: origH } : {}),
    originalBytes: rawBuf.length,
    inlineBytes: bestBuf.length,
    ...(filePath ? { filePath } : {}),
    inlineOptimized: true
  };
}
