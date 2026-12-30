import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BOX_COLOR,
  blankImage,
  buildFlipbook,
  composeFrame,
  cropImage,
  downscale,
  drawLabel,
  drawRect,
  encodeGif,
  pickCropTop,
  selectFrames,
} from '../src/services/check/gif';
import { decodePng } from '../src/services/check/png';
import type { RgbaImage } from '../src/services/check/png';
import type { Finding } from '../src/services/check/analyze';
import { encodePng, readGif } from './helpers/images';

const px = (img: RgbaImage, x: number, y: number) => {
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
};
const RED = [...BOX_COLOR];
const WHITE = [255, 255, 255];

function gradient(width: number, height: number): RgbaImage {
  const img = blankImage(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      img.data[o] = (x * 7) & 0xff;
      img.data[o + 1] = (y * 13) & 0xff;
      img.data[o + 2] = (x * y) & 0xff;
      img.data[o + 3] = x % 3 === 0 ? 128 : 255;
    }
  }
  return img;
}

describe('decodePng', () => {
  it('round-trips RGBA and RGB through every filter type', () => {
    const img = gradient(23, 17);
    expect(Buffer.from(decodePng(encodePng(23, 17, img.data, 4)).data)).toEqual(Buffer.from(img.data));
    const rgb = decodePng(encodePng(23, 17, img.data, 3));
    expect(px(rgb, 5, 9)).toEqual(px(img, 5, 9));
    expect(rgb.data[(9 * 23 + 3) * 4 + 3]).toBe(255);
  });

  it('decodes only the band of rows asked for, clipped at the bottom', () => {
    const img = gradient(10, 30);
    const band = decodePng(encodePng(10, 30, img.data), 20, 50);
    expect(band).toMatchObject({ width: 10, height: 10 });
    expect(px(band, 4, 0)).toEqual(px(img, 4, 20));
  });

  // Tiny fixtures generated independently by ImageMagick Q16 from raw RGB(A) samples.
  // Each 16-bit sample has a low byte distinct from its expected high byte.
  const fixturePng = (name: string) => fs.readFileSync(path.join(__dirname, 'fixtures/png', name));
  const fixturePixels = (width: number, height: number, alpha: boolean) => {
    const pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      pixels.set([(x * 23 + y * 7) % 256, (x * 3 + y * 29) % 256,
        (x * 17 + y * 11) % 256, alpha ? (40 + x * 13 + y * 15) % 256 : 255], (y * width + x) * 4);
    }
    return pixels;
  };

  it('decodes 16-bit samples to RGBA using the high byte', () => {
    const decoded = decodePng(fixturePng('rgba16.png'));
    expect(decoded).toEqual({ width: 4, height: 6, data: fixturePixels(4, 6, true) });
  });

  it('de-interlaces a small Adam7 RGB image with empty passes', () => {
    const decoded = decodePng(fixturePng('rgb-adam7.png'));
    expect(decoded).toEqual({ width: 3, height: 2, data: fixturePixels(3, 2, false) });
  });

  it('combines 16-bit Adam7 decoding with cropped row bands', () => {
    const buf = fixturePng('rgba16-adam7.png');
    const expected = fixturePixels(9, 10, true);
    expect(decodePng(buf)).toEqual({ width: 9, height: 10, data: expected });
    expect(decodePng(buf, 3, 4)).toEqual({ width: 9, height: 4, data: expected.slice(3 * 9 * 4, 7 * 9 * 4) });
    expect(decodePng(buf, 8, 20)).toEqual({ width: 9, height: 2, data: expected.slice(8 * 9 * 4) });
    expect(decodePng(buf, 10)).toEqual({ width: 9, height: 0, data: new Uint8Array(0) });
  });

  it('rejects what is not a PNG', () => {
    expect(() => decodePng(Buffer.from('GIF89a not a png at all...'))).toThrow(/not a PNG/);
  });
});

