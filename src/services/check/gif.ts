/**
 * GIF flipbooks for `locin check --gif`: one animated GIF per page × viewport that
 * cycles through the locales, with every finding boxed in red and the locale code in
 * a keycap label. Frame composition is pure (RGBA buffers in, RGBA out) and
 * unit-tested; encoding uses gifenc.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import type { Finding } from './analyze';
import { CAP_HEIGHT, GLYPH_HEIGHT, GLYPH_WIDTH, glyph, hasDescender } from './font';
import { pageSlug, type Viewport } from './options';
import type { Rect } from './pageScript';
import { decodePng, pngSize, type RgbaImage } from './png';
import type { GifRecord, RenderRecord } from './report';

export const GIF_DEFAULT_WIDTH = 800;
export const GIF_MIN_WIDTH = 160;
export const GIF_MAX_WIDTH = 2000;
export const GIF_DELAY_MS = 1200;
export const GIF_MAX_FRAMES = 8;
export const GIF_MAX_BYTES = 3 * 1024 * 1024;
/** When a GIF is over GIF_MAX_BYTES it is re-encoded narrower, down to this width. */
const SHRINK_FLOOR = 320;
const BOX_THICKNESS = 3;

type Rgb = readonly [number, number, number];
export const BOX_COLOR: Rgb = [229, 19, 29]; // #e5131d, the same red as the highlight crops
const KEY_BG: Rgb = [31, 35, 40]; // #1f2328
const KEY_BORDER: Rgb = [110, 118, 129]; // #6e7681
const KEY_TEXT: Rgb = [255, 255, 255];
/** Colors that must come out exact, whatever the quantizer keeps. */
const RESERVED: Rgb[] = [BOX_COLOR, KEY_BG, KEY_BORDER, KEY_TEXT];

export function blankImage(width: number, height: number, fill: Rgb = [255, 255, 255]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

function setPixel(img: RgbaImage, x: number, y: number, c: Rgb) {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height) return;
  const o = (y * img.width + x) * 4;
  img.data[o] = c[0];
  img.data[o + 1] = c[1];
  img.data[o + 2] = c[2];
  img.data[o + 3] = 255;
}

/**
 * Copies the w×h area at (x, y) of `src` onto white: areas outside `src` stay white,
 * and transparent pixels are composited over white (a GIF frame has no alpha here).
 */
export function cropImage(src: RgbaImage, x: number, y: number, w: number, h: number): RgbaImage {
  const out = blankImage(w, h);
  for (let row = 0; row < h; row++) {
    const sy = y + row;
    if (sy < 0 || sy >= src.height) continue;
    for (let col = 0; col < w; col++) {
      const sx = x + col;
      if (sx < 0 || sx >= src.width) continue;
      const s = (sy * src.width + sx) * 4;
      const o = (row * w + col) * 4;
      const a = src.data[s + 3];
      if (a === 255) {
        out.data[o] = src.data[s];
        out.data[o + 1] = src.data[s + 1];
        out.data[o + 2] = src.data[s + 2];
      } else {
        for (let k = 0; k < 3; k++) out.data[o + k] = Math.round((src.data[s + k] * a + 255 * (255 - a)) / 255);
      }
    }
  }
  return out;
}

/** Area-average downscale (each output pixel is the mean of the source pixels it covers). */
export function downscale(src: RgbaImage, width: number, height: number): RgbaImage {
  if (width === src.width && height === src.height) return { width, height, data: new Uint8Array(src.data) };
  const bounds = (n: number, from: number) => {
    const start = new Int32Array(n);
    const end = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      start[i] = Math.min(from - 1, Math.floor((i * from) / n));
      end[i] = Math.max(start[i] + 1, Math.min(from, Math.floor(((i + 1) * from) / n)));
    }
    return { start, end };
  };
  const xs = bounds(width, src.width);
  const ys = bounds(height, src.height);
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = ys.start[y]; sy < ys.end[y]; sy++) {
        let s = (sy * src.width + xs.start[x]) * 4;
        for (let sx = xs.start[x]; sx < xs.end[x]; sx++, s += 4) {
          r += src.data[s];
          g += src.data[s + 1];
          b += src.data[s + 2];
          a += src.data[s + 3];
          n++;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }
  return { width, height, data: out };
}

