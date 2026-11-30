// OpenRouter calls used by the developer panel: model catalogues with prices,
// key information and account balance. Catalogues are cached in memory for ten
// minutes, so browsing the panel does not hammer the API.

import { HttpError, type ParametrosImagen, fetchSeguro } from './analyze';

const API = 'https://openrouter.ai/api/v1';
const CACHE_MS = 10 * 60 * 1000;

export interface ModeloAnalisis {
  id: string;
  nombre: string;
  /** USD per million tokens. */
  precioEntrada: number | null;
  precioSalida: number | null;
  contexto: number | null;
}

export interface ModeloRedibujo {
  id: string;
  nombre: string;
  descripcion: string;
  parametros: ParametrosImagen;
}

const cache = new Map<string, { hasta: number; datos: unknown }>();

async function conCache<T>(clave: string, cargar: () => Promise<T>): Promise<T> {
  const guardado = cache.get(clave);
  if (guardado && guardado.hasta > Date.now()) return guardado.datos as T;
  const datos = await cargar();
  cache.set(clave, { hasta: Date.now() + CACHE_MS, datos });
  return datos;
}

async function pedir(ruta: string, clave?: string): Promise<any> {
  const respuesta = await fetchSeguro(
    `${API}${ruta}`,
    { headers: { ...(clave ? { Authorization: `Bearer ${clave}` } : {}), 'X-Title': 'Vectorizador de logos (local)' } },
    `admin${ruta}`,
  );
  const cuerpo: any = await respuesta.json().catch(() => null);
  if (!respuesta.ok) throw new HttpError(respuesta.status, String(cuerpo?.error?.message ?? respuesta.statusText), true);
  return cuerpo;
}

const porMillon = (valor: unknown) => {
  const n = Number(valor);
  return Number.isFinite(n) ? Math.round(n * 1_000_000 * 1000) / 1000 : null;
};

/** Models that read images and answer in text: candidates for the analysis. */
export const modelosAnalisis = () =>
  conCache('analisis', async (): Promise<ModeloAnalisis[]> => {
    const { data } = await pedir('/models');
    return (data as any[])
      .filter((m) => m.architecture?.input_modalities?.includes('image') && m.architecture?.output_modalities?.includes('text'))
      .map((m) => ({
        id: m.id,
        nombre: m.name ?? m.id,
        precioEntrada: porMillon(m.pricing?.prompt),
        precioSalida: porMillon(m.pricing?.completion),
        contexto: m.context_length ?? null,
      }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  });

/** Image models that accept a reference image: candidates for the redraw. */
export const modelosRedibujo = () =>
  conCache('redibujo', async (): Promise<ModeloRedibujo[]> => {
    const cuerpo = await pedir('/images/models');
    const lista: any[] = Array.isArray(cuerpo) ? cuerpo : cuerpo.data;
    return lista
      .filter((m) => m.architecture?.input_modalities?.includes('image') && (m.supported_parameters?.input_references?.max ?? 1) >= 1)
      .map((m) => ({ id: m.id, nombre: m.name ?? m.id, descripcion: m.description ?? '', parametros: m.supported_parameters ?? {} }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
  });

/** Parameters of the redraw model in use, so each request is shaped to it. */
export async function parametrosDe(modelo: string): Promise<ParametrosImagen | null> {
  try {
    return (await modelosRedibujo()).find((m) => m.id === modelo)?.parametros ?? null;
  } catch {
    return null; // Catalogue unreachable: fall back to the documented body.
  }
}

/** Price lines of an image model (per output image, per reference image…). */
export const precioRedibujo = (modelo: string) =>
  conCache(`precio:${modelo}`, async () => {
    const cuerpo = await pedir(`/images/models/${modelo.split('/').map(encodeURIComponent).join('/')}/endpoints`);
    const endpoints: any[] = cuerpo?.data?.endpoints ?? cuerpo?.endpoints ?? [];
    const lineas: { concepto: string; usd: number; variante?: string }[] = [];
    for (const e of endpoints) {
      for (const p of e.pricing ?? []) {
        if (typeof p.cost_usd === 'number') lineas.push({ concepto: p.billable ?? p.unit ?? '', usd: p.cost_usd, variante: p.variant });
      }
    }
    return lineas;
  });

/** Key details: label, spending limit, usage. Works with the key itself. */
export async function infoClave(clave: string) {
  const inicio = Date.now();
  const { data } = await pedir('/key', clave);
  return {
    ms: Date.now() - inicio,
    etiqueta: data?.label ?? null,
    limite: data?.limit ?? null,
    usado: data?.usage ?? null,
    restante: data?.limit_remaining ?? null,
    gratuita: Boolean(data?.is_free_tier),
  };
}

/** Account balance. Needs a management key, not the normal one. */
export async function creditos(claveGestion: string) {
  const { data } = await pedir('/credits', claveGestion);
  const total = Number(data?.total_credits ?? 0);
  const usado = Number(data?.total_usage ?? 0);
  return { total, usado, saldo: Math.round((total - usado) * 100) / 100 };
}