describe('frame composition', () => {
  it('crops onto white and composites transparency over white', () => {
    const src = blankImage(4, 4, [0, 0, 0]);
    src.data[3] = 0; // pixel (0,0) fully transparent
    const out = cropImage(src, 0, 2, 4, 4);
    expect(out).toMatchObject({ width: 4, height: 4 });
    expect(px(out, 1, 0)).toEqual([0, 0, 0]);
    expect(px(out, 1, 3)).toEqual(WHITE); // below the source
    expect(px(cropImage(src, 0, 0, 2, 2), 0, 0)).toEqual(WHITE);
  });

  it('downscales by averaging the covered pixels', () => {
    const src = blankImage(4, 4);
    for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1], [2, 2], [3, 3]]) src.data.set([0, 0, 0, 255], (y * 4 + x) * 4);
    const out = downscale(src, 2, 2);
    expect(px(out, 0, 0)).toEqual([0, 0, 0]);
    expect(px(out, 1, 0)).toEqual(WHITE);
    expect(px(out, 1, 1)).toEqual([128, 128, 128]);
  });

  it('strokes a 3px red box outside the rect and leaves the inside alone', () => {
    const img = blankImage(40, 40);
    drawRect(img, { x: 10, y: 10, width: 10, height: 5 });
    expect(px(img, 7, 7)).toEqual(RED); // outer corner
    expect(px(img, 9, 12)).toEqual(RED);
    expect(px(img, 6, 12)).toEqual(WHITE); // 4px out
    expect(px(img, 10, 10)).toEqual(WHITE); // first inside pixel
    expect(px(img, 19, 14)).toEqual(WHITE); // last inside pixel
    expect(px(img, 22, 17)).toEqual(RED); // far corner
    expect(px(img, 23, 17)).toEqual(WHITE);
  });

  it('clips a box that sticks out of the frame', () => {
    const img = blankImage(20, 20);
    expect(() => drawRect(img, { x: 15, y: -5, width: 30, height: 10 })).not.toThrow();
    expect(px(img, 13, 0)).toEqual(RED);
    expect(px(img, 19, 7)).toEqual(RED);
  });

  it('scales finding rects with the frame', () => {
    const frame = composeFrame({ locale: 'de', image: blankImage(1000, 500), rects: [{ x: 100, y: 100, width: 200, height: 50 }] }, 500);
    expect(frame).toMatchObject({ width: 500, height: 250 });
    expect(px(frame, 48, 60)).toEqual(RED); // left edge at 50 - 3..49
    expect(px(frame, 46, 60)).toEqual(WHITE);
    expect(px(frame, 100, 60)).toEqual(WHITE); // inside the box
    expect(px(frame, 152, 60)).toEqual(RED); // right edge 150..152
  });

  it('draws the locale as a dark keycap in the bottom-left corner', () => {
    const img = blankImage(400, 200);
    const box = drawLabel(img, 'en-XA');
    expect(box.x).toBeLessThan(20);
    expect(box.y + box.height).toBeGreaterThan(180);
    expect(box.y + box.height).toBeLessThanOrEqual(200);
    const inside = px(img, box.x + 3, box.y + box.height - 4);
    expect(inside[0]).toBeLessThan(60);
    // some text pixels are white inside the box
    let white = 0;
    for (let y = box.y + 2; y < box.y + box.height - 2; y++) for (let x = box.x + 2; x < box.x + box.width - 2; x++) if (px(img, x, y)[0] === 255) white++;
    expect(white).toBeGreaterThan(20);
    expect(px(img, box.x + box.width + 2, box.y + 5)).toEqual(WHITE);
  });
});

describe('frame selection and window', () => {
  const items = ['en', 'de', 'fr', 'es', 'it', 'ja', 'ko', 'zh', 'ar', 'en-XA'].map((locale, i) => ({ locale, findings: i === 9 ? 10 : i }));

  it('caps at 8 frames: the source first, then the locales with the most findings, in order', () => {
    const { kept, omitted } = selectFrames(items, 'en', 8);
    expect(kept.map((k) => k.locale)).toEqual(['en', 'es', 'it', 'ja', 'ko', 'zh', 'ar', 'en-XA']);
    expect(omitted.map((k) => k.locale)).toEqual(['de', 'fr']);
  });

  it('keeps everything under the cap', () => {
    expect(selectFrames(items.slice(0, 3), 'en').kept).toHaveLength(3);
  });

  it('moves the window down only when that shows more boxes', () => {
    const r = (y: number) => ({ x: 0, y, width: 10, height: 10 });
    expect(pickCropTop([[r(100)], [r(2000)]], 800, 3000)).toBe(0);
    expect(pickCropTop([[r(2000), r(2100)], [r(100)]], 800, 3000)).toBe(1976);
    expect(pickCropTop([[r(2950)]], 800, 3000)).toBe(2200); // clamped to the page
    expect(pickCropTop([[]], 800, 3000)).toBe(0);
  });
});