/**
 * Strokes a box `thickness` pixels wide just outside `rect` (output pixels), so the
 * text it marks stays readable. Parts outside the image are clipped.
 */
export function drawRect(img: RgbaImage, rect: Rect, color: Rgb = BOX_COLOR, thickness = BOX_THICKNESS) {
  const x0 = Math.floor(rect.x);
  const y0 = Math.floor(rect.y);
  const x1 = Math.max(x0 + 1, Math.ceil(rect.x + rect.width));
  const y1 = Math.max(y0 + 1, Math.ceil(rect.y + rect.height));
  for (let y = y0 - thickness; y < y1 + thickness; y++) {
    if (y < 0 || y >= img.height) continue;
    const band = y < y0 || y >= y1;
    for (let x = x0 - thickness; x < x1 + thickness; x++) {
      if (band || x < x0 || x >= x1) setPixel(img, x, y, color);
    }
  }
}

function fillRoundedRect(img: RgbaImage, left: number, top: number, w: number, h: number, radius: number, c: Rgb) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x < radius ? radius - x - 0.5 : x >= w - radius ? x - (w - radius) + 0.5 : 0;
      const dy = y < radius ? radius - y - 0.5 : y >= h - radius ? y - (h - radius) + 0.5 : 0;
      if (dx * dx + dy * dy <= radius * radius) setPixel(img, left + x, top + y, c);
    }
  }
}

/** Size of the keycap label for `text` at `scale`. */
export function labelSize(text: string, scale: number): { width: number; height: number } {
  const n = Math.max(1, [...text].length);
  const textW = n * GLYPH_WIDTH * scale + (n - 1) * scale;
  const textH = (hasDescender(text) ? GLYPH_HEIGHT : CAP_HEIGHT) * scale;
  return { width: textW + 2 * 4 * scale + 2, height: textH + 2 * 3 * scale + 2 };
}

/** Draws `text` (a locale code) as a dark rounded keycap in the bottom-left corner. */
export function drawLabel(img: RgbaImage, text: string, scale = img.width >= 300 ? 2 : 1): Rect {
  const { width, height } = labelSize(text, scale);
  const margin = 6 * scale;
  const left = margin;
  const top = Math.max(0, img.height - margin - height);
  const radius = 3 * scale;
  fillRoundedRect(img, left, top, width, height, radius + 1, KEY_BORDER);
  fillRoundedRect(img, left + 1, top + 1, width - 2, height - 2, radius, KEY_BG);
  let x = left + 1 + 4 * scale;
  const y = top + 1 + 3 * scale;
  for (const ch of text) {
    const rows = glyph(ch);
    for (let gy = 0; gy < GLYPH_HEIGHT; gy++) {
      for (let gx = 0; gx < GLYPH_WIDTH; gx++) {
        if (!rows[gy][gx]) continue;
        for (let py = 0; py < scale; py++) for (let px = 0; px < scale; px++) setPixel(img, x + gx * scale + px, y + gy * scale + py, KEY_TEXT);
      }
    }
    x += (GLYPH_WIDTH + 1) * scale;
  }
  return { x: left, y: top, width, height };
}

/**
 * Picks the frames for a flipbook: the source locale first, then up to `max - 1`
 * other locales, preferring those with the most findings, kept in their original
 * order. Returns what was left out too.
 */
