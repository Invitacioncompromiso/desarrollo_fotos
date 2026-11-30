// The database: PostgreSQL.
//
// - With DATABASE_URL (the server, e.g. Easypanel's Postgres service): a
//   connection pool through `pg`.
// - Without it (this PC, `npx vite`): PGlite, the same PostgreSQL compiled to
//   WebAssembly, stored in datos/_sistema/postgres. Nothing to install.
//
// Both speak the same SQL, so every query is written once. The tables are
// created on start, and the first time the JSON files that held the data before
// (datos/_sistema/*.json) are imported once.

import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { RAIZ_DATOS, REDRAW_MODEL } from './analyze';

export type Fila = Record<string, unknown>;

export interface Bd {
  consulta<T = Fila>(sql: string, parametros?: unknown[]): Promise<T[]>;
  /** Runs `trabajo` in one transaction: all or nothing. */
  transaccion<R>(trabajo: (tx: Bd) => Promise<R>): Promise<R>;
  /** Several statements without parameters (the schema). */
  ejecutar(sql: string): Promise<void>;
  tipo: 'postgres' | 'pglite';
}

export const CARPETA_SISTEMA = path.join(RAIZ_DATOS, '_sistema');

const ESQUEMA = `
create table if not exists usuarios (
  id text primary key,
  email text not null unique,
  nombre text not null,
  rol text not null,
  hash text not null,
  creado bigint not null
);
create table if not exists sesiones (
  huella text primary key,
  usuario_id text not null references usuarios(id) on delete cascade,
  creada bigint not null,
  expira bigint not null,
  ip text
);
create index if not exists sesiones_expira on sesiones (expira);
create table if not exists ajustes (
  clave text primary key,
  datos jsonb not null,
  actualizado bigint not null
);
create table if not exists cambios (
  id bigserial primary key,
  fecha bigint not null,
  por text not null,
  accion text not null,
  detalle text not null default ''
);
create table if not exists prompt_versiones (
  prompt text not null,
  n integer not null,
  texto text not null,
  fecha bigint not null,
  por text not null,
  nota text not null default '',
  primary key (prompt, n)
);
create table if not exists prompt_publicado (
  prompt text primary key,
  n integer not null
);
create table if not exists llamadas (
  id bigserial primary key,
  t bigint not null,
  tipo text not null,
  ok boolean not null,
  quien text not null,
  modelo text,
  ms integer,
  coste_usd double precision,
  codigo text,
  error text
);
create index if not exists llamadas_t on llamadas (t);
create table if not exists migraciones (
  nombre text primary key,
  fecha bigint not null
);
`;

// ------------------------------------------------------------------ drivers

async function conPostgres(url: string): Promise<Bd> {
  const { default: pg } = await import('pg');
  // bigint (int8) as a JS number: our bigints are epoch milliseconds and ids.
  pg.types.setTypeParser(20, (v: string) => Number(v));
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  const sobre = (cliente: { query: (sql: string, p?: unknown[]) => Promise<{ rows: unknown[] }> }): Pick<Bd, 'consulta'> => ({
    consulta: async <T,>(sql: string, parametros: unknown[] = []) => (await cliente.query(sql, parametros)).rows as T[],
  });
  const bd: Bd = {
    tipo: 'postgres',
    ...sobre(pool),
    ejecutar: async (sql: string) => {
      await pool.query(sql);
    },
    async transaccion(trabajo) {
      const cliente = await pool.connect();
      try {
        await cliente.query('begin');
        const tx = { tipo: 'postgres', ...sobre(cliente), transaccion: (t: (x: Bd) => Promise<unknown>) => t(tx), ejecutar: async (sql: string) => void (await cliente.query(sql)) } as Bd;
        const r = await trabajo(tx);
        await cliente.query('commit');
        return r;
      } catch (error) {
        await cliente.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        cliente.release();
      }
    },
  } as Bd;
  return bd;
}

async function conPglite(carpeta: string): Promise<Bd> {
  const { PGlite } = await import('@electric-sql/pglite');
  await mkdir(carpeta, { recursive: true });
  const db = await PGlite.create(carpeta);
  // Lets scripts/crear-admin.mjs refuse to open it while this server runs.
  await writeFile(path.join(carpeta, '.en-uso'), String(process.pid), 'utf8');
  type Consultable = { query: <T>(sql: string, p?: unknown[]) => Promise<{ rows: T[] }> };
  const sobre = (c: Consultable) => ({
    consulta: async <T,>(sql: string, parametros: unknown[] = []) => normalizarFilas((await c.query<T>(sql, parametros)).rows),
  });
  const bd = {
    tipo: 'pglite' as const,
    ...sobre(db as unknown as Consultable),
    ejecutar: async (sql: string) => void (await db.exec(sql)),
    transaccion: <R,>(trabajo: (tx: Bd) => Promise<R>) =>
      db.transaction(async (t) => {
        const tx = { tipo: 'pglite' as const, ...sobre(t as unknown as Consultable), transaccion: (x: (tx: Bd) => Promise<R>) => x(tx as Bd), ejecutar: async (sql: string) => void (await t.exec(sql)) } as Bd;
        return trabajo(tx);
      }) as Promise<R>,
  };
  return bd as Bd;
}

/** PGlite returns int8 as BigInt: our int8 are epoch ms and ids, safe as numbers. */
function normalizarFilas<T>(filas: T[]): T[] {
  for (const fila of filas as Record<string, unknown>[]) {
    for (const k in fila) if (typeof fila[k] === 'bigint') fila[k] = Number(fila[k]);
  }
  return filas;
}

// ------------------------------------------------------------------ the shared instance