describe('encodeGif and buildFlipbook', () => {
  it('writes a looping GIF with one frame per image, the delay, and exact red in every palette', () => {
    const frames = ['en', 'de', 'ar'].map((locale) => composeFrame({ locale, image: gradient(120, 80), rects: [{ x: 10, y: 10, width: 30, height: 10 }] }, 120));
    const info = readGif(Buffer.from(encodeGif(frames, 1200)));
    expect(info).toMatchObject({ width: 120, height: 80, loop: 0 });
    expect(info.frames).toHaveLength(3);
    for (const f of info.frames) {
      expect(f.delayMs).toBe(1200);
      expect(f.palette.some((c) => c[0] === RED[0] && c[1] === RED[1] && c[2] === RED[2])).toBe(true);
    }
  });

  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'locin-gif-'));
  const finding = (locale: string, y: number): Finding => ({
    id: 'F001', page: '/', locale, viewport: '200x100', url: '', check: 'text-clipped', severity: 'error', message: '', selector: '', text: '',
    rect: { x: 20, y, width: 60, height: 20 }, screenshot: null, highlight: null,
  });

  it('caps frames at 8, crops to the viewport, scales to the width, and counts boxes', () => {
    const dir = tmp();
    const locales = ['en', 'de', 'fr', 'es', 'it', 'ja', 'ko', 'zh', 'ar', 'he'];
    const frames = locales.map((locale) => {
      const file = path.join(dir, `${locale}.png`);
      fs.writeFileSync(file, encodePng(200, 300, blankImage(200, 300).data));
      return { locale, screenshot: file, findings: locale === 'en' ? [] : [finding(locale, 10), finding(locale, 250)] };
    });
    const out = path.join(dir, 'gifs/index.gif');
    const rec = buildFlipbook(frames, { width: 200, height: 100, label: '200x100' }, 'en', out, { width: 100 });
    expect(rec).toMatchObject({ width: 100, height: 50, cropTop: 0, omittedLocales: ['ar', 'he'], boxes: 7, boxesOutsideFrame: 7 });
    expect(rec!.locales).toEqual(['en', 'de', 'fr', 'es', 'it', 'ja', 'ko', 'zh']);
    const info = readGif(fs.readFileSync(out));
    expect(info).toMatchObject({ width: 100, height: 50, loop: 0 });
    expect(info.frames).toHaveLength(8);
    expect(rec!.bytes).toBe(fs.statSync(out).size);
  });

  it('re-encodes narrower when the GIF is over the byte budget', () => {
    const dir = tmp();
    const noise = (seed: number) => {
      const img = blankImage(800, 400);
      let s = seed;
      for (let i = 0; i < img.data.length; i += 4) {
        s = (s * 1103515245 + 12345) >>> 0;
        img.data[i] = s & 0xff;
        img.data[i + 1] = (s >> 8) & 0xff;
        img.data[i + 2] = (s >> 16) & 0xff;
      }
      return img;
    };
    const frames = ['en', 'de'].map((locale, i) => {
      const file = path.join(dir, `${locale}.png`);
      fs.writeFileSync(file, encodePng(800, 400, noise(i + 1).data));
      return { locale, screenshot: file, findings: [] };
    });
    const rec = buildFlipbook(frames, { width: 800, height: 400, label: '800x400' }, 'en', path.join(dir, 'x.gif'), { width: 800, maxBytes: 200_000 });
    expect(rec!.width).toBeLessThan(800);
    expect(rec!.width).toBeGreaterThanOrEqual(320);
  });

  it('skips a flipbook with fewer than two screenshots', () => {
    const dir = tmp();
    const file = path.join(dir, 'en.png');
    fs.writeFileSync(file, encodePng(10, 10, blankImage(10, 10).data));
    const frames = [{ locale: 'en', screenshot: file, findings: [] }, { locale: 'de', screenshot: path.join(dir, 'missing.png'), findings: [] }];
    expect(buildFlipbook(frames, { width: 10, height: 10, label: '10x10' }, 'en', path.join(dir, 'x.gif'), { width: 800 })).toBeNull();
  });
});
