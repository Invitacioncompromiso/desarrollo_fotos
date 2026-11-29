// Font matching without a model: render the recognised text in every candidate
// font, scale it into the same box as the letters in the image, and compare the
// two silhouettes pixel by pixel. The same font file is then used to emit the
// text as exact SVG outlines, so what you pick is what you get.

import * as opentype from 'opentype.js';
import { Box, Raster, borderColor, borderIsTransparent, clampBox } from './imageTools';

export type FontCategory = 'sans' | 'serif' | 'script' | 'display' | 'mono';

export interface FontEntry {
  /** Fontsource id, e.g. `open-sans`. */
  id: string;
  family: string;
  category: FontCategory;
  weights: number[];
}

export const categoryLabels: Record<FontCategory, string> = {
  sans: 'Sans serif',
  serif: 'Serif',
  script: 'Manuscrita',
  display: 'Decorativa',
  mono: 'Monoespaciada',
};

const f = (family: string, category: FontCategory, weights: number[] = [400, 700]): FontEntry => ({
  id: family.toLowerCase().replace(/\s+/g, '-'),
  family,
  category,
  weights,
});

/** A curated slice of Google Fonts covering the styles logos tend to use. */
export const catalog: FontEntry[] = [
  f('Roboto', 'sans'),
  f('Open Sans', 'sans'),
  f('Montserrat', 'sans', [400, 700, 900]),
  f('Lato', 'sans', [400, 700, 900]),
  f('Poppins', 'sans', [400, 700, 900]),
  f('Raleway', 'sans'),
  f('Oswald', 'sans'),
  f('Inter', 'sans'),
  f('Nunito', 'sans'),
  f('Ubuntu', 'sans'),
  f('Work Sans', 'sans'),
  f('Rubik', 'sans'),
  f('Barlow', 'sans'),
  f('Josefin Sans', 'sans'),
  f('Quicksand', 'sans'),
  f('Titillium Web', 'sans'),
  f('Exo 2', 'sans'),
  f('Teko', 'sans'),
  f('Bebas Neue', 'sans', [400]),
  f('Anton', 'sans', [400]),
  f('Archivo Black', 'sans', [400]),
  f('Fjalla One', 'sans', [400]),
  f('Russo One', 'sans', [400]),
  f('Righteous', 'sans', [400]),
  f('Orbitron', 'sans'),
  f('Playfair Display', 'serif'),
  f('Merriweather', 'serif'),
  f('Lora', 'serif'),
  f('Roboto Slab', 'serif'),
  f('Bitter', 'serif'),
  f('Libre Baskerville', 'serif'),
  f('EB Garamond', 'serif'),
  f('Cinzel', 'serif'),
  f('DM Serif Display', 'serif', [400]),
  f('Abril Fatface', 'serif', [400]),
  f('Alfa Slab One', 'serif', [400]),
  f('Ultra', 'serif', [400]),
  f('Pacifico', 'script', [400]),
  f('Lobster', 'script', [400]),
  f('Dancing Script', 'script'),
  f('Great Vibes', 'script', [400]),
  f('Satisfy', 'script', [400]),
  f('Kaushan Script', 'script', [400]),
  f('Caveat', 'script'),
  f('Permanent Marker', 'script', [400]),
  f('Sacramento', 'script', [400]),
  f('Yellowtail', 'script', [400]),
  f('Courgette', 'script', [400]),
  f('Allura', 'script', [400]),
  f('Bungee', 'display', [400]),
  f('Black Ops One', 'display', [400]),
  f('Press Start 2P', 'display', [400]),
  f('Monoton', 'display', [400]),
  f('Fredoka', 'display'),
  f('Luckiest Guy', 'display', [400]),
  f('Bangers', 'display', [400]),
  f('Staatliches', 'display', [400]),
  f('Audiowide', 'display', [400]),
  f('Roboto Mono', 'mono'),
  f('Source Code Pro', 'mono'),
];

export interface FontVariant {
  entry: FontEntry;
  weight: number;
}

export const variantKey = (v: FontVariant) => `${v.entry.id}@${v.weight}`;
export const variantLabel = (v: FontVariant) =>
  `${v.entry.family} ${v.weight === 400 ? 'Regular' : v.weight === 700 ? 'Bold' : v.weight === 900 ? 'Black' : v.weight}`;

