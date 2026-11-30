// Client side of the AI analysis. The page sends the image to the local server
// route /api/analizar, which adds the OpenRouter key; the key never reaches the
// browser.

import { analisisSimulado, simulando } from './simulacion';

export interface Caja {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Elemento {
  nombre: string;
  descripcion: string;
  posicion: string;
  /** Normalised 0-1000 over the image. */
  caja: Caja;
  colores: string[];
  es_foto_real: boolean;
}

export type FormaTexto =
  | 'recta'
  | 'arco_superior'
  | 'arco_inferior'
  | 'circular'
  | 'ondulada'
  | 'vertical'
  | 'inclinada';

export interface Texto {
  texto: string;
  forma: FormaTexto;
  estilo: string;
  fuentes_parecidas: string[];
  color: string;
  caja: Caja;
}

export interface Punto {
  x: number;
  y: number;
}

/** How the image was captured: drives the "Enderezar" step and photo prompt rules. */
export interface Captura {
  es_foto: boolean;
  perspectiva: 'ninguna' | 'leve' | 'fuerte';
  superficie: 'digital' | 'plana' | 'tela' | 'curva';
  simetrico: boolean;
  /** Corners of the logo's plane, normalised 0-1000. */
  esquinas: { sup_izq: Punto; sup_der: Punto; inf_der: Punto; inf_izq: Punto };
}

export interface Analisis {
  captura: Captura;
  resumen: string;
  tipo: string;
  elementos: Elemento[];
  textos: Texto[];
  paleta: { hex: string; nombre: string; uso: string }[];
  degradados: { elemento: string; tono_claro: string; tono_oscuro: string }[];
  calidad: {
    nitidez: 'nitida' | 'algo_borrosa' | 'muy_borrosa';
    problemas: string[];
    recomendacion: string;
  };
}

export interface ResultadoAnalisis {
  analisis: Analisis;
  modelo: string;
  costeUsd: number | null;
  tokensEntrada: number | null;
  tokensSalida: number | null;
  ms: number;
  /** True when it came from the local cache and cost nothing this time. */
  desdeCache?: boolean;
  /** Id of the copy the local server saved to disk, when it saved one. */
  idServidor?: string;
}

export const modelos = [
  // Empty = the model configured in the developer panel (Modelos).
  { id: '', nombre: 'Modelo del panel' },
  { id: 'anthropic/claude-opus-5.5', nombre: 'Claude Opus 5.5 (máxima calidad)' },
  { id: 'anthropic/claude-sonnet-5.5', nombre: 'Claude Sonnet 5.5 (equilibrado)' },
  { id: 'anthropic/claude-haiku-5.5', nombre: 'Claude Haiku 5.5 (muy barato)' },
];

/** '' = use the model configured in the panel; others are per-request admin overrides. */
export const MODELO_POR_DEFECTO = '';

/** Claude sees no more than ~1568px on the long edge; larger only costs more. */
const MAX_LADO = 1568;

/**
 * Encode the image for the model. PNG keeps transparency and hard edges; very
 * large PNGs fall back to high-quality JPEG over white so the request stays small.
 */
export async function prepararImagen(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const escala = Math.min(1, MAX_LADO / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * escala));
  canvas.height = Math.max(1, Math.round(bitmap.height * escala));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const png = canvas.toDataURL('image/png');
  if (png.length < 4 * 1024 * 1024) return png;

  const flat = document.createElement('canvas');
  flat.width = canvas.width;
  flat.height = canvas.height;
  const flatCtx = flat.getContext('2d')!;
  flatCtx.fillStyle = '#ffffff';
  flatCtx.fillRect(0, 0, flat.width, flat.height);
  flatCtx.drawImage(canvas, 0, 0);
  return flat.toDataURL('image/jpeg', 0.92);
}

