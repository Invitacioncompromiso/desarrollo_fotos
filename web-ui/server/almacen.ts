// Local storage for the server, in JSON files under web-ui/datos/_sistema/.
//
// There is deliberately no database yet: everything runs on this PC. Every
// read and write goes through this module, so moving to a real database later
// means replacing this file and nothing that calls it.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { RAIZ_DATOS } from './analyze';

/** `_sistema` cannot collide with project folders, which are 64 hex characters. */
export const CARPETA_SISTEMA = path.join(RAIZ_DATOS, '_sistema');

const rutaDe = (nombre: string) => path.join(CARPETA_SISTEMA, `${nombre}.json`);

/** Writes to the same file are queued, so two requests never interleave. */
const colas = new Map<string, Promise<unknown>>();

export async function leerJson<T>(nombre: string, porDefecto: T): Promise<T> {
  try {
    return JSON.parse(await readFile(rutaDe(nombre), 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return porDefecto;
    throw error;
  }
}

/**
 * Atomic write: the data goes to a temporary file that is then renamed over
 * the real one, so a crash mid-write never leaves a half-written file.
 */
export async function escribirJson(nombre: string, datos: unknown): Promise<void> {
  await mkdir(CARPETA_SISTEMA, { recursive: true });
  const destino = rutaDe(nombre);
  const temporal = `${destino}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporal, JSON.stringify(datos, null, 2), 'utf8');
  await rename(temporal, destino);
}

/**
 * Read-modify-write under the file's queue: concurrent updates (two logins at
 * once, say) are applied one after the other instead of overwriting each other.
 */
export function actualizarJson<T>(nombre: string, porDefecto: T, cambio: (actual: T) => T | Promise<T>): Promise<T> {
  const anterior = colas.get(nombre) ?? Promise.resolve();
  const siguiente = anterior
    .catch(() => undefined)
    .then(async () => {
      const nuevo = await cambio(await leerJson(nombre, porDefecto));
      await escribirJson(nombre, nuevo);
      return nuevo;
    });
  colas.set(nombre, siguiente);
  return siguiente;
}