export function selectFrames<T extends { locale: string; findings: number }>(items: T[], sourceLocale: string, max = GIF_MAX_FRAMES): { kept: T[]; omitted: T[] } {
  if (items.length <= max) return { kept: items, omitted: [] };
  const source = items.find((i) => i.locale === sourceLocale);
  const others = items.filter((i) => i !== source);
  const ranked = [...others].sort((a, b) => b.findings - a.findings || others.indexOf(a) - others.indexOf(b));
  const chosen = new Set<T>(ranked.slice(0, source ? max - 1 : max));
  if (source) chosen.add(source);
  return { kept: items.filter((i) => chosen.has(i)), omitted: items.filter((i) => !chosen.has(i)) };
}

/**
 * The top of the viewport-high window shown in every frame: 0 (the page as a visitor
 * first sees it) unless a lower window shows more finding boxes. One window for all
 * frames, so the locales line up when the GIF flips.
 */
export function pickCropTop(rectsPerFrame: Rect[][], windowHeight: number, pageHeight: number, margin = 24): number {
  const maxTop = Math.max(0, pageHeight - windowHeight);
  const all = rectsPerFrame.flat();
  const visible = (top: number) => all.filter((r) => r.y >= top && r.y < top + windowHeight).length;
  let best = 0;
  let bestCount = visible(0);
  const candidates = [...new Set(all.map((r) => Math.min(maxTop, Math.max(0, Math.floor(r.y - margin)))))].sort((a, b) => a - b);
  for (const top of candidates) {
    const n = visible(top);
    if (n > bestCount) {
      best = top;
      bestCount = n;
    }
  }
  return best;
}

export type FrameInput = {
  locale: string;
  /** The viewport-wide, window-high crop of the screenshot, in CSS pixels. */
  image: RgbaImage;
  /** Finding boxes in CSS pixels, relative to the crop. */
  rects: Rect[];
};

/** Scales a frame to `width`, then draws its boxes and locale label. */
export function composeFrame(frame: FrameInput, width: number): RgbaImage {
  const scale = width / frame.image.width;
  const height = Math.max(1, Math.round(frame.image.height * scale));
  const out = downscale(frame.image, width, height);
  for (const r of frame.rects) drawRect(out, { x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale });
  drawLabel(out, frame.locale);
  return out;
}

/** Encodes frames (all the same size) as a GIF that loops forever. */
export function encodeGif(frames: RgbaImage[], delayMs = GIF_DELAY_MS): Uint8Array {
  const gif = GIFEncoder();
  for (const f of frames) {
    // gifenc reads the pixels through a Uint32Array over the whole buffer.
    const data = f.data.byteOffset === 0 && f.data.byteLength === f.data.buffer.byteLength ? f.data : new Uint8Array(f.data);
    const palette = quantize(data, 256 - RESERVED.length, { format: 'rgb565' });
    for (const c of RESERVED) {
      if (!palette.some((p) => p[0] === c[0] && p[1] === c[1] && p[2] === c[2])) palette.push([c[0], c[1], c[2]]);
    }
    const index = applyPalette(data, palette, 'rgb565');
    gif.writeFrame(index, f.width, f.height, { palette, delay: delayMs, repeat: 0 });
  }
  gif.finish();
  return gif.bytes();
}

export type FlipbookFrame = { locale: string; screenshot: string; findings: Finding[] };

export type FlipbookOptions = { width: number; delayMs?: number; maxFrames?: number; maxBytes?: number };

/**
 * Builds one flipbook GIF from full-page screenshots and writes it to `file`.
 * Returns null when fewer than two frames have a screenshot.
 */
