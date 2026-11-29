// Text detection with Tesseract, running in the browser. The language data is
// downloaded once from a CDN; the image itself is never sent anywhere.

import { createWorker, type Worker as TesseractWorker } from 'tesseract.js';
import { Box, Raster, rasterToCanvas, resize } from './imageTools';

export interface TextLine {
  text: string;
  confidence: number;
  /** In the coordinates of the raster that was passed in. */
  box: Box;
}

let worker: Promise<TesseractWorker> | null = null;

function getWorker() {
  worker ??= createWorker(['spa', 'eng']);
  worker.catch(() => (worker = null));
  return worker;
}

interface RawLine {
  text: string;
  confidence: number;
  bbox: Box;
}

/** Tesseract 5 reports `lines` at the top level; later versions nest them in blocks. */
function linesOf(data: any): RawLine[] {
  if (Array.isArray(data?.lines) && data.lines.length) return data.lines;
  const out: RawLine[] = [];
  for (const block of data?.blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) out.push(...(paragraph.lines ?? []));
  }
  return out;
}

export async function detectText(raster: Raster): Promise<TextLine[]> {
  // Tesseract is tuned for text roughly 20-40px tall. Logos are often small, so
  // enlarge them first and map the boxes back afterwards.
  const longest = Math.max(raster.width, raster.height);
  const factor = longest < 1200 ? Math.min(4, 1200 / longest) : 1;
  const input =
    factor > 1
      ? resize(raster, Math.round(raster.width * factor), Math.round(raster.height * factor))
      : raster;

  // Flatten transparency onto white: Tesseract reads colour, not alpha, so dark
  // letters on a transparent background would otherwise vanish.
  const canvas = rasterToCanvas(input);
  const flat = document.createElement('canvas');
  flat.width = canvas.width;
  flat.height = canvas.height;
  const context = flat.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, flat.width, flat.height);
  context.drawImage(canvas, 0, 0);

  const tesseract = await getWorker();
  const { data } = await tesseract.recognize(flat);

  return linesOf(data)
    .map((line) => ({
      text: line.text.replace(/\s+/g, ' ').trim(),
      confidence: line.confidence,
      box: {
        x0: line.bbox.x0 / factor,
        y0: line.bbox.y0 / factor,
        x1: line.bbox.x1 / factor,
        y1: line.bbox.y1 / factor,
      },
    }))
    .filter((line) => line.confidence >= 40 && /[\p{L}\p{N}]{2,}/u.test(line.text));
}
