// Pre-processing applied before the engine sees the pixels, so a blurry, noisy or
// tiny source can be cleaned up first. Everything here works on straight
// (non-premultiplied) RGBA, which is what canvas `getImageData` returns and what
// the engine expects.

export interface Raster {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface Enhance {
  /** Integer upscale factor, 1 = off. Capped so the long edge stays in budget. */
  scale: number;
  /** Median-filter passes, 0 = off. Removes JPEG noise and specks. */
  denoise: number;
  /** Contrast multiplier around mid-grey, 1 = off. */
  contrast: number;
  /** Unsharp amount, 0 = off. */
  sharpen: number;
  /** Make the border-connected background transparent. */
  removeBackground: boolean;
  /** Colour distance (0-255) used by background removal. */
  backgroundTolerance: number;
}

export const noEnhance: Enhance = {
  scale: 1,
  denoise: 0,
  contrast: 1,
  sharpen: 0,
  removeBackground: false,
  backgroundTolerance: 40,
};

export function rasterFromCanvas(canvas: HTMLCanvasElement): Raster {
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { width: canvas.width, height: canvas.height, data };
}

export function rasterToCanvas(raster: Raster): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = raster.width;
  canvas.height = raster.height;
  const context = canvas.getContext('2d')!;
  context.putImageData(
    new ImageData(new Uint8ClampedArray(raster.data), raster.width, raster.height),
    0,
    0,
  );
  return canvas;
}

export function cloneRaster(raster: Raster): Raster {
  return { ...raster, data: new Uint8ClampedArray(raster.data) };
}

/** Resize with the browser's high-quality smoothing. */
export function resize(raster: Raster, width: number, height: number): Raster {
  const source = rasterToCanvas(raster);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  return rasterFromCanvas(canvas);
}

/** 3×3 median per channel. Removes isolated specks and compression noise. */
function median(raster: Raster): Raster {
  const { width, height, data } = raster;
  const out = new Uint8ClampedArray(data.length);
  const window = new Uint8Array(9);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(height - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(width - 1, Math.max(0, x + dx));
            window[n++] = data[(yy * width + xx) * 4 + c];
          }
        }
        window.sort();
        out[base + c] = window[4];
      }
    }
  }
  return { width, height, data: out };
}

function contrast(raster: Raster, amount: number): Raster {
  const data = new Uint8ClampedArray(raster.data);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = (data[i] - 128) * amount + 128;
    data[i + 1] = (data[i + 1] - 128) * amount + 128;
    data[i + 2] = (data[i + 2] - 128) * amount + 128;
  }
  return { ...raster, data };
}

/** Unsharp mask against a 3×3 box blur, colour channels only. */
function sharpen(raster: Raster, amount: number): Raster {
  const { width, height, data } = raster;
  const out = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.min(height - 1, Math.max(0, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.min(width - 1, Math.max(0, x + dx));
            sum += data[(yy * width + xx) * 4 + c];
          }
        }
        const value = data[base + c];
        out[base + c] = value + (value - sum / 9) * amount;
      }
    }
  }
  return { width, height, data: out };
}

function distance(data: Uint8ClampedArray, i: number, rgb: [number, number, number]) {
  const dr = data[i] - rgb[0];
  const dg = data[i + 1] - rgb[1];
  const db = data[i + 2] - rgb[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Flood-fill from every border pixel close to the dominant border colour, and
 * make what it reaches transparent. Only border-connected background goes, so
 * the inside of an "O" of the same colour survives unless it touches the edge.
 */
function removeBackground(raster: Raster, tolerance: number): Raster {
  const { width, height } = raster;
  const data = new Uint8ClampedArray(raster.data);
  const background = borderColor(raster, { x0: 0, y0: 0, x1: width, y1: height });
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const push = (x: number, y: number) => {
    const p = y * width + x;
    if (seen[p]) return;
    seen[p] = 1;
    if (data[p * 4 + 3] < 8 || distance(data, p * 4, background) <= tolerance) {
      stack.push(p);
    }
  };
  for (let x = 0; x < width; x++) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    push(0, y);
    push(width - 1, y);
  }
  while (stack.length) {
    const p = stack.pop()!;
    data[p * 4 + 3] = 0;
    const x = p % width;
    const y = (p - x) / width;
    if (x > 0) push(x - 1, y);
    if (x < width - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < height - 1) push(x, y + 1);
  }
  return { width, height, data };
}

export function enhance(raster: Raster, options: Enhance, maxDimension: number): Raster {
  let out = raster;
  const longest = Math.max(raster.width, raster.height);
  const scale = Math.max(1, Math.min(options.scale, Math.floor(maxDimension / longest) || 1));
  if (scale > 1) out = resize(out, raster.width * scale, raster.height * scale);
  for (let pass = 0; pass < options.denoise; pass++) out = median(out);
  if (options.contrast !== 1) out = contrast(out, options.contrast);
  if (options.sharpen > 0) out = sharpen(out, options.sharpen);
  if (options.removeBackground) out = removeBackground(out, options.backgroundTolerance);
  return out === raster ? cloneRaster(raster) : out;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Median colour of the pixels just inside a box's edge. */
export function borderColor(raster: Raster, box: Box): [number, number, number] {
  const { width, data } = raster;
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  const sample = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 128) return;
    r.push(data[i]);
    g.push(data[i + 1]);
    b.push(data[i + 2]);
  };
  for (let x = box.x0; x < box.x1; x++) {
    sample(x, box.y0);
    sample(x, box.y1 - 1);
  }
  for (let y = box.y0; y < box.y1; y++) {
    sample(box.x0, y);
    sample(box.x1 - 1, y);
  }
  if (!r.length) return [255, 255, 255];
  const mid = (values: number[]) => values.sort((p, q) => p - q)[values.length >> 1];
  return [mid(r), mid(g), mid(b)];
}

/** Is the border of this box mostly transparent? */
export function borderIsTransparent(raster: Raster, box: Box): boolean {
  const { width, data } = raster;
  let clear = 0;
  let total = 0;
  for (let x = box.x0; x < box.x1; x++) {
    for (const y of [box.y0, box.y1 - 1]) {
      total++;
      if (data[(y * width + x) * 4 + 3] < 128) clear++;
    }
  }
  return total > 0 && clear / total > 0.5;
}

export function clampBox(box: Box, raster: { width: number; height: number }, pad = 0): Box {
  return {
    x0: Math.max(0, Math.floor(box.x0 - pad)),
    y0: Math.max(0, Math.floor(box.y0 - pad)),
    x1: Math.min(raster.width, Math.ceil(box.x1 + pad)),
    y1: Math.min(raster.height, Math.ceil(box.y1 + pad)),
  };
}

/** Paint a box with a flat colour, or clear it, to erase text before tracing. */
export function eraseBox(raster: Raster, box: Box, fill: [number, number, number] | null) {
  const { width, data } = raster;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const i = (y * width + x) * 4;
      if (fill) {
        data[i] = fill[0];
        data[i + 1] = fill[1];
        data[i + 2] = fill[2];
        data[i + 3] = 255;
      } else {
        data[i + 3] = 0;
      }
    }
  }
}
