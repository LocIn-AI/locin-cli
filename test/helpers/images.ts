// Test-only image helpers: a PNG encoder (every filter type, so the decoder's
// unfiltering is covered) and a GIF block reader to check what `--gif` writes.
import { deflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, body: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length);
  const tb = Buffer.concat([Buffer.from(type, 'latin1'), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(tb));
  return Buffer.concat([len, tb, crc]);
}
function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Encodes RGBA (channels 4) or RGB (channels 3) pixels; row y uses filter y % 5. */
export function encodePng(width: number, height: number, rgba: Uint8Array, channels: 3 | 4 = 4): Buffer {
  const stride = width * channels;
  const rows: number[] = [];
  const line = (y: number) => {
    const out = new Uint8Array(stride);
    for (let x = 0; x < width; x++) for (let k = 0; k < channels; k++) out[x * channels + k] = rgba[(y * width + x) * 4 + k];
    return out;
  };
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const cur = line(y);
    const filter = y % 5;
    rows.push(filter);
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      const pred = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter];
      rows.push((cur[i] - pred) & 0xff);
    }
    prev = cur;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export type GifInfo = { width: number; height: number; loop: number | null; frames: Array<{ delayMs: number; palette: number[][] }> };

/** Walks the blocks of a GIF: size, loop count, and each frame's delay and palette. */
export function readGif(buf: Buffer): GifInfo {
  if (buf.toString('latin1', 0, 6) !== 'GIF89a') throw new Error('not a GIF89a');
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  const table = (flags: number, at: number) => {
    const n = flags & 0x80 ? 1 << ((flags & 7) + 1) : 0;
    const colors: number[][] = [];
    for (let i = 0; i < n; i++) colors.push([buf[at + i * 3], buf[at + i * 3 + 1], buf[at + i * 3 + 2]]);
    return { colors, end: at + n * 3 };
  };
  const skipSubBlocks = (at: number) => {
    while (buf[at] !== 0) at += buf[at] + 1;
    return at + 1;
  };
  let { colors: global, end: pos } = table(buf[10], 13);
  let loop: number | null = null;
  let delay = 0;
  const frames: GifInfo['frames'] = [];
  for (;;) {
    const b = buf[pos];
    if (b === 0x3b) break;
    if (b === 0x21) {
      const label = buf[pos + 1];
      if (label === 0xf9) delay = buf.readUInt16LE(pos + 4) * 10;
      if (label === 0xff && buf.toString('latin1', pos + 3, pos + 14) === 'NETSCAPE2.0') loop = buf.readUInt16LE(pos + 16);
      pos = skipSubBlocks(pos + 2);
    } else if (b === 0x2c) {
      const local = table(buf[pos + 9], pos + 10);
      frames.push({ delayMs: delay, palette: local.colors.length ? local.colors : global });
      pos = skipSubBlocks(local.end + 1);
    } else {
      throw new Error(`unexpected GIF block 0x${b.toString(16)} at ${pos}`);
    }
  }
  return { width, height, loop, frames };
}
