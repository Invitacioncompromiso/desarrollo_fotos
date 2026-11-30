// Default values and brand settings (phase 2d), shared by the server (which
// stores and validates them) and the page (which falls back to them). Plain
// data only: no DOM, no Node, so both sides can import it.

export interface Valores {
  redibujo: {
    versiones: number;
    resolucion: '1K' | '1.5K' | '2K';
    fondo: 'blanco' | 'transparente';
    modo: 'fiel' | 'creativo';
  };
  limpieza: {
    /** Smoothing passes, 0-3. */
    grano: number;
    /** Smallest blob kept, in pixels, 0-2000. */
    detalleMin: number;
    /** ΔE an outer-edge pixel may differ from the background, 0-60. */
    toleranciaFondo: number;
    /** Background-coloured fringe removed, in pixels, 0-3. */
    halo: number;
    fondo: 'blanco' | 'transparente';
    /** ΔE under which two palette colours merge, 4-30. */
    separacion: number;
  };
  trazado: {
    modo: 'auto' | 'logo' | 'poster' | 'pixel';
    colores: number;
    detalle: number;
    suavidad: number;
    tolerancia: number;
  };
}

export interface Apariencia {
  /** The product's name, in the header and the browser tab. */
  nombre: string;
  /** Short line under the name. */
  lema: string;
  /** Accent hue (OKLCH degrees, 0-360). 285 is the current violet. */
  tono: number;
  /** Theme for visitors who have not chosen one. */
  tema: 'system' | 'light' | 'dark';
  /** Logo as a data URL (PNG, WebP or SVG), shown only through <img>. */
  logo: string | null;
}

export const VALORES_DEFECTO: Valores = {
  redibujo: { versiones: 2, resolucion: '2K', fondo: 'blanco', modo: 'fiel' },
  limpieza: { grano: 2, detalleMin: 200, toleranciaFondo: 20, halo: 1, fondo: 'blanco', separacion: 10 },
  trazado: { modo: 'auto', colores: 8, detalle: 0.6, suavidad: 0.5, tolerancia: 1.5 },
};

export const APARIENCIA_DEFECTO: Apariencia = {
  nombre: 'Vectorizador',
  lema: 'Logos a vector, listos para imprimir',
  tono: 285,
  tema: 'system',
  logo: null,
};

/** Accent presets for the panel (hues that keep white text readable on the button). */
export const TONOS: { nombre: string; tono: number }[] = [
  { nombre: 'Violeta', tono: 285 },
  { nombre: 'Azul', tono: 255 },
  { nombre: 'Turquesa', tono: 205 },
  { nombre: 'Verde', tono: 150 },
  { nombre: 'Ámbar', tono: 70 },
  { nombre: 'Naranja', tono: 45 },
  { nombre: 'Rojo', tono: 25 },
  { nombre: 'Fucsia', tono: 340 },
];

/** Largest logo accepted, as a data URL. */
export const MAX_LOGO = 200 * 1024;

const numero = (v: unknown, min: number, max: number, defecto: number, entero = false) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return defecto;
  const c = Math.min(max, Math.max(min, n));
  return entero ? Math.round(c) : Math.round(c * 100) / 100;
};
const opcion = <T extends string>(v: unknown, permitidas: readonly T[], defecto: T): T => (permitidas.includes(v as T) ? (v as T) : defecto);

/** Anything stored or received, made valid: out-of-range values are clamped, unknown ones replaced. */
export function normalizarValores(raw: any): Valores {
  const d = VALORES_DEFECTO;
  const r = raw?.redibujo ?? {};
  const l = raw?.limpieza ?? {};
  const t = raw?.trazado ?? {};
  return {
    redibujo: {
      versiones: numero(r.versiones, 1, 4, d.redibujo.versiones, true),
      resolucion: opcion(r.resolucion, ['1K', '1.5K', '2K'] as const, d.redibujo.resolucion),
      fondo: opcion(r.fondo, ['blanco', 'transparente'] as const, d.redibujo.fondo),
      modo: opcion(r.modo, ['fiel', 'creativo'] as const, d.redibujo.modo),
    },
    limpieza: {
      grano: numero(l.grano, 0, 3, d.limpieza.grano, true),
      detalleMin: numero(l.detalleMin, 0, 2000, d.limpieza.detalleMin, true),
      toleranciaFondo: numero(l.toleranciaFondo, 0, 60, d.limpieza.toleranciaFondo, true),
      halo: numero(l.halo, 0, 3, d.limpieza.halo, true),
      fondo: opcion(l.fondo, ['blanco', 'transparente'] as const, d.limpieza.fondo),
      separacion: numero(l.separacion, 4, 30, d.limpieza.separacion, true),
    },
    trazado: {
      modo: opcion(t.modo, ['auto', 'logo', 'poster', 'pixel'] as const, d.trazado.modo),
      colores: numero(t.colores, 2, 32, d.trazado.colores, true),
      detalle: numero(t.detalle, 0, 1, d.trazado.detalle),
      suavidad: numero(t.suavidad, 0, 1, d.trazado.suavidad),
      tolerancia: numero(t.tolerancia, 0.1, 10, d.trazado.tolerancia),
    },
  };
}

export function normalizarApariencia(raw: any): Apariencia {
  const d = APARIENCIA_DEFECTO;
  const texto = (v: unknown, max: number, defecto: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : defecto);
  const logo =
    typeof raw?.logo === 'string' && /^data:image\/(png|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(raw.logo) && raw.logo.length <= MAX_LOGO
      ? raw.logo
      : null;
  return {
    nombre: texto(raw?.nombre, 40, d.nombre),
    lema: typeof raw?.lema === 'string' ? raw.lema.trim().slice(0, 80) : d.lema,
    tono: numero(raw?.tono, 0, 360, d.tono, true),
    tema: opcion(raw?.tema, ['system', 'light', 'dark'] as const, d.tema),
    logo,
  };
}
