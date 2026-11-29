// Creates the administrator account, or resets its password.
//
//   npm run crear-admin        (from the web-ui folder)
//
// Asks for email, name and password in the terminal (the password is not
// shown), then stores the account in datos/_sistema/usuarios.json with the
// password hashed exactly as server/cuentas.ts expects:
//   scrypt$N$r$p$saltB64$hashB64

import { randomBytes, randomUUID, scrypt as scryptCb } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const CARPETA = path.resolve(process.cwd(), 'datos', '_sistema');
const ARCHIVO = path.join(CARPETA, 'usuarios.json');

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

  let datos = { usuarios: [] };
  try {
    datos = JSON.parse(await readFile(ARCHIVO, 'utf8'));
  } catch {
    // First account.
  }

  const hash = await cifrar(contrasena);
  const existente = datos.usuarios.find((u) => u.email === email);
  if (existente) {
    Object.assign(existente, { nombre, rol: 'admin', hash });
    console.log(`\nContraseña actualizada para ${email}.`);
  } else {
    datos.usuarios.push({ id: randomUUID(), email, nombre, rol: 'admin', hash, creado: Date.now() });
    console.log(`\nAdministrador creado: ${email}.`);
  }

  await mkdir(CARPETA, { recursive: true });
  const temporal = `${ARCHIVO}.${process.pid}.tmp`;
  await writeFile(temporal, JSON.stringify(datos, null, 2), 'utf8');
  await rename(temporal, ARCHIVO);
  console.log('Ya puedes entrar en la web: menú de usuario → Panel de desarrollador.\n');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
