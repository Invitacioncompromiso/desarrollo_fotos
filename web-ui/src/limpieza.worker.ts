/// <reference lib="webworker" />

// Clean-up pipeline for the Studio, off the main thread (a 2K image is ~4M px).
//
//   original ─► grain removal (median) ─► snap to the fixed palette (Lab)
//            ─► background = border-connected background colour
//            ─► small islands merged into their surroundings      (stage A, cached)
//            ─► manual edits applied ─► render with edge blending  (stage B, per edit)
//
// Edge blending is what keeps the vectorizer's sub-pixel precision: interior
// pixels become the exact palette colour, but a pixel on the boundary between
// palette colours A and B keeps its measured mix t·A + (1−t)·B. Snapping
// everything would leave staircase edges.

export interface ColorPaleta {
  /** Stable id (1-250) so manual edits survive palette reordering/removal. */
  id: number;
  r: number;
  g: number;
  b: number;
  bloqueado: boolean;
}

export interface Ajustes {
  /** Median-filter passes, 0-3. */
  grano: number;
  /** Regions smaller than this many pixels are merged away. */
  detalleMin: number;
  fondo: 'blanco' | 'transparente';
  /**
   * ΔE from the background colour within which a pixel still counts as
   * background when it is reachable from the image border. Absorbs the
   * near-white anti-aliased fringe; enclosed white (inside the logo) is
   * unreachable, so it is untouched.
   */
  toleranciaFondo: number;
  /** Defringe width in px (0-3): background-coloured strips this thin, touching the outside, become background. */
  halo: number;
}

/** Value stored in the manual-edit layer for "paint background". */
export const OVERRIDE_FONDO = 255;

export type MensajeLimpieza =
  | { tipo: 'cargar'; width: number; height: number; rgba: ArrayBuffer }
  | { tipo: 'procesar'; id: number; paleta: ColorPaleta[]; ajustes: Ajustes; overrides: ArrayBuffer }
  | { tipo: 'sugerirPaleta'; id: number; semillas: [number, number, number][]; distanciaMin: number };

/** Colours actually present in the image, seeded by the analysis. */
export interface PaletaSugerida {
  tipo: 'paleta';
  id: number;
  colores: { r: number; g: number; b: number; peso: number; semilla: number }[];
}

export interface ResultadoLimpieza {
  id: number;
  width: number;
  height: number;
  rgba: ArrayBuffer;
  /** Per pixel: index into the palette, or palette.length for background. */
  labels: ArrayBuffer;
  /** Denoised source, for the eyedropper. Only sent when it changes. */
  base?: ArrayBuffer;
  conteos: number[];
  zonas: number;
  zonasPequenas: number;
  ms: number;
}

export type RespuestaLimpieza = ({ ok: true } & ResultadoLimpieza) | { ok: false; id: number; error: string };

let W = 0;
let H = 0;
let original: Uint8ClampedArray | null = null;

// Stage-A cache.
let claveA = '';
let base: Uint8ClampedArray | null = null; // denoised
let claveBase = -1;
let labelsAuto: Uint8Array | null = null;
let zonasA = 0;
let pequenasA = 0;
let fondoRGB: [number, number, number] = [255, 255, 255];

// ---------------------------------------------------------------- colour maths

function lab(r: number, g: number, b: number): [number, number, number] {
  const lin = (c: number) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const R = lin(r), G = lin(g), B = lin(b);
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const x = f((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047);
  const y = f(0.2126 * R + 0.7152 * G + 0.0722 * B);
  const z = f((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

const dist2 = (a: [number, number, number], b: [number, number, number]) =>
  (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// ---------------------------------------------------------------- filters

/** Median of 9 by a fixed exchange network (much faster than sorting). */
function median9(v: Int32Array): number {
  const s = (i: number, j: number) => {
    if (v[i] > v[j]) {
      const t = v[i];
      v[i] = v[j];
      v[j] = t;
    }
  };
  s(1, 2); s(4, 5); s(7, 8); s(0, 1); s(3, 4); s(6, 7); s(1, 2); s(4, 5); s(7, 8);
  s(0, 3); s(5, 8); s(4, 7); s(3, 6); s(1, 4); s(2, 5); s(4, 7); s(4, 2); s(6, 4); s(4, 2);
  return v[4];
}

function mediana(src: Uint8ClampedArray): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src);
  const v = new Int32Array(9);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let dy = -W * 4; dy <= W * 4; dy += W * 4) {
          for (let dx = -4; dx <= 4; dx += 4) v[n++] = src[p + dy + dx + c];
        }
        out[p + c] = median9(v);
      }
    }
  }
  return out;
}