export function buildFlipbook(
  frames: FlipbookFrame[],
  viewport: Viewport,
  sourceLocale: string,
  file: string,
  opts: FlipbookOptions,
): Omit<GifRecord, 'page' | 'viewport' | 'file'> | null {
  const usable = frames.filter((f) => fs.existsSync(f.screenshot));
  if (usable.length < 2) return null;
  const selected = selectFrames(
    usable.map((frame) => ({ frame, locale: frame.locale, findings: frame.findings.length })),
    sourceLocale,
    opts.maxFrames ?? GIF_MAX_FRAMES,
  );
  const kept = selected.kept.map((s) => s.frame);
  const omitted = selected.omitted.map((s) => s.frame);

  const pngs = kept.map((f) => fs.readFileSync(f.screenshot));
  const pageHeight = Math.max(...pngs.map((b) => pngSize(b).height));
  const rectsOf = (f: FlipbookFrame) => f.findings.map((x) => x.rect).filter((r): r is Rect => !!r && r.width > 0 && r.height > 0);
  const top = pickCropTop(kept.map(rectsOf), viewport.height, pageHeight);

  let boxes = 0;
  let outside = 0;
  const inputs: FrameInput[] = kept.map((f, i) => {
    const band = decodePng(pngs[i], top, viewport.height);
    const image = cropImage(band, 0, 0, viewport.width, viewport.height);
    const rects: Rect[] = [];
    for (const r of rectsOf(f)) {
      const rel = { x: r.x, y: r.y - top, width: r.width, height: r.height };
      if (rel.y + rel.height <= 0 || rel.y >= viewport.height || rel.x + rel.width <= 0 || rel.x >= viewport.width) outside++;
      else {
        boxes++;
        rects.push(rel);
      }
    }
    return { locale: f.locale, image, rects };
  });

  const maxBytes = opts.maxBytes ?? GIF_MAX_BYTES;
  let width = Math.min(opts.width, viewport.width);
  let bytes: Uint8Array;
  let height: number;
  for (;;) {
    const composed = inputs.map((f) => composeFrame(f, width));
    height = composed[0].height;
    bytes = encodeGif(composed, opts.delayMs ?? GIF_DELAY_MS);
    if (bytes.length <= maxBytes || width <= SHRINK_FLOOR) break;
    width = Math.max(SHRINK_FLOOR, Math.round(width * 0.75));
  }

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return {
    locales: kept.map((f) => f.locale),
    omittedLocales: omitted.map((f) => f.locale),
    width,
    height,
    bytes: bytes.length,
    cropTop: top,
    boxes,
    boxesOutsideFrame: outside,
  };
}

export const gifFileName = (page: string, viewport: string) => `gifs/${pageSlug(page)}-${viewport}.gif`;

/** One flipbook per page × viewport, from the renders and findings of a check run. */
export function writeFlipbooks(args: {
  outDir: string;
  pages: string[];
  viewports: Viewport[];
  locales: string[];
  sourceLocale: string;
  renders: RenderRecord[];
  findings: Finding[];
  width: number;
  log: (line: string) => void;
}): GifRecord[] {
  const records: GifRecord[] = [];
  for (const viewport of args.viewports) {
    for (const page of args.pages) {
      const frames: FlipbookFrame[] = [];
      for (const locale of args.locales) {
        const render = args.renders.find((r) => r.page === page && r.viewport === viewport.label && r.locale === locale);
        if (!render?.screenshot) continue;
        frames.push({
          locale,
          screenshot: path.join(args.outDir, render.screenshot),
          findings: args.findings.filter((f) => f.page === page && f.viewport === viewport.label && f.locale === locale),
        });
      }
      const file = gifFileName(page, viewport.label);
      try {
        const result = buildFlipbook(frames, viewport, args.sourceLocale, path.join(args.outDir, file), { width: args.width });
        if (!result) {
          args.log(`gif    ${viewport.label.padEnd(9)} ${page}  skipped: fewer than 2 screenshots`);
          continue;
        }
        records.push({ page, viewport: viewport.label, file, ...result });
        const kb = Math.round(result.bytes / 1024);
        args.log(`gif    ${viewport.label.padEnd(9)} ${page}  ${file} (${result.locales.length} frames, ${result.width}x${result.height}, ${kb} KB)`);
      } catch (e) {
        args.log(`gif    ${viewport.label.padEnd(9)} ${page}  failed: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`);
      }
    }
  }
  return records;
}
