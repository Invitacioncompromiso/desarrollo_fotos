// Logo analysis through OpenRouter, served by the Vite dev/preview server.
//
// The API key is read from web-ui/.env on the server side only. The browser
// talks to /api/analizar and never sees the key, so the same page can later be
// deployed behind any small server that exposes the same route.

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';

// ------------------------------------------------------------------ disk copy
// Every paid result is written to web-ui/datos/<project>/ before it is sent to
// the browser. If the tab is closed or reloaded mid-request, the result is
// still on disk and the page restores it from /api/recuperar.

const RAIZ_DATOS = path.resolve(process.cwd(), 'datos');
/** Project ids are SHA-256 hex digests; anything else is refused (no path tricks). */
const esProyecto = (valor: unknown): valor is string => typeof valor === 'string' && /^[a-f0-9]{64}$/.test(valor);

async function guardarEnDisco(proyecto: string, archivo: string, contenido: string | Buffer) {
  const carpeta = path.join(RAIZ_DATOS, proyecto);
  await mkdir(carpeta, { recursive: true });
  await writeFile(path.join(carpeta, archivo), contenido);
}

/** Distinct, sortable id for one saved result. */
const nuevoId = (prefijo: string) => `${prefijo}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function recuperar(proyecto: string) {
  const carpeta = path.join(RAIZ_DATOS, proyecto);
  let nombres: string[];
  try {
    nombres = (await readdir(carpeta)).sort();
  } catch {
    return { analisis: null, redibujos: [] };
  }
  const ultimoAnalisis = nombres.filter((n) => n.startsWith('analisis-') && n.endsWith('.json')).pop();
  const analisis = ultimoAnalisis
    ? { ...JSON.parse(await readFile(path.join(carpeta, ultimoAnalisis), 'utf8')), idServidor: ultimoAnalisis.replace(/\.json$/, '') }
    : null;
  const redibujos = [];
  for (const nombre of nombres.filter((n) => n.startsWith('redibujo-') && n.endsWith('.json'))) {
    const id = nombre.replace(/\.json$/, '');
    try {
      const meta = JSON.parse(await readFile(path.join(carpeta, nombre), 'utf8'));
      const png = await readFile(path.join(carpeta, `${id}.png`));
      redibujos.push({ idServidor: id, imagen: `data:image/png;base64,${png.toString('base64')}`, costeUsd: meta.costeUsd ?? null, ms: meta.ms ?? 0 });
    } catch {
      // A half-written pair (crash mid-save) is skipped, not fatal.
    }
  }
  return { analisis, redibujos };
}

export const DEFAULT_MODEL = 'anthropic/claude-opus-5.5';
const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const MAX_BODY = 15 * 1024 * 1024;

const box = {
  type: 'object',
  additionalProperties: false,
  required: ['x0', 'y0', 'x1', 'y1'],
  properties: {
    x0: { type: 'number' },
    y0: { type: 'number' },
    x1: { type: 'number' },
    y1: { type: 'number' },
  },
};

const punto = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y'],
  properties: { x: { type: 'number' }, y: { type: 'number' } },
};

/** The exact shape the page expects back. Strict, so it can be parsed blindly. */
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['resumen', 'tipo', 'elementos', 'textos', 'paleta', 'degradados', 'calidad', 'captura'],
  properties: {
    captura: {
      type: 'object',
      additionalProperties: false,
      required: ['es_foto', 'perspectiva', 'superficie', 'simetrico', 'esquinas'],
      properties: {
        es_foto: { type: 'boolean' },
        perspectiva: { type: 'string', enum: ['ninguna', 'leve', 'fuerte'] },
        superficie: { type: 'string', enum: ['digital', 'plana', 'tela', 'curva'] },
        simetrico: { type: 'boolean' },
        esquinas: {
          type: 'object',
          additionalProperties: false,
          required: ['sup_izq', 'sup_der', 'inf_der', 'inf_izq'],
          properties: { sup_izq: punto, sup_der: punto, inf_der: punto, inf_izq: punto },
        },
      },
    },
    resumen: { type: 'string' },
    tipo: { type: 'string' },
    elementos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['nombre', 'descripcion', 'posicion', 'caja', 'colores', 'es_foto_real'],
        properties: {
          nombre: { type: 'string' },
          descripcion: { type: 'string' },
          posicion: { type: 'string' },
          caja: box,
          colores: { type: 'array', items: { type: 'string' } },
          es_foto_real: { type: 'boolean' },
        },
      },
    },
    textos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['texto', 'forma', 'estilo', 'fuentes_parecidas', 'color', 'caja'],
        properties: {
          texto: { type: 'string' },
          forma: {
            type: 'string',
            enum: ['recta', 'arco_superior', 'arco_inferior', 'circular', 'ondulada', 'vertical', 'inclinada'],
          },
          estilo: { type: 'string' },
          fuentes_parecidas: { type: 'array', items: { type: 'string' } },
          color: { type: 'string' },
          caja: box,
        },
      },
    },
    paleta: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['hex', 'nombre', 'uso'],
        properties: {
          hex: { type: 'string' },
          nombre: { type: 'string' },
          uso: { type: 'string' },
        },
      },
    },
    degradados: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['elemento', 'tono_claro', 'tono_oscuro'],
        properties: {
          elemento: { type: 'string' },
          tono_claro: { type: 'string' },
          tono_oscuro: { type: 'string' },
        },
      },
    },
    calidad: {
      type: 'object',
      additionalProperties: false,
      required: ['nitidez', 'problemas', 'recomendacion'],
      properties: {
        nitidez: { type: 'string', enum: ['nitida', 'algo_borrosa', 'muy_borrosa'] },
        problemas: { type: 'array', items: { type: 'string' } },
        recomendacion: { type: 'string' },
      },
    },
  },
};

const PROMPT = `Eres un diseñador gráfico experto en vectorizar logos para Illustrator y CorelDRAW.
Analiza la imagen y devuelve SOLO el JSON pedido, en español. Lo usará un programa para redibujar el logo en vector plano sin perder el diseño.