/**
 * 3×3 majority vote on labels: a pixel takes the label most of its
 * neighbourhood has, when at least 5 of the 9 agree. Removes salt-and-pepper
 * flicker between close colours and straightens ragged boundaries.
 */
function mayoria(labels: Uint8Array): Uint8Array {
  const out = new Uint8Array(labels);
  const cuenta = new Uint16Array(256);
  const vistos: number[] = [];
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      vistos.length = 0;
      for (let dy = -W; dy <= W; dy += W) {
        for (let dx = -1; dx <= 1; dx++) {
          const l = labels[p + dy + dx];
          if (!cuenta[l]) vistos.push(l);
          cuenta[l]++;
        }
      }
      let mejor = labels[p], max = 0;
      for (const l of vistos) {
        if (cuenta[l] > max) { max = cuenta[l]; mejor = l; }
        cuenta[l] = 0;
      }
      if (max >= 5) out[p] = mejor;
    }
  }
  return out;
}

/**
 * The analysis colours describe the blurry original, not the redraw, and often
 * include near-duplicates. Fit them to the redraw: k-means in Lab over flat
 * (interior) pixels, seeded with the analysis colours and the background, then
 * merge clusters closer than `distanciaMin` ΔE and drop the negligible ones.
 */
function sugerirPaleta(semillas: [number, number, number][], distanciaMin: number) {
  const src = original!;
  const total = W * H;
  const muestras: number[] = [];
  const paso = Math.max(1, Math.floor(total / 200_000));
  for (let p = W + 1; p < total - W - 1; p += paso) {
    const i = p * 4;
    if (src[i + 3] < 250) continue;
    let plano = true;
    for (const q of [i - 4, i + 4, i - W * 4, i + W * 4]) {
      if (Math.abs(src[q] - src[i]) + Math.abs(src[q + 1] - src[i + 1]) + Math.abs(src[q + 2] - src[i + 2]) > 24) {
        plano = false;
        break;
      }
    }
    if (plano) muestras.push(p);
  }
  const n = muestras.length;
  if (!n) return [];
  const L = new Float64Array(n), A = new Float64Array(n), B = new Float64Array(n);
  muestras.forEach((p, k) => {
    const [l, a, b] = lab(src[p * 4], src[p * 4 + 1], src[p * 4 + 2]);
    L[k] = l; A[k] = a; B[k] = b;
  });

  type Grupo = { l: number; a: number; b: number; r: number; g: number; bl: number; peso: number; semilla: number };
  let grupos: Grupo[] = semillas.map(([r, g, b], i) => {
    const [l, a, bb] = lab(r, g, b);
    return { l, a, b: bb, r, g, bl: b, peso: 0, semilla: i };
  });

  const asignar = new Int32Array(n);
  for (let iter = 0; iter < 10; iter++) {
    for (let k = 0; k < n; k++) {
      let mejor = 0, d = Infinity;
      for (let j = 0; j < grupos.length; j++) {
        const dd = (L[k] - grupos[j].l) ** 2 + (A[k] - grupos[j].a) ** 2 + (B[k] - grupos[j].b) ** 2;
        if (dd < d) { d = dd; mejor = j; }
      }
      asignar[k] = mejor;
    }
    const s = grupos.map(() => ({ l: 0, a: 0, b: 0, r: 0, g: 0, bl: 0, n: 0 }));
    for (let k = 0; k < n; k++) {
      const t = s[asignar[k]];
      const i = muestras[k] * 4;
      t.l += L[k]; t.a += A[k]; t.b += B[k]; t.r += src[i]; t.g += src[i + 1]; t.bl += src[i + 2]; t.n++;
    }
    grupos = grupos.map((gr, j) => {
      const t = s[j];
      return t.n ? { ...gr, l: t.l / t.n, a: t.a / t.n, b: t.b / t.n, r: t.r / t.n, g: t.g / t.n, bl: t.bl / t.n, peso: t.n } : { ...gr, peso: 0 };
    });
  }

  // Merge near-duplicates (weighted), closest pair first.
  grupos = grupos.filter((gr) => gr.peso > 0);
  for (;;) {
    let par: [number, number] | null = null, d = distanciaMin * distanciaMin;
    for (let i = 0; i < grupos.length; i++) {
      for (let j = i + 1; j < grupos.length; j++) {
        const dd = (grupos[i].l - grupos[j].l) ** 2 + (grupos[i].a - grupos[j].a) ** 2 + (grupos[i].b - grupos[j].b) ** 2;
        if (dd < d) { d = dd; par = [i, j]; }
      }
    }
    if (!par) break;
    const [x, y] = par;
    const gx = grupos[x], gy = grupos[y];
    const w = gx.peso + gy.peso;
    const mezcla = (u: number, v: number) => (u * gx.peso + v * gy.peso) / w;
    grupos[x] = {
      l: mezcla(gx.l, gy.l), a: mezcla(gx.a, gy.a), b: mezcla(gx.b, gy.b),
      r: mezcla(gx.r, gy.r), g: mezcla(gx.g, gy.g), bl: mezcla(gx.bl, gy.bl),
      peso: w, semilla: gx.peso >= gy.peso ? gx.semilla : gy.semilla,
    };
    grupos.splice(y, 1);
  }

  return grupos
    .filter((gr) => gr.peso / n >= 0.0005)
    .sort((a, b) => b.peso - a.peso)
    .map((gr) => ({ r: Math.round(gr.r), g: Math.round(gr.g), b: Math.round(gr.bl), peso: gr.peso / n, semilla: gr.semilla }));
}

