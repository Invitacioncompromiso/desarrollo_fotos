// Log of every call to the AI (phase 2d): what was asked, by whom (customer or
// administrator), how long it took, what it cost and how it failed. One row per
// call in the `llamadas` table (db.ts). The first start imports what was paid
// before the log existed.

import { bd } from './db';

export type TipoLlamada = 'analisis' | 'redibujo' | 'prueba';

export interface Evento {
  /** Epoch ms. */
  t: number;
  tipo: TipoLlamada;
  ok: boolean;
  quien: 'cliente' | 'admin';
  modelo?: string;
  ms?: number;
  costeUsd?: number | null;
  /** Error code: MODERACION, TIMEOUT, HTTP_402, UND_ERR_SOCKET… */
  codigo?: string;
  error?: string;
}

/** Local calendar day, so "today" matches the administrator's clock. */
const diaDe = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Never throws: a log that cannot be written must not break the request. */
export async function anotar(e: Evento) {
  try {
    await (await bd()).consulta('insert into llamadas (t, tipo, ok, quien, modelo, ms, coste_usd, codigo, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
      e.t,
      e.tipo,
      e.ok,
      e.quien,
      e.modelo ?? null,
      e.ms != null ? Math.round(e.ms) : null,
      e.costeUsd ?? null,
      e.codigo ?? null,
      e.error ?? null,
    ]);
  } catch (error) {
    console.error('[registro] no se pudo anotar:', error);
  }
}

/** A readable code for an error, with moderation told apart from the rest. */
export function codigoDeError(error: { status?: number; message?: string; codigo?: string; upstream?: boolean }) {
  if (/moderat|content polic|safety/i.test(error.message ?? '')) return 'MODERACION';
  return error.codigo ?? (error.status ? `HTTP_${error.status}` : 'DESCONOCIDO');
}

export interface ResumenRegistro {
  dias: { dia: string; usd: number; analisis: number; redibujos: number; pruebas: number; errores: number }[];
  porModelo: { modelo: string; usd: number; llamadas: number; errores: number }[];
  porCodigo: { codigo: string; veces: number }[];
  errores: Evento[];
  totales: { hoy: number; semana: number; periodo: number; llamadas: number; errores: number; clientes: number };
}

export async function resumenRegistro(numeroDias: number): Promise<ResumenRegistro> {
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const desde = hoy.getTime() - (numeroDias - 1) * 86_400_000;
  const etiquetas = Array.from({ length: numeroDias }, (_, i) => diaDe(desde + i * 86_400_000));
  const filas = await (await bd()).consulta<{
    t: number;
    tipo: TipoLlamada;
    ok: boolean;
    quien: Evento['quien'];
    modelo: string | null;
    ms: number | null;
    coste_usd: number | null;
    codigo: string | null;
    error: string | null;
  }>('select t, tipo, ok, quien, modelo, ms, coste_usd, codigo, error from llamadas where t >= $1 order by t', [desde]);

  const porDia = new Map<string, Evento[]>(etiquetas.map((d) => [d, []]));
  for (const f of filas) {
    porDia.get(diaDe(f.t))?.push({
      t: f.t,
      tipo: f.tipo,
      ok: f.ok,
      quien: f.quien,
      modelo: f.modelo ?? undefined,
      ms: f.ms ?? undefined,
      costeUsd: f.coste_usd,
      codigo: f.codigo ?? undefined,
      error: f.error ?? undefined,
    });
  }

  const modelos = new Map<string, { usd: number; llamadas: number; errores: number }>();
  const codigos = new Map<string, number>();
  const errores: Evento[] = [];
  const totales = { hoy: 0, semana: 0, periodo: 0, llamadas: 0, errores: 0, clientes: 0 };

  const dias = etiquetas.map((dia, i) => {
    const fila = { dia, usd: 0, analisis: 0, redibujos: 0, pruebas: 0, errores: 0 };
    for (const e of porDia.get(dia) ?? []) {
      const usd = e.costeUsd ?? 0;
      fila.usd += usd;
      if (e.tipo === 'analisis') fila.analisis++;
      else if (e.tipo === 'redibujo') fila.redibujos++;
      else fila.pruebas++;
      totales.llamadas++;
      if (e.quien === 'cliente') totales.clientes++;
      if (!e.ok) {
        fila.errores++;
        totales.errores++;
        errores.push(e);
        if (e.codigo) codigos.set(e.codigo, (codigos.get(e.codigo) ?? 0) + 1);
      }
      const m = modelos.get(e.modelo ?? 'desconocido') ?? { usd: 0, llamadas: 0, errores: 0 };
      m.usd += usd;
      m.llamadas++;
      if (!e.ok) m.errores++;
      modelos.set(e.modelo ?? 'desconocido', m);
    }
    totales.periodo += fila.usd;
    if (i >= numeroDias - 7) totales.semana += fila.usd;
    if (i === numeroDias - 1) totales.hoy += fila.usd;
    return fila;
  });

  return {
    dias,
    porModelo: [...modelos].map(([modelo, m]) => ({ modelo, ...m })).sort((a, b) => b.usd - a.usd),
    porCodigo: [...codigos].map(([codigo, veces]) => ({ codigo, veces })).sort((a, b) => b.veces - a.veces),
    errores: errores.sort((a, b) => b.t - a.t).slice(0, 60),
    totales,
  };
}
