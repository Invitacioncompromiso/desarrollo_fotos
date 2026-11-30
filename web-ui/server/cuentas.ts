// Accounts and sessions, in the database (tables usuarios and sesiones, db.ts).
//
// - Passwords: scrypt (built into Node), random salt, compared in constant time.
//   Format: scrypt$N$r$p$saltB64$hashB64 — shared with scripts/crear-admin.mjs.
// - Sessions: a random 32-byte token in an HttpOnly cookie. Only its SHA-256 is
//   stored, so reading the sessions file does not let anyone log in.
// - Login attempts are rate-limited per IP address.

import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import { bd } from './db';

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

export async function hayAdmin(): Promise<boolean> {
  return (await (await bd()).consulta("select 1 from usuarios where rol = 'admin' limit 1")).length > 0;
}

/** Returns the account on success, null otherwise (without saying which part was wrong). */
export async function comprobarCredenciales(email: string, contrasena: string): Promise<UsuarioPublico | null> {
  const [usuario] = await (await bd()).consulta<Usuario>('select id, email, nombre, rol, hash from usuarios where email = $1', [email.trim().toLowerCase()]);
  const valida = await verificarContrasena(contrasena, usuario?.hash ?? HASH_SEÑUELO);
  return usuario && valida ? { id: usuario.id, email: usuario.email, nombre: usuario.nombre, rol: usuario.rol } : null;
}

/** Creates an account, or updates the name, role and password of an existing email. */
export async function guardarUsuario(email: string, nombre: string, rol: Rol, contrasena: string): Promise<UsuarioPublico> {
  const hash = await cifrarContrasena(contrasena);
  const [fila] = await (await bd()).consulta<UsuarioPublico>(
    `insert into usuarios (id, email, nombre, rol, hash, creado) values ($1, $2, $3, $4, $5, $6)
     on conflict (email) do update set nombre = excluded.nombre, rol = excluded.rol, hash = excluded.hash
     returning id, email, nombre, rol`,
    [randomUUID(), email.trim().toLowerCase(), nombre, rol, hash, Date.now()],
  );
  return fila;
}

/** Deletes an account; its sessions go with it (foreign key). */
export async function borrarUsuario(email: string): Promise<boolean> {
  return (await (await bd()).consulta('delete from usuarios where email = $1 returning id', [email.trim().toLowerCase()])).length > 0;
}

// ------------------------------------------------------------------ sessions

const huellaDe = (token: string) => createHash('sha256').update(token).digest('hex');

export async function crearSesion(usuarioId: string, ip: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const ahora = Date.now();
  const b = await bd();
  // Expired sessions are swept on every login.
  await b.consulta('delete from sesiones where expira <= $1', [ahora]);
  await b.consulta('insert into sesiones (huella, usuario_id, creada, expira, ip) values ($1, $2, $3, $4, $5)', [
    huellaDe(token),
    usuarioId,
    ahora,
    ahora + DURACION_SESION_MS,
    ip,
  ]);
  return token;
}

export async function usuarioDeSesion(token: string | undefined): Promise<UsuarioPublico | null> {
  if (!token) return null;
  const [usuario] = await (await bd()).consulta<UsuarioPublico>(
    'select u.id, u.email, u.nombre, u.rol from sesiones s join usuarios u on u.id = s.usuario_id where s.huella = $1 and s.expira > $2',
    [huellaDe(token), Date.now()],
  );
  return usuario ?? null;
}

export async function cerrarSesion(token: string | undefined): Promise<void> {
  if (!token) return;
  await (await bd()).consulta('delete from sesiones where huella = $1', [huellaDe(token)]);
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