async function huella(texto: string): Promise<string> {
  const bytes = new TextEncoder().encode(texto);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

// v2: analyses now include `captura` (photo, perspective, corners); older
// cached results lack it and are re-analysed once.
const PREFIJO_CACHE = 'analisis:v2:';

function leerCache(clave: string): ResultadoAnalisis | null {
  try {
    const raw = localStorage.getItem(PREFIJO_CACHE + clave);
    return raw ? (JSON.parse(raw) as ResultadoAnalisis) : null;
  } catch {
    return null;
  }
}

function guardarCache(clave: string, valor: ResultadoAnalisis) {
  try {
    localStorage.setItem(PREFIJO_CACHE + clave, JSON.stringify(valor));
  } catch {
    // Storage full or blocked: the analysis still works, it just is not reused.
  }
}

export async function estadoServidor(): Promise<{ configurado: boolean } | null> {
  try {
    const response = await fetch('api/estado');
    if (!response.ok) return null;
    return (await response.json()) as { configurado: boolean };
  } catch {
    return null;
  }
}

/** A saved result (from cache, IndexedDB or the server's disk copy) made safe to use. */
export function normalizarResultado(raw: any): ResultadoAnalisis {
  return { ...raw, analisis: normalizar(raw?.analisis) };
}

/** Defensive normalisation, in case a model drifts from the schema. */
function normalizar(raw: any): Analisis {
  const caja = (c: any): Caja => ({
    x0: Number(c?.x0) || 0,
    y0: Number(c?.y0) || 0,
    x1: Number(c?.x1) || 0,
    y1: Number(c?.y1) || 0,
  });
  const lista = (v: any) => (Array.isArray(v) ? v : []);
  const punto = (p: any, x: number, y: number): Punto => ({
    x: Number.isFinite(Number(p?.x)) ? Number(p.x) : x,
    y: Number.isFinite(Number(p?.y)) ? Number(p.y) : y,
  });
  const c = raw?.captura;
  return {
    // Analyses saved before this field existed fall back to "digital, flat".
    captura: {
      es_foto: Boolean(c?.es_foto),
      perspectiva: ['ninguna', 'leve', 'fuerte'].includes(c?.perspectiva) ? c.perspectiva : 'ninguna',
      superficie: ['digital', 'plana', 'tela', 'curva'].includes(c?.superficie) ? c.superficie : 'digital',
      simetrico: Boolean(c?.simetrico),
      esquinas: {
        sup_izq: punto(c?.esquinas?.sup_izq, 0, 0),
        sup_der: punto(c?.esquinas?.sup_der, 1000, 0),
        inf_der: punto(c?.esquinas?.inf_der, 1000, 1000),
        inf_izq: punto(c?.esquinas?.inf_izq, 0, 1000),
      },
    },
    resumen: String(raw?.resumen ?? ''),
    tipo: String(raw?.tipo ?? ''),
    elementos: lista(raw?.elementos).map((e: any) => ({
      nombre: String(e?.nombre ?? ''),
      descripcion: String(e?.descripcion ?? ''),
      posicion: String(e?.posicion ?? ''),
      caja: caja(e?.caja),
      colores: lista(e?.colores).map(String),
      es_foto_real: Boolean(e?.es_foto_real),
    })),
    textos: lista(raw?.textos).map((t: any) => ({
      texto: String(t?.texto ?? ''),
      forma: (t?.forma ?? 'recta') as FormaTexto,
      estilo: String(t?.estilo ?? ''),
      fuentes_parecidas: lista(t?.fuentes_parecidas).map(String),
      color: String(t?.color ?? ''),
      caja: caja(t?.caja),
    })),
    paleta: lista(raw?.paleta).map((p: any) => ({
      hex: String(p?.hex ?? '#000000'),
      nombre: String(p?.nombre ?? ''),
      uso: String(p?.uso ?? ''),
    })),
    degradados: lista(raw?.degradados).map((d: any) => ({
      elemento: String(d?.elemento ?? ''),
      tono_claro: String(d?.tono_claro ?? ''),
      tono_oscuro: String(d?.tono_oscuro ?? ''),
    })),
    calidad: {
      nitidez: raw?.calidad?.nitidez ?? 'algo_borrosa',
      problemas: lista(raw?.calidad?.problemas).map(String),
      recomendacion: String(raw?.calidad?.recomendacion ?? ''),
    },
  };
}

export async function analizar(
  imagen: string,
  modelo: string,
  opciones: { forzar?: boolean; signal?: AbortSignal; proyecto?: string | null } = {},
): Promise<ResultadoAnalisis> {
  const clave = await huella(`${modelo}\n${imagen}`);
  if (!opciones.forzar || simulando()) {
    const cache = leerCache(clave);
    if (cache) return { ...cache, analisis: normalizar(cache.analisis), desdeCache: true };
  }
  // Design mode: never reaches the server, never billed, never cached.
  if (simulando()) return analisisSimulado(opciones.signal);

  let response: Response;
  try {
    response = await fetch('api/analizar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imagen, modelo: modelo || undefined, proyecto: opciones.proyecto ?? undefined }),
      signal: opciones.signal,
    });
  } catch (causa) {
    if (causa instanceof DOMException && causa.name === 'AbortError') throw causa;
    // The browser could not reach our own server at all.
    throw new Error('No se pudo conectar. Comprueba tu conexión e inténtalo de nuevo.');
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(body?.error ?? `El servidor respondió ${response.status}.`);
  }
  const resultado: ResultadoAnalisis = { ...body, analisis: normalizar(body.analisis) };
  guardarCache(clave, resultado);
  return resultado;
}

export const etiquetaForma: Record<FormaTexto, string> = {
  recta: 'Recta',
  arco_superior: 'Arco ⌒',
  arco_inferior: 'Arco ⌣',
  circular: 'Circular',
  ondulada: 'Ondulada',
  vertical: 'Vertical',
  inclinada: 'Inclinada',
};

export const etiquetaNitidez = {
  nitida: 'Nítida',
  algo_borrosa: 'Algo borrosa',
  muy_borrosa: 'Muy borrosa',
} as const;
