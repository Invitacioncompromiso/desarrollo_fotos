// The application's API, as a Hono app.
//
// In development it is mounted inside Vite (see vite-plugin.ts), so `npx vite`
// still starts everything; for production the same app is served by
// @hono/node-server. Routes live under /api.

import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

import {
  DEFAULT_MODEL,
  HttpError,
  REDRAW_MODEL,
  analyze,
  esProyecto,
  explain,
  guardarEnDisco,
  nuevoId,
  recuperar,
  redraw,
} from './analyze';
import {
  COOKIE_SESION,
  DURACION_SESION_MS,
  type UsuarioPublico,
  anotarFallo,
  cerrarSesion,
  comprobarCredenciales,
  crearSesion,
  hayAdmin,
  limpiarFallos,
  minutosBloqueado,
  usuarioDeSesion,
} from './cuentas';

type Entorno = { Variables: { usuario: UsuarioPublico | null } };

export interface OpcionesApp {
  /** Read on every request, so editing .env takes effect without restarting. */
  claveOpenRouter: () => string | undefined;
  /** Secure cookies need HTTPS, which production has and localhost does not. */
  produccion: boolean;
}

const LIMITE_IMAGEN = bodyLimit({
  maxSize: 15 * 1024 * 1024,
  onError: (c) => c.json({ error: 'La imagen es demasiado grande para procesarla.' }, 413),
});

function ipDe(c: Context): string {
  try {
    return getConnInfo(c).remote.address ?? 'desconocida';
  } catch {
    return 'desconocida';
  }
}

/** Errors from the AI calls, in the shape the page already understands. */
function respuestaDeError(c: Context, error: unknown) {
  if (error instanceof HttpError) {
    return c.json(
      {
        error: error.upstream ? explain(error.status, error.message) : error.message,
        codigo: error.codigo ?? (error.upstream ? `HTTP_${error.status}` : undefined),
        // 5xx from OpenRouter (generation failed, not billed) and network drops
        // can be retried by hand from the page.
        reintentable: error.reintentable || error.status >= 500 || error.status === 429 || error.status === 408,
      },
      error.status as 400,
    );
  }
  console.error('[api] error inesperado:', error);
  return c.json({ error: error instanceof Error ? error.message : String(error) }, 500);
}

