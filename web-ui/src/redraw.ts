// Phase 2: flat redraw with Seedream 5.5 through the local /api/redibujar route.
// The prompt is built from the reviewed analysis, so whatever the user corrected
// there (element names, texts, palette) is what the image model is told to keep.

import type { Analisis } from './analysis';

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
    'No se pudo contactar con el servidor local. ¿Sigue abierta la ventana donde se ejecutó «npx vite»?',
    'SERVIDOR_LOCAL',
    true,
  );
}

/** Published OpenRouter prices for Seedream 5.5, used only for the estimate. */
export function costeEstimado(resolucion: Resolucion, versiones: number) {
  const salida = resolucion === '2K' ? 0.035 : 0.02;
  return (salida + 0.008) * versiones;
}

const formaTexto: Record<string, string> = {
  recta: 'straight',
  arco_superior: 'curved along an upper arc',
  arco_inferior: 'curved along a lower arc',
  circular: 'set on a circle',
  ondulada: 'wavy',
  vertical: 'vertical',
  inclinada: 'slanted',
};

const superficieTexto: Record<string, string> = {
  plana: ' on a flat surface (wall, sign, paper or glass)',
  tela: ' printed or embroidered on fabric',
  curva: ' on a curved object',
  digital: '',
};

/**
 * Seedream has no negative prompt and follows positive descriptions best, so
 * every rule says what the result IS rather than what it must not contain.
 */
export function construirPrompt(
  a: Analisis,
  fondo: Fondo,
  extra: string,
  opciones: { enderezada?: boolean; creativo?: boolean } = {},
): string {
  const lineas: string[] = [];
  const c = a.captura;
  const pedido = extra.trim();
  // Creative mode: the user's requested changes lead and override the
  // "keep everything exactly" rules; faithful mode keeps them as a footnote.
  const creativo = Boolean(opciones.creativo && pedido);
  lineas.push(
    creativo
      ? 'Redraw this logo as a clean, flat vector-style graphic, like a professional logo rebuilt in Adobe Illustrator, applying the requested changes below.'
      : 'Redraw this exact logo as a clean, flat vector-style graphic, like a professional logo rebuilt in Adobe Illustrator.',
  );
  if (creativo) {
    lineas.push(
      '',
      `REQUESTED CHANGES (highest priority, apply them fully even where they add, remove or alter elements): ${pedido}`,
      'Everything not affected by these changes keeps the original design.',
      '',
    );
  }

  if (c.es_foto) {
    lineas.push(
      `The input is a phone photo of a physical logo${superficieTexto[c.superficie] ?? ''}. The output is the logo alone as a straight-on, front-facing, perfectly flat graphic, as if exported from the original design file.`,
      opciones.enderezada
        ? 'The photo has already been straightened to a frontal view; keep exactly this framing and orientation.'
        : 'The camera angle is corrected so the logo faces the viewer squarely, with its true shape.',
    );
    if (c.superficie === 'tela') lineas.push('Fabric folds, stretching and seams are smoothed out so the design lies perfectly flat.');
    if (c.superficie === 'curva') lineas.push('The curvature of the object is unwrapped so the design lies perfectly flat.');
    lineas.push('Surface texture, fabric weave, reflections, glare, camera lighting and shadows all become clean, flat, uniform color.');
  }

  lineas.push(
    'Every shape keeps its true proportions: circles are perfect circles, straight edges are perfectly straight, parallel lines stay parallel.',
  );
  if (c.simetrico) lineas.push('The design is perfectly symmetric left-to-right, both halves mirror images of each other.');
  lineas.push(
    creativo
      ? 'Apart from the requested changes, the composition, layout and proportions of the existing elements stay as in the original.'
      : 'The composition, layout, proportions and position of every element stay exactly as in the original, with the same number of parts (leaves, rays, stripes, letters).',
  );
  if (a.resumen) lineas.push(`What it is: ${a.resumen}`);

  if (a.elementos.length) {
    lineas.push('', 'Elements that must all be present and recognisable:');
    for (const e of a.elementos) {
      const donde = e.posicion ? ` (${e.posicion})` : '';
      lineas.push(`- ${e.nombre}${donde}: ${e.descripcion}`);
    }
  }

  const fotos = a.elementos.filter((e) => e.es_foto_real).map((e) => e.nombre);
  if (fotos.length) {
    lineas.push(
      '',
      `These parts are drawn as flat cartoon-style illustration with solid fills and clean shapes, keeping their exact silhouette and design: ${fotos.join(', ')}.`,
    );
  }

  if (a.textos.length) {
    lineas.push('', 'Text reads exactly as follows (same letters, same style, same placement):');
    for (const t of a.textos) {
      lineas.push(`- "${t.texto}" — ${formaTexto[t.forma] ?? t.forma}, ${t.estilo}${t.color ? `, color ${t.color}` : ''}`);
    }
  }

  if (a.paleta.length) {
    const colores = a.paleta.map((p) => `${p.hex} (${p.nombre})`).join(', ');
    lineas.push(
      '',
      creativo
        ? `The color palette is these flat colors: ${colores}, plus any colors the requested changes call for.`
        : `The color palette is exactly these flat colors: ${colores}.`,
    );
  }
  if (a.degradados.length) {
    lineas.push(
      'Every gradient, shine or bevel becomes exactly TWO flat tones (one light, one dark), with a crisp edge between them:',
      ...a.degradados.map((d) => `- ${d.elemento}: ${d.tono_claro} and ${d.tono_oscuro}`),
    );
  }

  lineas.push(
    '',
    'Style: every region is one solid flat color with crisp sharp edges, smooth even curves and clean uniform outlines. Lighting is even and flat, like a printed sticker.',
    'Fine detail is simplified into a few bold shapes: sun rays, sword hilts, wood and metal parts are plain solid shapes with smooth interiors, so the result traces into clean vector paths with few nodes.',
    fondo === 'transparente'
      ? 'The logo sits on a transparent background.'
      : 'The logo sits alone, centered, on a plain pure white background (#FFFFFF).',
  );

  if (pedido && !creativo) lineas.push('', `Additional instructions from the user (within the original design): ${pedido}`);
  return lineas.join('\n');
}

export async function redibujar(
  imagen: string,
  prompt: string,
  opciones: { resolucion: Resolucion; fondo: Fondo; signal?: AbortSignal; proyecto?: string | null },
): Promise<{ imagen: string; costeUsd: number | null; ms: number; idServidor?: string }> {
  let response: Response;
  try {
    response = await fetch('api/redibujar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imagen,
        prompt,
        resolucion: opciones.resolucion,
        fondo: opciones.fondo,
        proyecto: opciones.proyecto ?? undefined,
      }),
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
