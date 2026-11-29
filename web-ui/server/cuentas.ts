// Accounts and sessions, stored locally (see almacen.ts).
//
// - Passwords: scrypt (built into Node), random salt, compared in constant time.
//   Format: scrypt$N$r$p$saltB64$hashB64 — shared with scripts/crear-admin.mjs.
// - Sessions: a random 32-byte token in an HttpOnly cookie. Only its SHA-256 is
//   stored, so reading the sessions file does not let anyone log in.
// - Login attempts are rate-limited per IP address.

import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import { actualizarJson, leerJson } from './almacen';

const scrypt = promisify(scryptCb) as (clave: string, sal: Buffer, largo: number, opciones: { N: number; r: number; p: number }) => Promise<Buffer>;

export type Rol = 'admin' | 'usuario';

export interface Usuario {
  id: string;
  email: string;
  nombre: string;
  rol: Rol;
  hash: string;
  creado: number;
}

/** What the browser may know about an account (never the hash). */
export interface UsuarioPublico {
  id: string;
  email: string;
  nombre: string;
  rol: Rol;
}

interface Sesion {
  /** SHA-256 of the cookie token. */
  huella: string;
  usuarioId: string;
  creada: number;
  expira: number;
  ip: string;
}

export const DURACION_SESION_MS = 7 * 24 * 60 * 60 * 1000;
export const COOKIE_SESION = 'vz_sesion';

// ------------------------------------------------------------------ passwords

export async function cifrarContrasena(contrasena: string): Promise<string> {
  const sal = randomBytes(16);
  const [N, r, p] = [16384, 8, 1];
  const hash = await scrypt(contrasena, sal, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${sal.toString('base64')}$${hash.toString('base64')}`;
}

export async function verificarContrasena(contrasena: string, guardado: string): Promise<boolean> {
  const [alg, N, r, p, sal, hash] = guardado.split('$');
  if (alg !== 'scrypt' || !sal || !hash) return false;
  const esperado = Buffer.from(hash, 'base64');
  const calculado = await scrypt(contrasena, Buffer.from(sal, 'base64'), esperado.length, { N: Number(N), r: Number(r), p: Number(p) });
  return calculado.length === esperado.length && timingSafeEqual(calculado, esperado);
}

/** Spent on unknown emails, so a wrong email takes as long as a wrong password. */
const HASH_SEÑUELO = 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$' + Buffer.alloc(64).toString('base64');

// ------------------------------------------------------------------ users

const publico = ({ id, email, nombre, rol }: Usuario): UsuarioPublico => ({ id, email, nombre, rol });

async function usuarios(): Promise<Usuario[]> {
  return (await leerJson<{ usuarios: Usuario[] }>('usuarios', { usuarios: [] })).usuarios;
}

export async function hayAdmin(): Promise<boolean> {
  return (await usuarios()).some((u) => u.rol === 'admin');
}

/** Returns the account on success, null otherwise (without saying which part was wrong). */
export async function comprobarCredenciales(email: string, contrasena: string): Promise<UsuarioPublico | null> {
  const usuario = (await usuarios()).find((u) => u.email === email.trim().toLowerCase());
  const valida = await verificarContrasena(contrasena, usuario?.hash ?? HASH_SEÑUELO);
  return usuario && valida ? publico(usuario) : null;
}

// ------------------------------------------------------------------ sessions

const huellaDe = (token: string) => createHash('sha256').update(token).digest('hex');

export async function crearSesion(usuarioId: string, ip: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const ahora = Date.now();
  await actualizarJson<{ sesiones: Sesion[] }>('sesiones', { sesiones: [] }, ({ sesiones }) => ({
    sesiones: [
      // Expired sessions are swept on every login.
      ...sesiones.filter((s) => s.expira > ahora),
      { huella: huellaDe(token), usuarioId, creada: ahora, expira: ahora + DURACION_SESION_MS, ip },
    ],
  }));
  return token;
}

export async function usuarioDeSesion(token: string | undefined): Promise<UsuarioPublico | null> {
  if (!token) return null;
  const huella = huellaDe(token);
  const { sesiones } = await leerJson<{ sesiones: Sesion[] }>('sesiones', { sesiones: [] });
  const sesion = sesiones.find((s) => s.huella === huella && s.expira > Date.now());
  if (!sesion) return null;
  const usuario = (await usuarios()).find((u) => u.id === sesion.usuarioId);
  return usuario ? publico(usuario) : null;
}

export async function cerrarSesion(token: string | undefined): Promise<void> {
  if (!token) return;
  const huella = huellaDe(token);
  await actualizarJson<{ sesiones: Sesion[] }>('sesiones', { sesiones: [] }, ({ sesiones }) => ({
    sesiones: sesiones.filter((s) => s.huella !== huella),
  }));
}

// ------------------------------------------------------------------ rate limit

const MAX_FALLOS = 5;
const BLOQUEO_MS = 15 * 60 * 1000;
const intentos = new Map<string, { fallos: number; hasta: number }>();

/** Minutes left on a lockout for this IP, or 0 when it may try. */
export function minutosBloqueado(ip: string): number {
  const registro = intentos.get(ip);
  if (!registro || registro.fallos < MAX_FALLOS || registro.hasta <= Date.now()) return 0;
  return Math.ceil((registro.hasta - Date.now()) / 60_000);
}

/** Counts a failed login; failures older than the window are forgotten. */
export function anotarFallo(ip: string) {
  const ahora = Date.now();
  const registro = intentos.get(ip);
  const fallos = registro && registro.hasta > ahora ? registro.fallos + 1 : 1;
  intentos.set(ip, { fallos, hasta: ahora + BLOQUEO_MS });
}

export function limpiarFallos(ip: string) {
  intentos.delete(ip);
}
