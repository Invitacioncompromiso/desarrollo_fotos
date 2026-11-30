// Browser side of the admin API (server/app.ts, /api/admin/*). The session is
// an HttpOnly cookie, so the page never sees or stores the token itself.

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
