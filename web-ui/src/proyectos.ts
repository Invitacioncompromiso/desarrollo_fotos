// Projects: every uploaded image is a project, saved automatically in the
// browser (IndexedDB, which holds hundreds of MB, unlike localStorage), so
// nothing paid for is lost on a reload and the same image is never paid twice.
//
// Two stores: `meta` is small (for the "Mis proyectos" list) and `datos` holds
// the heavy part (the original file, the analysis, the redraw images).

import type { ResultadoAnalisis } from './analysis';
import type { ResultadoEnderezado } from './Enderezar';
import type { Version } from './redraw';

export interface MetaProyecto {
  /** SHA-256 of the original file's bytes: the same image is the same project. */
  id: string;
  nombre: string;
  creado: number;
  actualizado: number;
  /** Wizard step the user was on. */
  paso: string;
  analizado: boolean;
  redibujos: number;
  gastoUsd: number;
  /** Small JPEG data URL for the list. */
  miniatura: string;
}

export interface DatosProyecto {
  id: string;
  archivo: Blob;
  nombreArchivo: string;
  tipoArchivo: string;
  analisis: ResultadoAnalisis | null;
  enderezada: ResultadoEnderezado | null;
  /** Only finished versions are kept; failed or pending ones are not worth restoring. */
  versiones: Version[];
  elegida: number | null;
}

const DB = 'vectorizador';
const VERSION = 1;

let abierta: Promise<IDBDatabase> | null = null;

function abrir(): Promise<IDBDatabase> {
  abierta ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('datos')) db.createObjectStore('datos', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('No se pudo abrir el almacén de proyectos.'));
  });
  abierta.catch(() => (abierta = null));
  return abierta;
}

function peticion<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function transaccion(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Guardado cancelado (¿sin espacio en disco?).'));
  });
}

export async function guardarProyecto(meta: MetaProyecto, datos: DatosProyecto): Promise<void> {
  const db = await abrir();
  const tx = db.transaction(['meta', 'datos'], 'readwrite');
  tx.objectStore('meta').put(meta);
  tx.objectStore('datos').put(datos);
  await transaccion(tx);
}

export async function leerMeta(id: string): Promise<MetaProyecto | undefined> {
  const db = await abrir();
  return peticion(db.transaction('meta').objectStore('meta').get(id));
}

export async function leerDatos(id: string): Promise<DatosProyecto | undefined> {
  const db = await abrir();
  return peticion(db.transaction('datos').objectStore('datos').get(id));
}

export async function listarProyectos(): Promise<MetaProyecto[]> {
  const db = await abrir();
  const todos: MetaProyecto[] = await peticion(db.transaction('meta').objectStore('meta').getAll());
  return todos.sort((a, b) => b.actualizado - a.actualizado);
}

export async function borrarProyecto(id: string): Promise<void> {
  const db = await abrir();
  const tx = db.transaction(['meta', 'datos'], 'readwrite');
  tx.objectStore('meta').delete(id);
  tx.objectStore('datos').delete(id);
  await transaccion(tx);
}

/** Identity of an image by its content, so renaming the file changes nothing. */
export async function huellaArchivo(archivo: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await archivo.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function crearMiniatura(archivo: Blob, lado = 240): Promise<string> {
  const bitmap = await createImageBitmap(archivo);
  const escala = Math.min(1, lado / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * escala));
  canvas.height = Math.max(1, Math.round(bitmap.height * escala));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.8);
}

/** Results the local server saved to disk for a project (see server/analyze.ts). */
export interface Recuperado {
  analisis: (ResultadoAnalisis & { idServidor: string }) | null;
  redibujos: { idServidor: string; imagen: string; costeUsd: number | null; ms: number }[];
}

/**
 * Ask the local server for paid results it saved to disk. Covers a tab closed
 * or a page reloaded while a request was in flight: the server still received
 * and stored the result.
 */
export async function recuperarDelServidor(proyecto: string): Promise<Recuperado | null> {
  try {
    const r = await fetch(`api/recuperar?proyecto=${proyecto}`);
    if (!r.ok) return null;
    return (await r.json()) as Recuperado;
  } catch {
    return null;
  }
}

export function fechaRelativa(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'hace un momento';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86_400) return `hace ${Math.round(s / 3600)} h`;
  if (s < 7 * 86_400) return `hace ${Math.round(s / 86_400)} días`;
  return new Date(ms).toLocaleDateString();
}