// Kept on globalThis: Vite reloads this module when its config changes, and a
// second PGlite on the same folder in one process would corrupt it.
const GLOBAL = globalThis as unknown as { __bdVectorizador?: Promise<Bd> };

export function bd(): Promise<Bd> {
  GLOBAL.__bdVectorizador ??= (async () => {
    const url = process.env.DATABASE_URL;
    const base = url ? await conPostgres(url) : await conPglite(path.join(CARPETA_SISTEMA, 'postgres'));
    await base.ejecutar(ESQUEMA);
    await importarJson(base);
    console.log(`[bd] ${base.tipo === 'postgres' ? 'PostgreSQL (DATABASE_URL)' : `PGlite en ${path.join(CARPETA_SISTEMA, 'postgres')}`}`);
    return base;
  })().catch((error) => {
    GLOBAL.__bdVectorizador = undefined;
    console.error('[bd] no se pudo abrir la base de datos:', error);
    throw error;
  });
  return GLOBAL.__bdVectorizador;
}

// ------------------------------------------------------------------ one-time import of the JSON files

async function leerArchivo<T>(nombre: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path.join(CARPETA_SISTEMA, nombre), 'utf8')) as T;
  } catch {
    return null;
  }
}

async function importarJson(b: Bd) {
  const MIGRACION = 'importar-json-v1';
  if ((await b.consulta('select 1 from migraciones where nombre = $1', [MIGRACION])).length) return;

  await b.transaccion(async (tx) => {
    const usuarios = await leerArchivo<{ usuarios: { id: string; email: string; nombre: string; rol: string; hash: string; creado: number }[] }>('usuarios.json');
    for (const u of usuarios?.usuarios ?? []) {
      await tx.consulta('insert into usuarios (id, email, nombre, rol, hash, creado) values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [u.id, u.email, u.nombre, u.rol, u.hash, u.creado]);
    }
    const sesiones = await leerArchivo<{ sesiones: { huella: string; usuarioId: string; creada: number; expira: number; ip: string }[] }>('sesiones.json');
    for (const s of sesiones?.sesiones ?? []) {
      if (s.expira <= Date.now()) continue;
      await tx.consulta(
        'insert into sesiones (huella, usuario_id, creada, expira, ip) select $1,$2,$3,$4,$5 where exists (select 1 from usuarios where id = $2) on conflict do nothing',
        [s.huella, s.usuarioId, s.creada, s.expira, s.ip],
      );
    }
    for (const clave of ['config', 'valores', 'apariencia']) {
      const datos = await leerArchivo<unknown>(`${clave}.json`);
      if (datos) await tx.consulta('insert into ajustes (clave, datos, actualizado) values ($1, $2, $3) on conflict do nothing', [clave, JSON.stringify(datos), Date.now()]);
    }
    const auditoria = await leerArchivo<{ cambios: { fecha: number; por: string; accion: string; detalle: string }[] }>('auditoria.json');
    for (const c of [...(auditoria?.cambios ?? [])].reverse()) {
      await tx.consulta('insert into cambios (fecha, por, accion, detalle) values ($1,$2,$3,$4)', [c.fecha, c.por, c.accion, c.detalle ?? '']);
    }
    const prompts = await leerArchivo<Record<string, { versiones: { n: number; texto: string; fecha: number; por: string; nota: string }[]; publicada: number }>>('prompts.json');
    for (const [id, entrada] of Object.entries(prompts ?? {})) {
      for (const v of entrada.versiones) {
        await tx.consulta('insert into prompt_versiones (prompt, n, texto, fecha, por, nota) values ($1,$2,$3,$4,$5,$6) on conflict do nothing', [id, v.n, v.texto, v.fecha, v.por, v.nota ?? '']);
      }
      if (entrada.publicada) await tx.consulta('insert into prompt_publicado (prompt, n) values ($1,$2) on conflict do nothing', [id, entrada.publicada]);
    }
    await importarLlamadas(tx);
    await tx.consulta('insert into migraciones (nombre, fecha) values ($1, $2)', [MIGRACION, Date.now()]);
  });
}

/** The AI call log: from the daily JSONL files, or else from the paid results kept on disk. */
async function importarLlamadas(tx: Bd) {
  const insertar = (e: { t: number; tipo: string; ok: boolean; quien: string; modelo?: string; ms?: number; costeUsd?: number | null; codigo?: string; error?: string }) =>
    tx.consulta('insert into llamadas (t, tipo, ok, quien, modelo, ms, coste_usd, codigo, error) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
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

  const carpetaRegistro = path.join(CARPETA_SISTEMA, 'registro');
  if (existsSync(carpetaRegistro)) {
    for (const archivo of (await readdir(carpetaRegistro)).filter((n) => n.endsWith('.jsonl'))) {
      for (const linea of (await readFile(path.join(carpetaRegistro, archivo), 'utf8')).split('\n')) {
        try {
          if (linea.trim()) await insertar(JSON.parse(linea));
        } catch {
          // a damaged line is skipped
        }
      }
    }
    return;
  }
  // No log yet: start it from the disk copies (file names carry the time).
  let proyectos: string[] = [];
  try {
    proyectos = (await readdir(RAIZ_DATOS)).filter((n) => /^[0-9a-f]{64}$/.test(n));
  } catch {
    return;
  }
  for (const proyecto of proyectos) {
    for (const archivo of await readdir(path.join(RAIZ_DATOS, proyecto)).catch(() => [] as string[])) {
      const m = /^(analisis|redibujo)-(\d+)-\w+\.json$/.exec(archivo);
      if (!m) continue;
      try {
        const datos = JSON.parse(await readFile(path.join(RAIZ_DATOS, proyecto, archivo), 'utf8'));
        await insertar({
          t: Number(m[2]),
          tipo: m[1],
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
}
