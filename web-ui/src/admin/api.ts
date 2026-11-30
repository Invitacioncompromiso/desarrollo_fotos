// Browser side of the admin API (server/app.ts, /api/admin/*). The session is
// an HttpOnly cookie, so the page never sees or stores the token itself.

import type { Apariencia, Valores } from '../valores-defecto';

export interface UsuarioAdmin {
  id: string;
  email: string;
  nombre: string;
  rol: 'admin' | 'usuario';
}

export interface ResumenServidor {
  claveOpenRouter: string | null;
  origenClave: 'panel' | 'env' | null;
  modeloAnalisis: string;
  modeloRedibujo: string;
  node: string;
  activoDesde: number;
}

async function pedir<T>(ruta: string, init?: RequestInit): Promise<T> {
  let respuesta: Response;
  try {
    respuesta = await fetch(`api/admin/${ruta}`, {
      ...init,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    });
  } catch {
    throw new Error('No se pudo contactar con el servidor local. ¿Sigue abierta la ventana de «npx vite»?');
  }
  const cuerpo = await respuesta.json().catch(() => null);
  if (!respuesta.ok) throw new Error(cuerpo?.error ?? `El servidor respondió ${respuesta.status}.`);
  return cuerpo as T;
}

export const sesionActual = () => pedir<{ usuario: UsuarioAdmin | null; hayAdmin: boolean }>('sesion');

export const entrar = (email: string, contrasena: string) =>
  pedir<{ usuario: UsuarioAdmin }>('entrar', { method: 'POST', body: JSON.stringify({ email, contrasena }) });

export const salir = () => pedir<{ ok: true }>('salir', { method: 'POST' });

export const resumen = () => pedir<ResumenServidor>('resumen');

// ------------------------------------------------------------------ provider

export interface EstadoProveedor {
  proveedor: 'openrouter';
  clave: { origen: 'panel' | 'env'; fin: string; fecha: number | null; por: string | null } | null;
  hayClaveEnv: boolean;
  gestion: { fin: string; fecha: number } | null;
}

export interface InfoClave {
  origen?: 'panel' | 'env';
  fin?: string;
  ms: number;
  etiqueta: string | null;
  limite: number | null;
  usado: number | null;
  restante: number | null;
  gratuita: boolean;
}

export interface Saldo {
  total: number;
  usado: number;
  saldo: number;
}

const conCuerpo = (metodo: string, cuerpo: unknown): RequestInit => ({ method: metodo, body: JSON.stringify(cuerpo) });

export const estadoProveedor = () => pedir<EstadoProveedor>('proveedor');
export const guardarClaveIA = (clave: string) => pedir<{ ok: true; fin: string; detalle: InfoClave }>('proveedor/clave', conCuerpo('PUT', { clave }));
export const quitarClaveIA = () => pedir<{ ok: true }>('proveedor/clave', { method: 'DELETE' });
export const probarConexion = () => pedir<InfoClave>('proveedor/probar', { method: 'POST' });
export const guardarClaveGestion = (clave: string) => pedir<{ ok: true; fin: string; detalle: Saldo }>('proveedor/gestion', conCuerpo('PUT', { clave }));
export const quitarClaveGestion = () => pedir<{ ok: true }>('proveedor/gestion', { method: 'DELETE' });
export const leerSaldo = () => pedir<Saldo>('proveedor/saldo');

// ------------------------------------------------------------------ models

export interface ModeloAnalisis {
  id: string;
  nombre: string;
  precioEntrada: number | null;
  precioSalida: number | null;
  contexto: number | null;
}

export interface ModeloRedibujo {
  id: string;
  nombre: string;
  descripcion: string;
  parametros: Record<string, { type: string; values?: string[]; min?: number; max?: number }>;
}

export interface ModelosElegidos {
  analisis: string;
  redibujo: string;
}

export const listaModelos = () => pedir<{ actuales: ModelosElegidos; analisis: ModeloAnalisis[]; redibujo: ModeloRedibujo[] }>('modelos');
export const precioModelo = (id: string) =>
  pedir<{ id: string; lineas: { concepto: string; usd: number; variante?: string }[] }>(`modelos/precio?id=${encodeURIComponent(id)}`);
