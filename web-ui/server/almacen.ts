// Single settings documents (provider keys and models, default values, brand),
// each stored as one JSON value in the `ajustes` table of the database (db.ts).
// Lists that grow (users, sessions, changes, prompt versions, AI calls) have
// tables of their own in their modules.

import { bd } from './db';

export async function leerJson<T>(nombre: string, porDefecto: T): Promise<T> {
  const filas = await (await bd()).consulta<{ datos: T }>('select datos from ajustes where clave = $1', [nombre]);
  return filas[0]?.datos ?? porDefecto;
}

export async function escribirJson(nombre: string, datos: unknown): Promise<void> {
  await (await bd()).consulta(
    'insert into ajustes (clave, datos, actualizado) values ($1, $2::jsonb, $3) on conflict (clave) do update set datos = excluded.datos, actualizado = excluded.actualizado',
    [nombre, JSON.stringify(datos), Date.now()],
  );
}

/**
 * Read-modify-write in one transaction, with the row locked: two changes at
 * once (two admins saving) are applied one after the other.
 */
export async function actualizarJson<T>(nombre: string, porDefecto: T, cambio: (actual: T) => T | Promise<T>): Promise<T> {
  return (await bd()).transaccion(async (tx) => {
    const filas = await tx.consulta<{ datos: T }>('select datos from ajustes where clave = $1 for update', [nombre]);
    const nuevo = await cambio(filas[0]?.datos ?? porDefecto);
    await tx.consulta(
      'insert into ajustes (clave, datos, actualizado) values ($1, $2::jsonb, $3) on conflict (clave) do update set datos = excluded.datos, actualizado = excluded.actualizado',
      [nombre, JSON.stringify(nuevo), Date.now()],
    );
    return nuevo;
  });
}
