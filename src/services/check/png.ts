/**
 * A minimal PNG decoder for the screenshots Playwright writes (8-bit grayscale, RGB or
 * RGBA, not interlaced), so `locin check --gif` needs no image dependency. Returns
 * RGBA pixels for a band of rows, because a GIF frame only needs the visible part of
 * a full-page screenshot.
 */
import { inflateSync } from 'node:zlib';

export type RgbaImage = { width: number; height: number; data: Uint8Array };

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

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
  if (depth !== 8 || !channels) throw new PngError(`unsupported PNG (bit depth ${depth}, color type ${colorType})`);
  if (interlace) throw new PngError('interlaced PNGs are not supported');

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new PngError('truncated PNG data');

  const first = Math.max(0, Math.min(height, Math.floor(rowStart)));
  const last = Math.max(first, Math.min(height, first + Math.max(0, Math.floor(Math.min(rowCount, height)))));
  const out = new Uint8Array(width * (last - first) * 4);
  let prev = new Uint8Array(stride);
  let line = new Uint8Array(stride);

  for (let y = 0; y < last; y++) {
    const offset = y * (stride + 1);
    const filter = raw[offset];
    for (let i = 0; i < stride; i++) {
      const x = raw[offset + 1 + i];
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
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
      let o = (y - first) * width * 4;
      for (let i = 0; i < stride; i += channels, o += 4) {
        if (channels >= 3) {
          out[o] = line[i];
          out[o + 1] = line[i + 1];
          out[o + 2] = line[i + 2];
          out[o + 3] = channels === 4 ? line[i + 3] : 255;
        } else {
          out[o] = out[o + 1] = out[o + 2] = line[i];
          out[o + 3] = channels === 2 ? line[i + 1] : 255;
        }
      }
    }
    [prev, line] = [line, prev];
  }
  return { width, height: last - first, data: out };
}
