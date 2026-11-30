// Phase 2: flat redraw through the local /api/redibujar route. The page sends
// the reviewed analysis, so whatever the user corrected there (element names,
// texts, palette) is what the image model is told to keep; the instruction
// itself is assembled on the server (server/prompts.ts).

import type { Analisis } from './analysis';
import { redibujoSimulado, simulando } from './simulacion';

export type Resolucion = '1K' | '1.5K' | '2K';
export type Fondo = 'blanco' | 'transparente';

export interface Version {
  id: number;
  /** 'en-cola' waits for a free slot: versions are generated two at a time. */
  estado: 'en-cola' | 'generando' | 'lista' | 'error';
  imagen?: string;
  costeUsd?: number | null;
  ms?: number;
  error?: string;
  codigo?: string;
  reintentable?: boolean;
  /** Id of the copy the local server saved to disk (to avoid restoring it twice). */
  idServidor?: string;
  /** Made in design mode, locally, without the AI. */
  simulada?: boolean;
}

/** An error from the local API, with what the page needs to offer a retry. */
export class ErrorApi extends Error {
  constructor(
    message: string,
    public codigo?: string,
    public reintentable = false,
  ) {
    super(message);
  }
}

/**
 * The browser's own fetch failing means the local server never answered —
 * usually because `npx vite` was closed.
 */
export function errorDeConexionLocal(causa: unknown): ErrorApi {
  if (causa instanceof ErrorApi) return causa;
  if (causa instanceof DOMException && causa.name === 'AbortError') return new ErrorApi('Cancelado.', 'CANCELADO');
  return new ErrorApi(
    'No se pudo conectar. Comprueba tu conexión e inténtalo de nuevo.',
    'SERVIDOR_LOCAL',
    true,
  );
}

/** Published OpenRouter prices for Seedream 5.5, used only for the estimate. */
export function costeEstimado(resolucion: Resolucion, versiones: number) {
  const salida = resolucion === '2K' ? 0.035 : 0.02;
  return (salida + 0.008) * versiones;
}

/**
 * What one redraw asks for. The server turns it into the instruction for the
 * image model, using the templates published in the developer panel.
 */
export interface PeticionRedibujo {
  analisis: Analisis;
  /** The customer's extra indications (faithful) or requested changes (creative). */
  pedido: string;
  creativo: boolean;
  /** The photo was straightened in the "Enderezar" step. */
  enderezada: boolean;
  resolucion: Resolucion;
  fondo: Fondo;
  /** Administrator only: an instruction written by hand, sent as is. */
  prompt?: string;
}

export async function redibujar(
  imagen: string,
  peticion: PeticionRedibujo,
  opciones: { signal?: AbortSignal; proyecto?: string | null } = {},
): Promise<{ imagen: string; costeUsd: number | null; ms: number; idServidor?: string; simulada?: boolean }> {
  // Design mode: made locally, nothing is sent or billed.
  if (simulando()) return redibujoSimulado(imagen, peticion.fondo, opciones.signal);
  let response: Response;
  try {
    response = await fetch('api/redibujar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imagen, ...peticion, proyecto: opciones.proyecto ?? undefined }),
      signal: opciones.signal,
    });
  } catch (causa) {
    throw errorDeConexionLocal(causa);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ErrorApi(body?.error ?? `El servidor respondió ${response.status}.`, body?.codigo, Boolean(body?.reintentable));
  }
  return body;
}
