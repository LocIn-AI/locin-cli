/**
 * A minimal PNG decoder for the screenshots Playwright writes (8- or 16-bit grayscale, RGB or RGBA,
 * including Adam7-interlaced images), so `locin check --gif` needs no image dependency. Returns
 * RGBA pixels for a band of rows, because a GIF frame only needs the visible part of
 * a full-page screenshot.
 */
import { inflateSync } from 'node:zlib';

export type RgbaImage = { width: number; height: number; data: Uint8Array };

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };
// x start, y start, x step, y step for each Adam7 pass.
const ADAM7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
] as const;
const NON_INTERLACED = [[0, 0, 1, 1]] as const;

export class PngError extends Error {}

export function pngSize(buf: Buffer): { width: number; height: number } {
  if (buf.length < 24 || SIGNATURE.some((b, i) => buf[i] !== b)) throw new PngError('not a PNG file');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decodes rows [rowStart, rowStart + rowCount) of a PNG to RGBA. Rows past the end
 * of the image are left out, so the result can be shorter than asked.
 */
export function decodePng(buf: Buffer, rowStart = 0, rowCount = Infinity): RgbaImage {
  const { width, height } = pngSize(buf);
  let depth = 0;
  let colorType = -1;
  let interlace = 0;
  const idat: Buffer[] = [];
  for (let pos = 8; pos + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const channels = CHANNELS[colorType];
  if ((depth !== 8 && depth !== 16) || !channels) throw new PngError(`unsupported PNG (bit depth ${depth}, color type ${colorType})`);
  if (interlace !== 0 && interlace !== 1) throw new PngError(`unsupported PNG interlace method ${interlace}`);

  const raw = inflateSync(Buffer.concat(idat));
  const sampleBytes = depth / 8;
  const pixelBytes = channels * sampleBytes;
  const passes = interlace ? ADAM7 : NON_INTERLACED;

  const first = Math.max(0, Math.min(height, Math.floor(rowStart)));
  const last = Math.max(first, Math.min(height, first + Math.max(0, Math.floor(Math.min(rowCount, height)))));
  const out = new Uint8Array(width * (last - first) * 4);
  let offset = 0;

  for (const [xStart, yStart, xStep, yStep] of passes) {
    const passWidth = Math.ceil((width - xStart) / xStep);
    const passHeight = Math.ceil((height - yStart) / yStep);
    // Small images can have empty Adam7 passes. They contain no filter bytes either.
    if (passWidth <= 0 || passHeight <= 0) continue;
    const stride = passWidth * pixelBytes;
    const passEnd = offset + passHeight * (stride + 1);
    if (raw.length < passEnd) throw new PngError('truncated PNG data');

    // Filters operate on bytes, not samples, with a fresh previous row for each pass.
    let prev = new Uint8Array(stride);
    let line = new Uint8Array(stride);
    for (let row = 0; row < passHeight; row++) {
      const y = yStart + row * yStep;
      if (y >= last) break;
      const filter = raw[offset];
      for (let i = 0; i < stride; i++) {
        const x = raw[offset + 1 + i];
        const a = i >= pixelBytes ? line[i - pixelBytes] : 0;
        const b = prev[i];
        const c = i >= pixelBytes ? prev[i - pixelBytes] : 0;
        switch (filter) {
          case 0: line[i] = x; break;
          case 1: line[i] = (x + a) & 0xff; break;
          case 2: line[i] = (x + b) & 0xff; break;
          case 3: line[i] = (x + ((a + b) >> 1)) & 0xff; break;
          case 4: line[i] = (x + paeth(a, b, c)) & 0xff; break;
          default: throw new PngError(`bad PNG filter ${filter}`);
        }
      }
      if (y >= first) {
        // Samples are big-endian; the first byte of a 16-bit sample is its high byte.
        for (let x = 0; x < passWidth; x++) {
          const i = x * pixelBytes;
          const o = ((y - first) * width + xStart + x * xStep) * 4;
          if (channels >= 3) {
            out[o] = line[i];
            out[o + 1] = line[i + sampleBytes];
            out[o + 2] = line[i + 2 * sampleBytes];
            out[o + 3] = channels === 4 ? line[i + 3 * sampleBytes] : 255;
          } else {
            out[o] = out[o + 1] = out[o + 2] = line[i];
            out[o + 3] = channels === 2 ? line[i + sampleBytes] : 255;
          }
        }
      }
      offset += stride + 1;
      [prev, line] = [line, prev];
    }
    // The requested band can end within a pass. Continue at the next pass's first scanline.
    offset = passEnd;
  }
  return { width, height: last - first, data: out };
}
