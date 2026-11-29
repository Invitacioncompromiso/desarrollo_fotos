// Perspective correction ("Enderezar"): map the quadrilateral the user marked on
// a phone photo onto a front-facing rectangle. Plain projective geometry, no
// dependencies: solve the 3×3 homography from four point pairs, then for every
// output pixel look up where it came from in the photo (inverse mapping) and
// sample bilinearly.

export interface P {
  x: number;
  y: number;
}

/** Corners in order: top-left, top-right, bottom-right, bottom-left. */
export type Cuadrilatero = [P, P, P, P];

/**
 * Homography H (row-major, h33 = 1) such that H·(x, y, 1) ∝ (u, v, 1) for each
 * pair from → to. Gaussian elimination with partial pivoting on the 8×8 system.
 */
export function homografia(desde: Cuadrilatero, hacia: Cuadrilatero): number[] {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = desde[i];
    const { x: u, y: v } = hacia[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  const n = 8;
  for (let c = 0; c < n; c++) {
    let pivote = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[pivote][c])) pivote = r;
    if (Math.abs(A[pivote][c]) < 1e-12) throw new Error('Las 4 esquinas no forman un cuadrilátero válido.');
    [A[c], A[pivote]] = [A[pivote], A[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k <= n; k++) A[r][k] -= f * A[c][k];
    }
  }
  const h = A.map((fila, i) => fila[n] / fila[i]);
  return [...h, 1];
}

const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Output size that preserves the marked shape's real proportions as well as
 * four points allow: the longer of each pair of opposite edges.
 */
export function tamanoSalida(q: Cuadrilatero, maximo: number) {
  const ancho = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  const alto = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const escala = Math.min(1, maximo / Math.max(ancho, alto));
  return { w: Math.max(1, Math.round(ancho * escala)), h: Math.max(1, Math.round(alto * escala)) };
}

/** Is the quadrilateral convex and non-degenerate (corners in the right order)? */
export function esValido(q: Cuadrilatero): boolean {
  let signo = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
    const cruz = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cruz) < 1e-6) return false;
    const s = Math.sign(cruz);
    if (signo && s !== signo) return false;
    signo = s;
  }
  return true;
}

/**
 * Warp `fuente` so the quadrilateral `q` becomes a w×h rectangle. `margen` (a
 * fraction of the output size) extends the result beyond the marked corners, so
 * a logo marked tightly is not cropped at its edges. Pixels that fall outside
 * the photo come out white.
 */
export function enderezar(fuente: ImageData, q: Cuadrilatero, w: number, h: number, margen = 0): ImageData {
  const mx = Math.round(w * margen);
  const my = Math.round(h * margen);
  const W = w + 2 * mx;
  const H = h + 2 * my;
  // Inverse mapping: output rectangle → photo quadrilateral.
  const destino: Cuadrilatero = [
    { x: mx, y: my },
    { x: mx + w, y: my },
    { x: mx + w, y: my + h },
    { x: mx, y: my + h },
  ];
  const m = homografia(destino, q);
  const out = new ImageData(W, H);
  const o = out.data;
  const s = fuente.data;
  const sw = fuente.width;
  const sh = fuente.height;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      const d = m[6] * cx + m[7] * cy + m[8];
      const u = (m[0] * cx + m[1] * cy + m[2]) / d - 0.5;
      const v = (m[3] * cx + m[4] * cy + m[5]) / d - 0.5;
      const i = (y * W + x) * 4;
      if (!(u >= 0 && v >= 0 && u <= sw - 1 && v <= sh - 1)) {
        o[i] = o[i + 1] = o[i + 2] = o[i + 3] = 255;
        continue;
      }
      const x0 = Math.floor(u), y0 = Math.floor(v);
      const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const fx = u - x0, fy = v - y0;
      const a = (y0 * sw + x0) * 4, b = (y0 * sw + x1) * 4, c = (y1 * sw + x0) * 4, e = (y1 * sw + x1) * 4;
      for (let k = 0; k < 4; k++) {
        const arriba = s[a + k] + (s[b + k] - s[a + k]) * fx;
        const abajo = s[c + k] + (s[e + k] - s[c + k]) * fx;
        o[i + k] = arriba + (abajo - arriba) * fy;
      }
    }
  }
  return out;
}