export function allVariants(categories?: FontCategory[]): FontVariant[] {
  return catalog
    .filter((entry) => !categories || categories.includes(entry.category))
    .flatMap((entry) => entry.weights.map((weight) => ({ entry, weight })));
}

export function findVariant(key: string): FontVariant | null {
  const [id, weight] = key.split('@');
  const entry = catalog.find((item) => item.id === id);
  return entry ? { entry, weight: Number(weight) } : null;
}

// WOFF rather than WOFF2: opentype.js parses WOFF directly, and only the font
// file is downloaded - the image itself never leaves the browser.
const fontUrl = (v: FontVariant) =>
  `https://cdn.jsdelivr.net/fontsource/fonts/${v.entry.id}@latest/latin-${v.weight}-normal.woff`;

const cache = new Map<string, Promise<opentype.Font>>();

export function loadFont(v: FontVariant): Promise<opentype.Font> {
  const key = variantKey(v);
  let pending = cache.get(key);
  if (!pending) {
    pending = fetch(fontUrl(v))
      .then((response) => {
        if (!response.ok) throw new Error(`${response.status} al descargar ${variantLabel(v)}`);
        return response.arrayBuffer();
      })
      .then((buffer) => opentype.parse(buffer));
    pending.catch(() => cache.delete(key));
    cache.set(key, pending);
  }
  return pending;
}

/** The letters of one text line, separated from whatever is behind them. */
export interface Ink {
  /** Tight box around the ink, in image pixels. */
  box: Box;
  /** 1 where a pixel is ink, over `box`. */
  mask: Uint8Array;
  color: [number, number, number];
  /** What to paint over the letters when they are replaced; null = transparent. */
  background: [number, number, number] | null;
}

/**
 * Separate ink from background inside an OCR box. The background is whatever
 * dominates the box's border; ink is anything clearly different from it, with
 * the split chosen by Otsu's method on colour distance rather than a guess.
 */
export function extractInk(raster: Raster, ocrBox: Box): Ink | null {
  const box = clampBox(ocrBox, raster, 3);
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  if (w < 3 || h < 3) return null;

  const { width, data } = raster;
  const transparent = borderIsTransparent(raster, box);
  const bg = borderColor(raster, box);
  const score = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((box.y0 + y) * width + box.x0 + x) * 4;
      const alpha = data[i + 3];
      if (transparent) {
        score[y * w + x] = alpha;
      } else {
        const dr = data[i] - bg[0];
        const dg = data[i + 1] - bg[1];
        const db = data[i + 2] - bg[2];
        score[y * w + x] = (Math.sqrt(dr * dr + dg * dg + db * db) * alpha) / 255;
      }
    }
  }

  const threshold = otsu(score);
  const mask = new Uint8Array(w * h);
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (score[y * w + x] <= threshold) continue;
      mask[y * w + x] = 1;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
      const i = ((box.y0 + y) * width + box.x0 + x) * 4;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
  }
  if (n < 4) return null;

  const tw = x1 - x0 + 1;
  const th = y1 - y0 + 1;
  const tight = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    for (let x = 0; x < tw; x++) tight[y * tw + x] = mask[(y0 + y) * w + x0 + x];
  }

  return {
    box: { x0: box.x0 + x0, y0: box.y0 + y0, x1: box.x0 + x1 + 1, y1: box.y0 + y1 + 1 },
    mask: tight,
    color: [Math.round(r / n), Math.round(g / n), Math.round(b / n)],
    background: transparent ? null : bg,
  };
}

function otsu(values: Float32Array): number {
  let max = 0;
  for (const v of values) max = Math.max(max, v);
  if (max <= 0) return 0;
  const bins = 64;
  const hist = new Float64Array(bins);
  for (const v of values) hist[Math.min(bins - 1, Math.floor((v / max) * bins))]++;
  const total = values.length;
  let sumAll = 0;
  for (let i = 0; i < bins; i++) sumAll += i * hist[i];
  let sumB = 0, weightB = 0, best = 0, split = 0;
  for (let i = 0; i < bins; i++) {
    weightB += hist[i];
    if (!weightB) continue;
    const weightF = total - weightB;
    if (!weightF) break;
    sumB += i * hist[i];
    const between = weightB * weightF * (sumB / weightB - (sumAll - sumB) / weightF) ** 2;
    if (between > best) {
      best = between;
      split = i;
    }
  }
  return ((split + 1) / bins) * max;
}

const NORMAL_HEIGHT = 48;

