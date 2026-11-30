// Creates the administrator account, or resets its password.
//
//   On this PC (web-ui folder):  node scripts/crear-admin.mjs
//     (with `npx vite` stopped: the local database can only be open once)
//   On the server (Easypanel → the app → Console):  node scripts/crear-admin.mjs
//
// Asks for email, name and password in the terminal (the password is not
// shown) and stores the account in the database, hashed exactly as
// server/cuentas.ts expects: scrypt$N$r$p$saltB64$hashB64
//   - with DATABASE_URL (environment or .env): that PostgreSQL;
//   - without it: the local PGlite database in datos/_sistema/postgres.

import { existsSync, readFileSync } from 'node:fs';
import { randomBytes, randomUUID, scrypt as scryptCb } from 'node:crypto';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

/** Same definition as in server/db.ts. */
const TABLA_USUARIOS = `create table if not exists usuarios (
  id text primary key, email text not null unique, nombre text not null,
  rol text not null, hash text not null, creado bigint not null)`;

/** DATABASE_URL from the environment, or from web-ui/.env on this PC. */
function urlBaseDeDatos() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return /^DATABASE_URL=(.+)$/m.exec(readFileSync(path.resolve(process.cwd(), '.env'), 'utf8'))?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/** A small { query, end } over PostgreSQL or the local PGlite. */
async function abrirBaseDeDatos() {
  const url = urlBaseDeDatos();
  if (url) {
    const { default: pg } = await import('pg');
    const cliente = new pg.Client({ connectionString: url });
    await cliente.connect();
    return cliente;
  }
  const datos = path.resolve(process.env.VECTORIZADOR_DATOS || path.join(process.cwd(), 'datos'));
  const carpeta = path.join(datos, '_sistema', 'postgres');
  const marca = path.join(carpeta, '.en-uso');
  if (existsSync(marca)) {
    const pid = Number(readFileSync(marca, 'utf8'));
    let vivo = false;
    try {
      process.kill(pid, 0);
      vivo = true;
    } catch {
      // that process has ended
    }
    if (vivo) {
      console.error('\nLa web está abierta (npx vite) y usa la base de datos local.');
      console.error('Ciérrala (Ctrl+C en su ventana), ejecuta este comando y vuelve a abrirla.\n');
      process.exit(1);
    }
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const db = await PGlite.create(carpeta);
  return { query: (sql, params) => db.query(sql, params), end: () => db.close() };
}
async function cifrar(contrasena) {
  const sal = randomBytes(16);
  const [N, r, p] = [16384, 8, 1];
  const hash = await scrypt(contrasena, sal, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${sal.toString('base64')}$${hash.toString('base64')}`;
}

/** Reads a line without echoing it, for passwords. */
function preguntarOculto(pregunta) {
  return new Promise((resolve) => {
    const entrada = process.stdin;
    process.stdout.write(pregunta);
    let valor = '';
    const alTeclear = (tecla) => {
      const texto = tecla.toString('utf8');
      for (const caracter of texto) {
        if (caracter === '\r' || caracter === '\n') {
          entrada.setRawMode(false);
          entrada.pause();
          entrada.off('data', alTeclear);
          process.stdout.write('\n');
          resolve(valor);
          return;
        }
        if (caracter === '\u0003') process.exit(1); // Ctrl+C
        if (caracter === '\u0008' || caracter === '\u007f') valor = valor.slice(0, -1);
        else valor += caracter;
      }
    };
    entrada.setRawMode(true);
    entrada.resume();
    entrada.on('data', alTeclear);
  });
}

async function main() {
  if (!process.stdin.isTTY) {
    console.error('Ejecuta este comando en una terminal interactiva.');
    process.exit(1);
  }
  console.log('\nCuenta de administrador del Vectorizador\n');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const email = (await rl.question('Correo: ')).trim().toLowerCase();
  const nombre = (await rl.question('Nombre: ')).trim() || 'Administrador';
  rl.close();

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    console.error('Ese correo no parece válido.');
    process.exit(1);
  }

  const contrasena = await preguntarOculto('Contraseña (mín. 10 caracteres): ');
  if (contrasena.length < 10) {
    console.error('La contraseña debe tener al menos 10 caracteres.');
    process.exit(1);
  }
  if ((await preguntarOculto('Repite la contraseña: ')) !== contrasena) {
    console.error('Las contraseñas no coinciden.');
    process.exit(1);
  }

  const hash = await cifrar(contrasena);
  const bd = await abrirBaseDeDatos();
  try {
    await bd.query(TABLA_USUARIOS);
    const { rows } = await bd.query(
      `insert into usuarios (id, email, nombre, rol, hash, creado) values ($1, $2, $3, 'admin', $4, $5)
       on conflict (email) do update set nombre = excluded.nombre, rol = 'admin', hash = excluded.hash
       returning (xmax = 0) as nuevo`,
      [randomUUID(), email, nombre, hash, Date.now()],
    );
    console.log(rows[0]?.nuevo ? `\nAdministrador creado: ${email}.` : `\nContraseña actualizada para ${email}.`);
  } finally {
    await bd.end();
  }
  console.log('Ya puedes entrar en la web: menú de usuario → Panel de desarrollador.\n');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
