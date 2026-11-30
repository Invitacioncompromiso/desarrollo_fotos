// Log of every call to the AI (phase 2d): what was asked, by whom (customer or
// administrator), how long it took, what it cost and how it failed. One JSON
// line per call in datos/_sistema/registro/AAAA-MM-DD.jsonl: append-only, so a
// busy day never rewrites a big file, and old days can simply be deleted.

import { appendFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { RAIZ_DATOS, REDRAW_MODEL } from './analyze';
import { CARPETA_SISTEMA } from './almacen';

const CARPETA = path.join(CARPETA_SISTEMA, 'registro');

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
export async function anotar(evento: Evento) {
  try {
    await mkdir(CARPETA, { recursive: true });
    await appendFile(path.join(CARPETA, `${diaDe(evento.t)}.jsonl`), `${JSON.stringify(evento)}\n`, 'utf8');
  } catch (error) {
    console.error('[registro] no se pudo anotar:', error);
  }
}

/** A readable code for an error, with moderation told apart from the rest. */
export function codigoDeError(error: { status?: number; message?: string; codigo?: string; upstream?: boolean }) {
  if (/moderat|content polic|safety/i.test(error.message ?? '')) return 'MODERACION';
  return error.codigo ?? (error.status ? `HTTP_${error.status}` : 'DESCONOCIDO');
}

async function leerDia(dia: string): Promise<Evento[]> {
  try {
    const texto = await readFile(path.join(CARPETA, `${dia}.jsonl`), 'utf8');
    return texto
      .split('\n')
      .filter(Boolean)
      .flatMap((linea) => {
        try {
          return [JSON.parse(linea) as Evento];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/**
 * The first time, the log starts from what was paid before it existed: the
 * disk copies the server keeps of every analysis and redraw (their file names
 * carry the time).
 */
async function importarHistorico() {
  // A marker file, not the folder: a call may be logged before the first summary.
  const marca = path.join(CARPETA, '.historico-importado');
  try {
    await readFile(marca);
    return; // done before
  } catch {
    // not yet
  }
  await mkdir(CARPETA, { recursive: true });
  await writeFile(marca, new Date().toISOString(), 'utf8');
  let proyectos: string[] = [];
  try {
    proyectos = (await readdir(RAIZ_DATOS)).filter((n) => /^[0-9a-f]{64}$/.test(n));
  } catch {
    return;
  }
  const eventos: Evento[] = [];
  for (const proyecto of proyectos) {
    for (const archivo of await readdir(path.join(RAIZ_DATOS, proyecto)).catch(() => [] as string[])) {
      const m = /^(analisis|redibujo)-(\d+)-\w+\.json$/.exec(archivo);
      if (!m) continue;
      try {
        const datos = JSON.parse(await readFile(path.join(RAIZ_DATOS, proyecto, archivo), 'utf8'));
        eventos.push({
          t: Number(m[2]),
          tipo: m[1] as TipoLlamada,
          ok: true,
          quien: 'cliente',
          // Redraws saved before the model was recorded all used the original one.
          modelo: typeof datos.modelo === 'string' ? datos.modelo : m[1] === 'redibujo' ? REDRAW_MODEL : undefined,
          ms: typeof datos.ms === 'number' ? datos.ms : undefined,
          costeUsd: typeof datos.costeUsd === 'number' ? datos.costeUsd : null,
        });
      } catch {
        // unreadable copy: skipped
      }
    }
  }
  for (const evento of eventos.sort((a, b) => a.t - b.t)) await anotar(evento);
}

export interface ResumenRegistro {
  dias: { dia: string; usd: number; analisis: number; redibujos: number; pruebas: number; errores: number }[];
  porModelo: { modelo: string; usd: number; llamadas: number; errores: number }[];
  porCodigo: { codigo: string; veces: number }[];
  errores: Evento[];
  totales: { hoy: number; semana: number; periodo: number; llamadas: number; errores: number; clientes: number };
}

export async function resumenRegistro(numeroDias: number): Promise<ResumenRegistro> {
  await importarHistorico();
  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);
  const etiquetas = Array.from({ length: numeroDias }, (_, i) => diaDe(hoy.getTime() - (numeroDias - 1 - i) * 86_400_000));
  const porDia = await Promise.all(etiquetas.map(leerDia));

  const modelos = new Map<string, { usd: number; llamadas: number; errores: number }>();
  const codigos = new Map<string, number>();
  const errores: Evento[] = [];
  const totales = { hoy: 0, semana: 0, periodo: 0, llamadas: 0, errores: 0, clientes: 0 };

  const dias = etiquetas.map((dia, i) => {
    const fila = { dia, usd: 0, analisis: 0, redibujos: 0, pruebas: 0, errores: 0 };
    for (const e of porDia[i]) {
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