// ---------------------------------------------------------------- stage A

function etapaA(paleta: ColorPaleta[], ajustes: Ajustes) {
  const n = paleta.length;
  const BG = n;
  const total = W * H;

  // 1. Grain removal (cached separately: palette edits do not redo it).
  if (claveBase !== ajustes.grano || !base) {
    let img = original!;
    for (let i = 0; i < ajustes.grano; i++) img = mediana(img);
    base = img === original ? new Uint8ClampedArray(original!) : img;
    claveBase = ajustes.grano;
  }
  const src = base;

  // 2. Background reference: median colour of the image border.
  const rs: number[] = [], gs: number[] = [], bs: number[] = [];
  const muestra = (x: number, y: number) => {
    const i = (y * W + x) * 4;
    if (src[i + 3] < 128) return;
    rs.push(src[i]); gs.push(src[i + 1]); bs.push(src[i + 2]);
  };
  for (let x = 0; x < W; x += 2) { muestra(x, 0); muestra(x, H - 1); }
  for (let y = 0; y < H; y += 2) { muestra(0, y); muestra(W - 1, y); }
  const med = (a: number[]) => (a.length ? a.sort((p, q) => p - q)[a.length >> 1] : 255);
  fondoRGB = [med(rs), med(gs), med(bs)];

  // 3. Snap every pixel to the nearest of palette + background, in Lab.
  //    Cached by 6-bit-per-channel colour: 262k entries instead of 4M lookups.
  const labs = paleta.map((p) => lab(p.r, p.g, p.b));
  const labFondo = lab(...fondoRGB);
  const cache = new Int16Array(1 << 18).fill(-1);
  let labels: Uint8Array = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    const i = p * 4;
    if (src[i + 3] < 128) {
      labels[p] = BG;
      continue;
    }
    const key = ((src[i] >> 2) << 12) | ((src[i + 1] >> 2) << 6) | (src[i + 2] >> 2);
    let k = cache[key];
    if (k < 0) {
      const c = lab(src[i], src[i + 1], src[i + 2]);
      let mejor = dist2(c, labFondo);
      k = BG;
      for (let j = 0; j < n; j++) {
        const d = dist2(c, labs[j]);
        if (d < mejor) { mejor = d; k = j; }
      }
      cache[key] = k;
    }
    labels[p] = k;
  }

  // 3b. Majority vote, once per grain pass, so flicker between neighbouring
  //     palette colours does not survive as speckle.
  for (let i = 0; i < Math.max(1, ajustes.grano); i++) labels = mayoria(labels);

  // 4. Exterior background: flood from the image border through every pixel
  //    that is BG-labelled or whose colour is within `toleranciaFondo` ΔE of
  //    the background. Near-white anti-aliasing at the logo's outer edge is
  //    absorbed; white enclosed by the artwork is never reached.
  //    Background-coloured pixels that are enclosed become the nearest palette
  //    colour instead (e.g. the white inside letters).
  const tol2 = ajustes.toleranciaFondo * ajustes.toleranciaFondo;
  const cercaFondo = new Int8Array(1 << 18).fill(-1);
  const pareceFondo = (p: number) => {
    const i = p * 4;
    if (src[i + 3] < 128) return true;
    const key = ((src[i] >> 2) << 12) | ((src[i + 1] >> 2) << 6) | (src[i + 2] >> 2);
    let v = cercaFondo[key];
    if (v < 0) {
      v = dist2(lab(src[i], src[i + 1], src[i + 2]), labFondo) <= tol2 ? 1 : 0;
      cercaFondo[key] = v;
    }
    return v === 1;
  };
  const conBorde = new Uint8Array(total);
  const pila = new Int32Array(total);
  let tope = 0;
  const sembrar = (p: number) => {
    if (!conBorde[p] && (labels[p] === BG || pareceFondo(p))) { conBorde[p] = 1; pila[tope++] = p; }
  };
  for (let x = 0; x < W; x++) { sembrar(x); sembrar((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { sembrar(y * W); sembrar(y * W + W - 1); }
  while (tope) {
    const p = pila[--tope];
    const x = p % W;
    if (x > 0) sembrar(p - 1);
    if (x < W - 1) sembrar(p + 1);
    if (p >= W) sembrar(p - W);
    if (p < total - W) sembrar(p + W);
  }
  let cercanoFondo = -1;
  let mejorFondo = 15 * 15; // ΔE < 15
  for (let j = 0; j < n; j++) {
    const d = dist2(labFondo, labs[j]);
    if (d < mejorFondo) { mejorFondo = d; cercanoFondo = j; }
  }
  for (let p = 0; p < total; p++) {
    if (conBorde[p]) labels[p] = BG;
    else if (labels[p] === BG && cercanoFondo >= 0) labels[p] = cercanoFondo;
  }

  // 4b. Defringe: background-coloured strips thinner than 2·halo+1 px that
  //     touch the exterior background become background. Morphological
  //     opening of the near-background mask: whatever does not survive
  //     erode×r then dilate×r is too thin to be real artwork.
  if (ajustes.halo > 0 && cercanoFondo >= 0) {
    const r = ajustes.halo;
    let mascara = new Uint8Array(total);
    for (let p = 0; p < total; p++) mascara[p] = labels[p] === cercanoFondo ? 1 : 0;
    const mascaraInicial = mascara;
    const paso = (m: Uint8Array, erosion: boolean) => {
      const out = new Uint8Array(total);
      for (let p = 0; p < total; p++) {
        const x = p % W;
        const a = m[p], l = x > 0 ? m[p - 1] : 0, d = x < W - 1 ? m[p + 1] : 0;
        const u = p >= W ? m[p - W] : 0, b = p < total - W ? m[p + W] : 0;
        out[p] = erosion ? (a & l & d & u & b) : (a | l | d | u | b);
      }
      return out;
    };
    for (let i = 0; i < r; i++) mascara = paso(mascara, true);
    for (let i = 0; i < r; i++) mascara = paso(mascara, false);
    // Thin parts = in the mask but removed by the opening. Only those within
    // reach of the exterior background are fringe; flood from the background.
    const fino = new Uint8Array(total);
    for (let p = 0; p < total; p++) fino[p] = mascaraInicial[p] && !mascara[p] ? 1 : 0;
    tope = 0;
    const tomar = (q: number) => {
      if (fino[q]) { fino[q] = 0; labels[q] = BG; pila[tope++] = q; }
    };
    for (let p = 0; p < total; p++) {
      if (labels[p] !== BG || !conBorde[p]) continue;
      const x = p % W;
      if (x > 0) tomar(p - 1);
      if (x < W - 1) tomar(p + 1);
      if (p >= W) tomar(p - W);
      if (p < total - W) tomar(p + W);
    }
    while (tope) {
      const p = pila[--tope];
      const x = p % W;
      if (x > 0) tomar(p - 1);
      if (x < W - 1) tomar(p + 1);
      if (p >= W) tomar(p - W);
      if (p < total - W) tomar(p + W);
    }
  }

  // 5. Connected regions (4-neighbour), then merge the small ones.
  const comp = new Int32Array(total).fill(-1);
  const orden = new Int32Array(total);
  const inicio: number[] = [];
  const area: number[] = [];
  const etiqueta: number[] = [];
  let escrito = 0;
  for (let s = 0; s < total; s++) {
    if (comp[s] >= 0) continue;
    const id = inicio.length;
    const l = labels[s];
    inicio.push(escrito);
    comp[s] = id;
    let lectura = escrito;
    orden[escrito++] = s;
    const visitar = (q: number) => {
      if (comp[q] < 0 && labels[q] === l) { comp[q] = id; orden[escrito++] = q; }
    };
    while (lectura < escrito) {
      const p = orden[lectura++];
      const x = p % W;
      if (x > 0) visitar(p - 1);
      if (x < W - 1) visitar(p + 1);
      if (p >= W) visitar(p - W);
      if (p < total - W) visitar(p + W);
    }
    area.push(escrito - inicio[id]);
    etiqueta.push(l);
  }

  const bloqueado = paleta.map((p) => p.bloqueado);
  const pequenas = area
    .map((a, id) => id)
    .filter((id) => area[id] < ajustes.detalleMin && !(etiqueta[id] < n && bloqueado[etiqueta[id]]))
    .sort((a, b) => area[a] - area[b]);
  let fusionadas = 0;
  const votos = new Map<number, number>();
  for (const id of pequenas) {
    const desde = inicio[id];
    const hasta = desde + area[id];
    const propia = labels[orden[desde]];
    votos.clear();
    const votar = (q: number) => {
      if (labels[q] !== propia) votos.set(labels[q], (votos.get(labels[q]) ?? 0) + 1);
    };
    for (let k = desde; k < hasta; k++) {
      const p = orden[k];
      const x = p % W;
      if (x > 0) votar(p - 1);
      if (x < W - 1) votar(p + 1);
      if (p >= W) votar(p - W);
      if (p < total - W) votar(p + W);
    }
    let ganador = -1, max = 0;
    for (const [l, v] of votos) if (v > max) { max = v; ganador = l; }
    if (ganador < 0) continue;
    for (let k = desde; k < hasta; k++) labels[orden[k]] = ganador;
    fusionadas++;
  }

  zonasA = area.length - fusionadas;
  const fusionables = new Set(pequenas);
  pequenasA = 0;
  for (let id = 0; id < area.length; id++) if (area[id] < 50 && !fusionables.has(id)) pequenasA++;
  labelsAuto = labels;
}

// ---------------------------------------------------------------- stage B

function etapaB(paleta: ColorPaleta[], ajustes: Ajustes, overrides: Uint8Array) {
  const n = paleta.length;
  const BG = n;
  const total = W * H;
  const src = base!;
  const indicePorId = new Map(paleta.map((p, i) => [p.id, i]));

  const labels = new Uint8Array(labelsAuto!);
  for (let p = 0; p < total; p++) {
    const o = overrides[p];
    if (!o) continue;
    if (o === OVERRIDE_FONDO) labels[p] = BG;
    else {
      const k = indicePorId.get(o);
      if (k !== undefined) labels[p] = k;
    }
  }

  const transparente = ajustes.fondo === 'transparente';
  const colorR = new Float64Array(n + 1), colorG = new Float64Array(n + 1), colorB = new Float64Array(n + 1), colorA = new Float64Array(n + 1);
  paleta.forEach((c, i) => { colorR[i] = c.r; colorG[i] = c.g; colorB[i] = c.b; colorA[i] = 255; });
  // For the blending maths, background is its real colour; only its alpha differs.
  colorR[BG] = transparente ? fondoRGB[0] : 255;
  colorG[BG] = transparente ? fondoRGB[1] : 255;
  colorB[BG] = transparente ? fondoRGB[2] : 255;
  colorA[BG] = transparente ? 0 : 255;

  const out = new Uint8ClampedArray(total * 4);
  const conteos = new Array(n + 1).fill(0);
  for (let p = 0; p < total; p++) {
    const a = labels[p];
    conteos[a]++;
    const i = p * 4;
    let r = colorR[a], g = colorG[a], b = colorB[a], al = colorA[a];

    if (!overrides[p]) {
      const x = p % W;
      let vecino = -1;
      if (x > 0 && labels[p - 1] !== a && !overrides[p - 1]) vecino = labels[p - 1];
      else if (x < W - 1 && labels[p + 1] !== a && !overrides[p + 1]) vecino = labels[p + 1];
      else if (p >= W && labels[p - W] !== a && !overrides[p - W]) vecino = labels[p - W];
      else if (p < total - W && labels[p + W] !== a && !overrides[p + W]) vecino = labels[p + W];
      if (vecino >= 0) {
        // Project the measured colour onto the segment B→A: t is A's coverage.
        const Br = colorR[vecino], Bg = colorG[vecino], Bb = colorB[vecino];
        const dr = r - Br, dg = g - Bg, db = b - Bb;
        const len = dr * dr + dg * dg + db * db;
        if (len > 0) {
          let t = ((src[i] - Br) * dr + (src[i + 1] - Bg) * dg + (src[i + 2] - Bb) * db) / len;
          t = Math.min(1, Math.max(0, t));
          const Ba = colorA[vecino];
          const alpha = Ba + t * (al - Ba);
          if (alpha > 0) {
            // Blend in premultiplied space, then un-premultiply.
            r = (Br * Ba * (1 - t) + r * al * t) / alpha;
            g = (Bg * Ba * (1 - t) + g * al * t) / alpha;
            b = (Bb * Ba * (1 - t) + b * al * t) / alpha;
          }
          al = alpha;
        }
      }
    }
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
    out[i + 3] = al;
  }

  return { rgba: out, labels, conteos };
}

// ---------------------------------------------------------------- messages

self.onmessage = (event: MessageEvent<MensajeLimpieza>) => {
  const msg = event.data;
  if (msg.tipo === 'cargar') {
    W = msg.width;
    H = msg.height;
    original = new Uint8ClampedArray(msg.rgba);
    claveA = '';
    claveBase = -1;
    base = null;
    return;
  }

  if (msg.tipo === 'sugerirPaleta') {
    const respuesta: PaletaSugerida = {
      tipo: 'paleta',
      id: msg.id,
      colores: original ? sugerirPaleta(msg.semillas, msg.distanciaMin) : [],
    };
    self.postMessage(respuesta);
    return;
  }

  try {
    if (!original) throw new Error('No hay imagen cargada.');
    const inicio = performance.now();
    const { grano, detalleMin, toleranciaFondo, halo } = msg.ajustes;
    const clave = JSON.stringify([msg.paleta, grano, detalleMin, toleranciaFondo, halo]);
    const baseAntes = claveBase;
    if (clave !== claveA || !labelsAuto) {
      etapaA(msg.paleta, msg.ajustes);
      claveA = clave;
    }
    const { rgba, labels, conteos } = etapaB(msg.paleta, msg.ajustes, new Uint8Array(msg.overrides));
    const enviarBase = baseAntes !== claveBase;
    const baseCopia = enviarBase ? new Uint8ClampedArray(base!).buffer : undefined;
    const respuesta: RespuestaLimpieza = {
      ok: true,
      id: msg.id,
      width: W,
      height: H,
      rgba: rgba.buffer as ArrayBuffer,
      labels: labels.buffer as ArrayBuffer,
      base: baseCopia as ArrayBuffer | undefined,
      conteos,
      zonas: zonasA,
      zonasPequenas: pequenasA,
      ms: performance.now() - inicio,
    };
    const transferir: Transferable[] = [respuesta.rgba, respuesta.labels];
    if (baseCopia) transferir.push(baseCopia as ArrayBuffer);
    self.postMessage(respuesta, transferir);
  } catch (error) {
    const respuesta: RespuestaLimpieza = { ok: false, id: msg.id, error: error instanceof Error ? error.message : String(error) };
    self.postMessage(respuesta);
  }
};