export function crearApp({ claveOpenRouter, produccion }: OpcionesApp) {
  const app = new Hono<Entorno>().basePath('/api');

  // Who is calling: resolved once per request from the session cookie.
  app.use('*', async (c, next) => {
    c.set('usuario', await usuarioDeSesion(getCookie(c, COOKIE_SESION)));
    await next();
  });

  // ---------------------------------------------------------------- public

  app.get('/estado', (c) => c.json({ configurado: Boolean(claveOpenRouter()), modeloPorDefecto: DEFAULT_MODEL }));

  app.get('/recuperar', async (c) => {
    const proyecto = c.req.query('proyecto');
    if (!esProyecto(proyecto)) return c.json({ error: 'Proyecto no válido.' }, 400);
    try {
      return c.json(await recuperar(proyecto));
    } catch (error) {
      console.error('[recuperar]', error);
      return c.json({ error: 'No se pudieron leer los datos guardados.' }, 500);
    }
  });

  /** Common checks for the two paid routes; returns the parsed body or a response. */
  async function prepararPeticionIA(c: Context) {
    const key = claveOpenRouter();
    if (!key) return { respuesta: c.json({ error: 'Falta OPENROUTER_API_KEY en web-ui/.env. Añádela y reinicia el servidor.' }, 500) };
    const body = await c.req.json().catch(() => null);
    const imagen = String(body?.imagen ?? '');
    if (!/^data:image\/(png|jpeg|webp|gif);base64,/.test(imagen)) {
      return { respuesta: c.json({ error: 'La imagen debe llegar como data URL PNG, JPEG, WebP o GIF.' }, 400) };
    }
    return { key, body, imagen };
  }

  app.post('/analizar', LIMITE_IMAGEN, async (c) => {
    const p = await prepararPeticionIA(c);
    if ('respuesta' in p) return p.respuesta;
    try {
      const resultado = await analyze(p.key, String(p.body?.modelo || DEFAULT_MODEL), p.imagen);
      let idServidor: string | undefined;
      if (esProyecto(p.body?.proyecto)) {
        idServidor = nuevoId('analisis');
        try {
          await guardarEnDisco(p.body.proyecto, `${idServidor}.json`, JSON.stringify(resultado, null, 2));
        } catch (error) {
          console.error('[disco] no se pudo guardar el análisis:', error);
          idServidor = undefined;
        }
      }
      return c.json({ ...resultado, idServidor });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  app.post('/redibujar', LIMITE_IMAGEN, async (c) => {
    const p = await prepararPeticionIA(c);
    if ('respuesta' in p) return p.respuesta;
    const prompt = String(p.body?.prompt ?? '').trim();
    if (!prompt) return c.json({ error: 'Falta la instrucción para el redibujo.' }, 400);
    const resolution = ['1K', '1.5K', '2K'].includes(p.body?.resolucion) ? p.body.resolucion : '2K';
    const background = p.body?.fondo === 'transparente' ? 'transparent' : 'opaque';
    const seed = Number.isInteger(p.body?.semilla) ? p.body.semilla : undefined;
    try {
      const resultado = await redraw(p.key, p.imagen, prompt, { resolution, background, seed });
      let idServidor: string | undefined;
      if (esProyecto(p.body?.proyecto)) {
        idServidor = nuevoId('redibujo');
        try {
          await guardarEnDisco(p.body.proyecto, `${idServidor}.png`, Buffer.from(resultado.imagen.split(',')[1] ?? '', 'base64'));
          await guardarEnDisco(
            p.body.proyecto,
            `${idServidor}.json`,
            JSON.stringify({ costeUsd: resultado.costeUsd, ms: resultado.ms, resolucion: resolution, fondo: background, prompt }, null, 2),
          );
        } catch (error) {
          console.error('[disco] no se pudo guardar el redibujo:', error);
          idServidor = undefined;
        }
      }
      return c.json({ ...resultado, idServidor });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  // ---------------------------------------------------------------- admin: session
  // Registered before the guard below, so these three work without a session.

  app.get('/admin/sesion', async (c) => c.json({ usuario: c.get('usuario'), hayAdmin: await hayAdmin() }));

  app.post('/admin/entrar', async (c) => {
    const ip = ipDe(c);
    const minutos = minutosBloqueado(ip);
    if (minutos) return c.json({ error: `Demasiados intentos. Vuelve a intentarlo en ${minutos} min.` }, 429);
    const body = await c.req.json().catch(() => null);
    const email = String(body?.email ?? '');
    const contrasena = String(body?.contrasena ?? '');
    const usuario = email && contrasena ? await comprobarCredenciales(email, contrasena) : null;
    // Only administrators may sign in here; anyone else gets the same answer
    // as a wrong password, so the form reveals nothing about accounts.
    if (!usuario || usuario.rol !== 'admin') {
      anotarFallo(ip);
      return c.json({ error: 'Correo o contraseña incorrectos.' }, 401);
    }
    limpiarFallos(ip);
    const token = await crearSesion(usuario.id, ip);
    setCookie(c, COOKIE_SESION, token, {
      httpOnly: true,
      sameSite: 'Strict',
      secure: produccion,
      path: '/',
      maxAge: Math.floor(DURACION_SESION_MS / 1000),
    });
    return c.json({ usuario });
  });

  app.post('/admin/salir', async (c) => {
    await cerrarSesion(getCookie(c, COOKIE_SESION));
    deleteCookie(c, COOKIE_SESION, { path: '/' });
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- admin: guarded
  // Every other /admin route requires an administrator, checked on the server.

  app.use('/admin/*', async (c, next) => {
    const usuario = c.get('usuario');
    if (!usuario || usuario.rol !== 'admin') return c.json({ error: 'Necesitas iniciar sesión como administrador.' }, 401);
    await next();
  });

  app.get('/admin/resumen', (c) => {
    const clave = claveOpenRouter();
    return c.json({
      claveOpenRouter: clave ? `…${clave.slice(-4)}` : null,
      modeloAnalisis: DEFAULT_MODEL,
      modeloRedibujo: REDRAW_MODEL,
      node: process.version,
      activoDesde: Date.now() - Math.round(process.uptime() * 1000),
    });
  });

  app.notFound((c) => c.json({ error: 'Ruta no encontrada.' }, 404));
  app.onError((error, c) => {
    console.error('[api]', error);
    return c.json({ error: 'Error interno del servidor.' }, 500);
  });

  return app;
}
