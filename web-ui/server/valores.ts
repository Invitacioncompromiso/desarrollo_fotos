// Default values and brand (phase 2d), stored in datos/_sistema as JSON.

import {
  type Apariencia,
  type Valores,
  APARIENCIA_DEFECTO,
  VALORES_DEFECTO,
  normalizarApariencia,
  normalizarValores,
} from '../src/valores-defecto';
import { escribirJson, leerJson } from './almacen';
import { registrarCambio } from './config';

export const leerValores = async (): Promise<Valores> => normalizarValores(await leerJson('valores', VALORES_DEFECTO));
export const leerApariencia = async (): Promise<Apariencia> => normalizarApariencia(await leerJson('apariencia', APARIENCIA_DEFECTO));

export async function guardarValores(raw: unknown, por: string): Promise<Valores> {
  const valores = normalizarValores(raw);
  await escribirJson('valores', valores);
  await registrarCambio(por, 'Cambió los valores por defecto', resumenValores(valores));
  return valores;
}

export async function guardarApariencia(raw: unknown, por: string): Promise<Apariencia> {
  const apariencia = normalizarApariencia(raw);
  await escribirJson('apariencia', apariencia);
  await registrarCambio(
    por,
    'Cambió la apariencia',
    `${apariencia.nombre} · tono ${apariencia.tono} · tema ${apariencia.tema}${apariencia.logo ? ' · con logo' : ''}`,
  );
  return apariencia;
}

function resumenValores(v: Valores) {
  const r = v.redibujo;
  const l = v.limpieza;
  const t = v.trazado;
  return `Redibujo ${r.versiones}×${r.resolucion} ${r.fondo} ${r.modo} · limpieza grano ${l.grano}, detalle ${l.detalleMin}px, halo ${l.halo} · trazado ${t.modo}`;
}
