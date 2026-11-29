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