export const guardarModelosElegidos = (modelos: ModelosElegidos) => pedir<{ ok: true; actuales: ModelosElegidos }>('modelos', conCuerpo('PUT', modelos));

// ------------------------------------------------------------------ defaults, log, appearance (2d)

export const guardarValoresDefecto = (valores: Valores) => pedir<{ ok: true; valores: Valores }>('valores', conCuerpo('PUT', valores));
export const guardarApariencia = (apariencia: Apariencia) =>
  pedir<{ ok: true; apariencia: Apariencia }>('apariencia', conCuerpo('PUT', apariencia));

export interface EventoRegistro {
  t: number;
  tipo: 'analisis' | 'redibujo' | 'prueba';
  ok: boolean;
  quien: 'cliente' | 'admin';
  modelo?: string;
  ms?: number;
  costeUsd?: number | null;
  codigo?: string;
  error?: string;
}

export interface ResumenRegistro {
  dias: { dia: string; usd: number; analisis: number; redibujos: number; pruebas: number; errores: number }[];
  porModelo: { modelo: string; usd: number; llamadas: number; errores: number }[];
  porCodigo: { codigo: string; veces: number }[];
  errores: EventoRegistro[];
  totales: { hoy: number; semana: number; periodo: number; llamadas: number; errores: number; clientes: number };
}

export interface Cambio {
  fecha: number;
  por: string;
  accion: string;
  detalle: string;
}

export const leerRegistro = (dias: number) => pedir<ResumenRegistro>(`registro?dias=${dias}`);
export const leerCambios = () => pedir<{ cambios: Cambio[] }>('cambios');

// ------------------------------------------------------------------ prompts

export type IdPrompt = 'analisis' | 'redibujo_fiel' | 'redibujo_creativo' | 'foto';

export interface VersionPrompt {
  n: number;
  texto: string;
  fecha: number;
  por: string;
  nota: string;
}

export interface Prompt {
  id: IdPrompt;
  titulo: string;
  descripcion: string;
  destino: 'analisis' | 'redibujo';
  variables: { nombre: string; ayuda: string; logica?: boolean }[];
  porDefecto: string;
  /** Published version; 0 = the built-in original. */
  publicada: number;
  texto: string;
  /** Newest first. */
  versiones: VersionPrompt[];
}

/** Redraw options for previews and tests, as the customer would choose them. */
export interface OpcionesPrueba {
  fondo: 'blanco' | 'transparente';
  pedido: string;
  creativo: boolean;
  enderezada: boolean;
}

export interface ResultadoPrueba {
  etiqueta: string;
  error?: string;
  costeUsd?: number | null;
  ms?: number;
  /** Redraw tests. */
  imagen?: string;
  prompt?: string;
  /** Analysis tests. */
  analisis?: unknown;
}

export const listaPrompts = () => pedir<{ prompts: Prompt[] }>('prompts');
export const publicarPrompt = (id: IdPrompt, texto: string, nota: string) =>
  pedir<{ ok: true; version: number }>(`prompts/${id}`, conCuerpo('PUT', { texto, nota }));
export const restaurarPrompt = (id: IdPrompt, version: number) =>
  pedir<{ ok: true; version: number }>(`prompts/${id}/restaurar`, conCuerpo('POST', { version }));
export const vistaPrompt = (datos: OpcionesPrueba & { borradores?: Partial<Record<IdPrompt, string>>; analisis?: unknown }) =>
  pedir<{ prompt: string; plantilla: IdPrompt; ejemplo: boolean; errores: string[] }>('prompts/vista', conCuerpo('POST', datos));
export const probarPrompt = (
  datos: OpcionesPrueba & { id: IdPrompt; texto: string; imagen: string; analisis?: unknown; comparar: boolean; resolucion: string },
) =>
  pedir<{ tipo: 'analisis' | 'redibujo'; analisis?: unknown; costeAnalisis?: number | null; resultados: ResultadoPrueba[] }>(
    'prompts/probar',
    conCuerpo('POST', datos),
  );