function normalSize(ink: Ink) {
  const aspect = (ink.box.x1 - ink.box.x0) / (ink.box.y1 - ink.box.y0);
  return { w: Math.max(8, Math.min(640, Math.round(NORMAL_HEIGHT * aspect))), h: NORMAL_HEIGHT, aspect };
}

function canvas2d(w: number, h: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

function binarize(context: CanvasRenderingContext2D, w: number, h: number) {
  const { data } = context.getImageData(0, 0, w, h);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3] > 127 ? 1 : 0;
  return out;
}

/** The image's letters, resampled to the comparison grid. */
export function normaliseInk(ink: Ink) {
  const { w, h } = normalSize(ink);
  const tw = ink.box.x1 - ink.box.x0;
  const th = ink.box.y1 - ink.box.y0;
  const source = canvas2d(tw, th);
  const image = source.createImageData(tw, th);
  for (let i = 0; i < ink.mask.length; i++) image.data[i * 4 + 3] = ink.mask[i] ? 255 : 0;
  source.putImageData(image, 0, 0);
  const target = canvas2d(w, h);
  target.imageSmoothingEnabled = true;
  target.drawImage(source.canvas, 0, 0, w, h);
  return binarize(target, w, h);
}

function glyphBox(font: opentype.Font, text: string) {
  const path = font.getPath(text, 0, 0, 100);
  const bb = path.getBoundingBox();
  return { path, bb, w: bb.x2 - bb.x1, h: bb.y2 - bb.y1 };
}

/** Similarity between 0 and 1: silhouette overlap, penalised for wrong proportions. */
export function scoreFont(font: opentype.Font, text: string, ink: Ink, target: Uint8Array): number {
  const { w, h, aspect } = normalSize(ink);
  const glyphs = glyphBox(font, text);
  if (glyphs.w <= 0 || glyphs.h <= 0) return 0;
  const context = canvas2d(w, h);
  context.setTransform(w / glyphs.w, 0, 0, h / glyphs.h, (-glyphs.bb.x1 * w) / glyphs.w, (-glyphs.bb.y1 * h) / glyphs.h);
  context.fill(new Path2D(glyphs.path.toPathData(2)));
  const rendered = binarize(context, w, h);

  let both = 0, either = 0;
  for (let i = 0; i < rendered.length; i++) {
    if (rendered[i] && target[i]) both++;
    if (rendered[i] || target[i]) either++;
  }
  const overlap = either ? both / either : 0;
  const proportion = Math.exp(-Math.abs(Math.log(glyphs.w / glyphs.h / aspect)) * 2);
  return overlap * proportion;
}

export interface FontMatch {
  key: string;
  label: string;
  score: number;
}

/** Score every variant, a few downloads at a time, best first. */
export async function matchFonts(
  text: string,
  ink: Ink,
  variants: FontVariant[],
  onProgress?: (done: number, total: number) => void,
): Promise<FontMatch[]> {
  const target = normaliseInk(ink);
  const results: FontMatch[] = [];
  let next = 0;
  let done = 0;
  const work = async () => {
    while (next < variants.length) {
      const variant = variants[next++];
      try {
        const font = await loadFont(variant);
        results.push({ key: variantKey(variant), label: variantLabel(variant), score: scoreFont(font, text, ink, target) });
      } catch {
        // One missing font must not sink the whole search.
      }
      onProgress?.(++done, variants.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  return results.sort((a, b) => b.score - a.score);
}

/**
 * The text as an SVG path, scaled into the box the original letters occupied.
 * Stretching both axes to the box keeps position and size exactly; for a good
 * match the stretch is close to 1 anyway.
 */
export function textToSvg(font: opentype.Font, text: string, box: Box, color: [number, number, number]): string {
  const glyphs = glyphBox(font, text);
  if (glyphs.w <= 0 || glyphs.h <= 0) return '';
  const sx = (box.x1 - box.x0) / glyphs.w;
  const sy = (box.y1 - box.y0) / glyphs.h;
  const fill = `#${color.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  const r = (v: number) => Number(v.toFixed(4));
  return `<path fill="${fill}" transform="translate(${r(box.x0)} ${r(box.y0)}) scale(${r(sx)} ${r(sy)}) translate(${r(-glyphs.bb.x1)} ${r(-glyphs.bb.y1)})" d="${glyphs.path.toPathData(2)}"/>`;
}