- resumen: una o dos frases sobre qué es el logo.
- tipo: logo, emblema, escudo, icono, sello, ilustración, mascota, etc.
- elementos: TODOS los elementos visuales separables (p. ej. sol, escudo, laurel izquierdo, laurel derecho, fusil, sable, lazo, banda, estrella). Elementos repetidos o simétricos van por separado. Para cada uno: nombre corto, descripción de su forma (la suficiente para redibujarlo), posición ("arriba centro", "detrás del escudo, izquierda"...), colores principales en hex, y es_foto_real=true si está dibujado de forma fotográfica o con volumen realista (habrá que convertirlo a ilustración plana).
- caja: rectángulo aproximado del elemento o texto en coordenadas normalizadas 0-1000 (x0,y0 = esquina superior izquierda; x1,y1 = inferior derecha; 0,0 = esquina superior izquierda de la imagen).
- textos: cada bloque de texto tal como está escrito (respeta mayúsculas y tildes; si una letra es ilegible, da tu mejor lectura). forma: recta, arco_superior (texto curvado hacia arriba, como sobre un círculo), arco_inferior, circular, ondulada, vertical o inclinada. estilo: descripción tipográfica (serif/sans/slab/script, peso, condensada...). fuentes_parecidas: 3-5 familias, preferentemente de Google Fonts.
- paleta: los colores planos que usaría un diseñador (normalmente 3-10), sin tonos intermedios de antialias, ruido o compresión. nombre y uso de cada uno.
- degradados: cada zona con degradado, brillo o volumen, reducida a dos tonos (claro y oscuro).
- calidad: nitidez de la imagen, problemas (borrosa, compresión JPG, fondo, partes fotográficas...) y una recomendación breve para vectorizarla.
- captura: cómo se obtuvo la imagen.
  · es_foto: true si es una FOTO de un logo físico (hecha con móvil o cámara: pared, cartel, camiseta, taza, papel impreso...), false si es un archivo digital o captura de pantalla.
  · perspectiva: "ninguna" si el logo se ve de frente; "leve" si está algo inclinado o girado; "fuerte" si se ve claramente en ángulo (trapecio).
  · superficie: "digital" (archivo o pantalla), "plana" (pared, papel, cartel, vidrio), "tela" (camiseta, gorra, bandera) o "curva" (taza, botella).
  · simetrico: true si el DISEÑO del logo es simétrico izquierda-derecha (aunque la foto no lo parezca por el ángulo).
  · esquinas: las 4 esquinas del plano donde está el logo, en coordenadas 0-1000 de la imagen, siguiendo la perspectiva: el rectángulo que, visto de frente, enmarca el logo completo con un pequeño margen (si está en un cartel o papel rectangular, usa sus esquinas). Si no hay perspectiva, da el rectángulo que enmarca el logo.`;

export interface AnalyzeResult {
  analisis: unknown;
  modelo: string;
  costeUsd: number | null;
  tokensEntrada: number | null;
  tokensSalida: number | null;
  ms: number;
}

class HttpError extends Error {
  /** `upstream` = the status came from OpenRouter and needs translating. */
  constructor(
    public status: number,
    message: string,
    public upstream = false,
    /** Network/error code, shown to the user and logged. */
    public codigo?: string,
    /** Safe to try again: the request never reached OpenRouter, so nothing was billed. */
    public reintentable = false,
  ) {
    super(message);
  }
}

/** A generation takes ~30-40 s; past this, something is wrong. */
const TIEMPO_MAXIMO_MS = 180_000;

/** Failures before any byte reached OpenRouter: retrying cannot double-bill. */
const ANTES_DE_ENVIAR = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT', 'ENETUNREACH', 'EHOSTUNREACH']);

function errorDeRed(error: unknown): HttpError {
  const e = error as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e?.name === 'TimeoutError') {
    return new HttpError(504, 'OpenRouter tardó más de 3 minutos en responder. Puede estar saturado: reintenta en un momento.', false, 'TIMEOUT');
  }
  const codigo = e?.cause?.code ?? 'DESCONOCIDO';
  const mensajes: Record<string, string> = {
    ENOTFOUND: 'No se encontró openrouter.ai: parece que no hay internet o falla el DNS.',
    EAI_AGAIN: 'No se pudo resolver openrouter.ai (DNS). Revisa la conexión a internet.',
    ECONNREFUSED: 'OpenRouter rechazó la conexión. Puede ser un cortafuegos o un proxy.',
    ENETUNREACH: 'Sin red: el ordenador no tiene conexión a internet.',
    EHOSTUNREACH: 'No se puede llegar a OpenRouter desde esta red.',
    UND_ERR_CONNECT_TIMEOUT: 'No se pudo conectar con OpenRouter (tiempo agotado). Revisa internet, VPN o cortafuegos.',
    ECONNRESET: 'Se cortó la conexión con OpenRouter a mitad de la petición (corte de internet, VPN, antivirus o servidor saturado).',
    UND_ERR_SOCKET: 'Se cortó la conexión con OpenRouter a mitad de la petición (corte de internet, VPN, antivirus o servidor saturado).',
    EPIPE: 'Se cortó la conexión con OpenRouter mientras se enviaba la imagen.',
    UND_ERR_HEADERS_TIMEOUT: 'OpenRouter dejó de responder. Reintenta en un momento.',
    UND_ERR_BODY_TIMEOUT: 'La respuesta de OpenRouter se quedó a medias. Reintenta.',
  };
  const mensaje = mensajes[codigo] ?? `Fallo de conexión con OpenRouter (${e?.cause?.message ?? e?.message ?? codigo}).`;
  return new HttpError(502, mensaje, false, codigo, ANTES_DE_ENVIAR.has(codigo));
}

/**
 * fetch with a hard timeout and readable network errors. Retries (with a short
 * back-off) only failures that happened before the request reached OpenRouter;
 * a connection dropped mid-generation is NOT retried, because it may already
 * have been billed. The page offers a manual retry for those.
 */
export async function fetchSeguro(url: string, init: RequestInit, etiqueta: string): Promise<Response> {
  const esperas = [2000, 5000];
  for (let intento = 0; ; intento++) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(TIEMPO_MAXIMO_MS) });
    } catch (error) {
      const http = errorDeRed(error);
      console.error(`[${etiqueta}] intento ${intento + 1}: ${http.codigo} — ${(error as Error)?.message}`, (error as { cause?: unknown })?.cause ?? '');
      if (!http.reintentable || intento >= esperas.length) throw http;
      await new Promise((resolve) => setTimeout(resolve, esperas[intento]));
    }
  }
}

function explain(status: number, detail: string): string {
  if (status === 401) return 'La clave de OpenRouter no es válida (revisa web-ui/.env).';
  if (status === 402) return 'No hay saldo suficiente en OpenRouter. Recarga créditos en openrouter.ai.';
  if (status === 403) return `OpenRouter rechazó la petición: ${detail}`;
  if (status === 408) return 'OpenRouter tardó demasiado en responder. Inténtalo otra vez.';
  if (status === 429) return 'Demasiadas peticiones seguidas. Espera unos segundos y reintenta.';
  if (status >= 500) return `OpenRouter o el proveedor del modelo falló (${status}). Reintenta en un momento.`;
  return `OpenRouter respondió ${status}: ${detail}`;
}

/** Models occasionally wrap JSON in a code fence; take the outermost object. */
function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('La respuesta del modelo no contiene JSON.');
  return JSON.parse(text.slice(start, end + 1));
}

async function callOpenRouter(key: string, model: string, image: string, structured: boolean) {
  const response = await fetchSeguro(ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'X-Title': 'Vectorizador de logos (local)',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Analiza este logo.' },
            { type: 'image_url', image_url: { url: image } },
          ],
        },
      ],
      response_format: structured
        ? { type: 'json_schema', json_schema: { name: 'analisis_logo', strict: true, schema } }
        : { type: 'json_object' },
      reasoning: { effort: 'low' },
      max_tokens: 8000,
      usage: { include: true },
    }),
  }, 'analizar');
  const payload: any = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload?.error?.message ?? response.statusText;
    throw new HttpError(response.status, String(detail), true);
  }
  return payload;
}

export async function analyze(key: string, model: string, image: string): Promise<AnalyzeResult> {
  const started = Date.now();
  let payload: any;
  try {
    payload = await callOpenRouter(key, model, image, true);
  } catch (error) {
    // Not every model accepts a strict schema; fall back to plain JSON mode
    // with the same instructions rather than failing outright.
    if (error instanceof HttpError && error.status === 400 && /response_format|schema|structured/i.test(error.message)) {
      payload = await callOpenRouter(key, model, image, false);
    } else {
      throw error;
    }
  }

  const choice = payload?.choices?.[0];
  if (payload?.error) throw new HttpError(502, payload.error.message ?? 'Error del proveedor');
  const content = choice?.message?.content;
  const text = Array.isArray(content)
    ? content.map((part: any) => part?.text ?? '').join('')
    : String(content ?? '');
  if (!text.trim()) {
    throw new HttpError(502, choice?.finish_reason === 'length'
      ? 'La respuesta se cortó por longitud. Reintenta.'
      : 'El modelo devolvió una respuesta vacía.');
  }

  return {
    analisis: parseJson(text),
    modelo: payload?.model ?? model,
    costeUsd: typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null,
    tokensEntrada: payload?.usage?.prompt_tokens ?? null,
    tokensSalida: payload?.usage?.completion_tokens ?? null,
    ms: Date.now() - started,
  };
}

export const REDRAW_MODEL = 'bytedance-seed/seedream-5-5';
const IMAGES_ENDPOINT = 'https://openrouter.ai/api/v1/images';

export interface RedrawResult {
  imagen: string;
  costeUsd: number | null;
  ms: number;
}

/**
 * One flat redraw of the logo. Seedream returns a single image per request, so
 * several versions are several requests, issued in parallel by the page.
 */
export async function redraw(
  key: string,
  image: string,
  prompt: string,
  options: { resolution: string; background: string; seed?: number },
): Promise<RedrawResult> {
  const started = Date.now();
  const response = await fetchSeguro(IMAGES_ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'X-Title': 'Vectorizador de logos (local)',
    },
    body: JSON.stringify({
      model: REDRAW_MODEL,
      prompt,
      n: 1,
      input_references: [{ type: 'image_url', image_url: { url: image } }],
      // Same proportions as the original, so the redraw lines up with it.
      aspect_ratio: 'auto',
      resolution: options.resolution,
      output_format: 'png',
      background: options.background,
      response_format: 'b64_json',
      ...(options.seed !== undefined ? { seed: options.seed } : {}),
    }),
  }, 'redibujar');
  const payload: any = await response.json().catch(() => null);
  if (!response.ok) {
    throw new HttpError(response.status, String(payload?.error?.message ?? response.statusText), true);
  }
  const item = payload?.data?.[0];
  let url: string | null = null;
  if (item?.b64_json) {
    url = `data:${item.media_type ?? 'image/png'};base64,${item.b64_json}`;
  } else if (item?.url) {
    // Fallback if the provider ignored b64_json: inline it so the page does not
    // depend on a link that expires in 24 hours.
    const file = await fetchSeguro(item.url, {}, 'descargar-imagen');
    const bytes = Buffer.from(await file.arrayBuffer());
    url = `data:${file.headers.get('content-type') ?? 'image/png'};base64,${bytes.toString('base64')}`;
  }
  if (!url) throw new HttpError(502, 'El modelo no devolvió ninguna imagen. No se cobra; reintenta.');
  return {
    imagen: url,
    costeUsd: typeof payload?.usage?.cost === 'number' ? payload.usage.cost : null,
    ms: Date.now() - started,
  };
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'La imagen es demasiado grande para analizarla.'));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

function send(response: ServerResponse, status: number, body: unknown) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(body));
}

/** Adds /api/estado, /api/analizar, /api/redibujar and /api/recuperar to both `vite` and `vite preview`. */
export function openRouterPlugin(getKey: () => string | undefined): Plugin {
  const handler = async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const url = request.url?.split('?')[0];
    if (url === '/api/estado' && request.method === 'GET') {
      send(response, 200, { configurado: Boolean(getKey()), modeloPorDefecto: DEFAULT_MODEL });
      return;
    }
    if (url === '/api/recuperar' && request.method === 'GET') {
      const proyecto = new URL(request.url ?? '', 'http://local').searchParams.get('proyecto');
      if (!esProyecto(proyecto)) return send(response, 400, { error: 'Proyecto no válido.' });
      try {
        return send(response, 200, await recuperar(proyecto));
      } catch (error) {
        console.error('[recuperar]', error);
        return send(response, 500, { error: 'No se pudieron leer los datos guardados.' });
      }
    }
    if (url !== '/api/analizar' && url !== '/api/redibujar') return next();
    if (request.method !== 'POST') return send(response, 405, { error: 'Usa POST.' });

    const key = getKey();
    if (!key) {
      return send(response, 500, { error: 'Falta OPENROUTER_API_KEY en web-ui/.env. Añádela y reinicia el servidor.' });
    }
    try {
      const body = JSON.parse(await readBody(request));
      const image = String(body?.imagen ?? '');
      if (!/^data:image\/(png|jpeg|webp|gif);base64,/.test(image)) {
        return send(response, 400, { error: 'La imagen debe llegar como data URL PNG, JPEG, WebP o GIF.' });
      }
      if (url === '/api/redibujar') {
        const prompt = String(body?.prompt ?? '').trim();
        if (!prompt) return send(response, 400, { error: 'Falta la instrucción para el redibujo.' });
        const resolution = ['1K', '1.5K', '2K'].includes(body?.resolucion) ? body.resolucion : '2K';
        const background = body?.fondo === 'transparente' ? 'transparent' : 'opaque';
        const seed = Number.isInteger(body?.semilla) ? body.semilla : undefined;
        const resultado = await redraw(key, image, prompt, { resolution, background, seed });
        let idServidor: string | undefined;
        if (esProyecto(body?.proyecto)) {
          idServidor = nuevoId('redibujo');
          try {
            await guardarEnDisco(body.proyecto, `${idServidor}.png`, Buffer.from(resultado.imagen.split(',')[1] ?? '', 'base64'));
            await guardarEnDisco(
              body.proyecto,
              `${idServidor}.json`,
              JSON.stringify({ costeUsd: resultado.costeUsd, ms: resultado.ms, resolucion: resolution, fondo: background, prompt }, null, 2),
            );
          } catch (error) {
            console.error('[disco] no se pudo guardar el redibujo:', error);
            idServidor = undefined;
          }
        }
        return send(response, 200, { ...resultado, idServidor });
      }
      const model = String(body?.modelo || DEFAULT_MODEL);
      const resultado = await analyze(key, model, image);
      let idServidor: string | undefined;
      if (esProyecto(body?.proyecto)) {
        idServidor = nuevoId('analisis');
        try {
          await guardarEnDisco(body.proyecto, `${idServidor}.json`, JSON.stringify(resultado, null, 2));
        } catch (error) {
          console.error('[disco] no se pudo guardar el análisis:', error);
          idServidor = undefined;
        }
      }
      send(response, 200, { ...resultado, idServidor });
    } catch (error) {
      if (error instanceof HttpError) {
        return send(response, error.status, {
          error: error.upstream ? explain(error.status, error.message) : error.message,
          codigo: error.codigo ?? (error.upstream ? `HTTP_${error.status}` : undefined),
          // 5xx from OpenRouter (generation failed, not billed) and network
          // drops can be retried by hand from the page.
          reintentable: error.reintentable || error.status >= 500 || error.status === 429 || error.status === 408,
        });
      }
      console.error('[api] error inesperado:', error);
      send(response, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  };

  return {
    name: 'openrouter-analysis',
    configureServer(server) {
      server.middlewares.use((req, res, next) => void handler(req, res, next));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => void handler(req, res, next));
    },
  };
}
