// System configuration edited from the developer panel: the AI provider's keys
// (encrypted) and the models in use, in the database (almacen.ts, db.ts).
//
// Keys are encrypted with AES-256-GCM using a master key from web-ui/.env
// (VECTORIZADOR_CLAVE_MAESTRA). If it is missing it is generated once and
// appended to .env, so the encrypted file alone is useless to whoever reads it.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { appendFile, readFile } from 'node:fs/promises';

import { DEFAULT_MODEL, REDRAW_MODEL } from './analyze';
import { actualizarJson, leerJson } from './almacen';
import { bd } from './db';

interface Cifrado {
  iv: string;
  tag: string;
  datos: string;
}

interface ClaveGuardada extends Cifrado {
  /** Last 4 characters, to recognise the key without decrypting it. */
  fin: string;
  fecha: number;
  por: string;
}

export interface Configuracion {
  claveIA?: ClaveGuardada;
  /** Optional OpenRouter management key: only needed to read the account balance. */
  claveGestion?: ClaveGuardada;
  modelos: { analisis: string; redibujo: string };
}

const POR_DEFECTO: Configuracion = { modelos: { analisis: DEFAULT_MODEL, redibujo: REDRAW_MODEL } };

export const leerConfig = async (): Promise<Configuracion> => {
  const guardada = await leerJson<Partial<Configuracion>>('config', {});
  return { ...POR_DEFECTO, ...guardada, modelos: { ...POR_DEFECTO.modelos, ...guardada.modelos } };
};

// ------------------------------------------------------------------ encryption

export interface OpcionesClaves {
  /** Read from .env (or the server's environment) on each call. */
  claveMaestra: () => string | undefined;
  /**
   * .env file, where a missing master key is appended (this PC). Null on a
   * server: there the key must come from its environment variables, because a
   * generated one would be lost with the container and every saved key with it.
   */
  rutaEnv: string | null;
}

const NOMBRE_MAESTRA = 'VECTORIZADOR_CLAVE_MAESTRA';
let maestraGenerada: string | null = null;

async function obtenerMaestra({ claveMaestra, rutaEnv }: OpcionesClaves): Promise<Buffer> {
  const existente = claveMaestra() ?? maestraGenerada;
  if (existente) return Buffer.from(existente, 'base64');
  if (!rutaEnv) {
    throw new Error(`Falta la variable de entorno ${NOMBRE_MAESTRA} en el servidor (en Easypanel: servicio de la app → Environment). Sin ella no se pueden guardar claves cifradas.`);
  }
  // First use: create it and keep it in .env (git-ignored).
  const nueva = randomBytes(32).toString('base64');
  const actual = await readFile(rutaEnv, 'utf8').catch(() => '');
  const salto = actual && !actual.endsWith('\n') ? '\n' : '';
  await appendFile(rutaEnv, `${salto}# Cifra las claves guardadas desde el panel. No la compartas ni la pierdas.\n${NOMBRE_MAESTRA}=${nueva}\n`, 'utf8');
  maestraGenerada = nueva;
  console.log(`[config] generada ${NOMBRE_MAESTRA} en ${rutaEnv}`);
  return Buffer.from(nueva, 'base64');
}

function cifrar(texto: string, maestra: Buffer): Cifrado {
  const iv = randomBytes(12);
  const cifrador = createCipheriv('aes-256-gcm', maestra, iv);
  const datos = Buffer.concat([cifrador.update(texto, 'utf8'), cifrador.final()]);
  return { iv: iv.toString('base64'), tag: cifrador.getAuthTag().toString('base64'), datos: datos.toString('base64') };
}

function descifrar(c: Cifrado, maestra: Buffer): string {
  const descifrador = createDecipheriv('aes-256-gcm', maestra, Buffer.from(c.iv, 'base64'));
  descifrador.setAuthTag(Buffer.from(c.tag, 'base64'));
  return Buffer.concat([descifrador.update(Buffer.from(c.datos, 'base64')), descifrador.final()]).toString('utf8');
}

// ------------------------------------------------------------------ keys

export type CampoClave = 'claveIA' | 'claveGestion';

export async function guardarClave(campo: CampoClave, clave: string, por: string, opciones: OpcionesClaves) {
  const maestra = await obtenerMaestra(opciones);
  const guardada: ClaveGuardada = { ...cifrar(clave, maestra), fin: clave.slice(-4), fecha: Date.now(), por };
  await actualizarJson<Partial<Configuracion>>('config', {}, (c) => ({ ...c, [campo]: guardada }));
  await registrarCambio(por, campo === 'claveIA' ? 'Cambió la clave de la IA' : 'Cambió la clave de gestión', `…${guardada.fin}`);
}

export async function quitarClave(campo: CampoClave, por: string) {
  await actualizarJson<Partial<Configuracion>>('config', {}, (c) => {
    const copia = { ...c };
    delete copia[campo];
    return copia;
  });
  await registrarCambio(por, campo === 'claveIA' ? 'Quitó la clave de la IA del panel' : 'Quitó la clave de gestión', '');
}

/** The stored key, decrypted; null when none is stored or it cannot be decrypted. */
export async function leerClave(campo: CampoClave, opciones: OpcionesClaves): Promise<string | null> {
  const guardada = (await leerConfig())[campo];
  if (!guardada) return null;
  try {
    return descifrar(guardada, await obtenerMaestra(opciones));
  } catch {
    console.error(`[config] no se pudo descifrar ${campo}: ¿cambió ${NOMBRE_MAESTRA}?`);
    return null;
  }
}

/** The key the AI calls use: the panel's if set, otherwise .env's. */
export async function claveIAEfectiva(opciones: OpcionesClaves & { claveEnv: () => string | undefined }) {
  const delPanel = await leerClave('claveIA', opciones);
  if (delPanel) return { clave: delPanel, origen: 'panel' as const };
  const delEnv = opciones.claveEnv();
  return delEnv ? { clave: delEnv, origen: 'env' as const } : { clave: null, origen: null };
}

// ------------------------------------------------------------------ models

export async function guardarModelos(modelos: { analisis: string; redibujo: string }, por: string) {
  const antes = (await leerConfig()).modelos;
  await actualizarJson<Partial<Configuracion>>('config', {}, (c) => ({ ...c, modelos }));
  const cambios = [
    antes.analisis !== modelos.analisis ? `análisis: ${antes.analisis} → ${modelos.analisis}` : '',
    antes.redibujo !== modelos.redibujo ? `redibujo: ${antes.redibujo} → ${modelos.redibujo}` : '',
  ].filter(Boolean);
  if (cambios.length) await registrarCambio(por, 'Cambió los modelos', cambios.join(' · '));
}

// ------------------------------------------------------------------ audit log

export interface Cambio {
  fecha: number;
  por: string;
  accion: string;
  detalle: string;
}

export async function registrarCambio(por: string, accion: string, detalle: string) {
  await (await bd()).consulta('insert into cambios (fecha, por, accion, detalle) values ($1, $2, $3, $4)', [Date.now(), por, accion, detalle]);
}

/** The most recent changes first. */
export const leerCambios = async (limite = 300) =>
  (await bd()).consulta<Cambio>('select fecha, por, accion, detalle from cambios order by id desc limit $1', [limite]);
