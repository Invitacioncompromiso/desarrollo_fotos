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
import {
  type CampoClave,
  claveIAEfectiva,
  guardarClave,
  guardarModelos,
  leerCambios,
  leerClave,
  leerConfig,
  quitarClave,
} from './config';
import { creditos, infoClave, modelosAnalisis, modelosRedibujo, parametrosDe, precioRedibujo } from './openrouter-admin';

type Entorno = { Variables: { usuario: UsuarioPublico | null } };

export interface OpcionesApp {
  /** Fallback AI key from .env, read on every request. The panel's key, when set, wins. */
  claveOpenRouter: () => string | undefined;
  /** Master key that encrypts keys saved from the panel (VECTORIZADOR_CLAVE_MAESTRA). */
  claveMaestra: () => string | undefined;
  /** web-ui/.env, where a missing master key is generated. */
  rutaEnv: string;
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

const esAdmin = (c: Context<Entorno>) => c.get('usuario')?.rol === 'admin';

/**
 * Customers never see how the service works: no provider or model names, no
 * prices. The administrator gets the technical message and code instead.
 */
function mensajeParaCliente(error: HttpError): { error: string; reintentable: boolean } {
  if (/moderat|content polic|safety/i.test(error.message)) {
    return {
      error: 'No se pudo procesar esta imagen con estas indicaciones. Prueba a cambiar las indicaciones o a usar otra imagen.',
      reintentable: false,
    };
  }
  if (error.upstream && [401, 402, 403].includes(error.status)) {
    return { error: 'El servicio no está disponible en este momento. Inténtalo más tarde.', reintentable: false };
  }
  if (error.status === 413) return { error: error.message, reintentable: false };
  return { error: 'No se pudo completar. Comprueba tu conexión e inténtalo de nuevo en un momento.', reintentable: true };
}

/** Errors from the AI calls, in the shape the page already understands. */
function respuestaDeError(c: Context<Entorno>, error: unknown) {
  if (error instanceof HttpError) {
    // Always logged in full on the server, whoever made the request.
    console.error(`[ia] ${error.status} ${error.codigo ?? ''} ${error.message}`);
    const reintentable = error.reintentable || error.status >= 500 || error.status === 429 || error.status === 408;
    const cuerpo = esAdmin(c)
      ? {
          error: error.upstream ? explain(error.status, error.message) : error.message,
          codigo: error.codigo ?? (error.upstream ? `HTTP_${error.status}` : undefined),
          // 5xx from OpenRouter (generation failed, not billed) and network
          // drops can be retried by hand from the page.
          reintentable,
        }
      : mensajeParaCliente(error);
    return c.json(cuerpo, error.status as 400);
  }
  console.error('[api] error inesperado:', error);
  return c.json({ error: esAdmin(c) && error instanceof Error ? error.message : 'No se pudo completar. Inténtalo de nuevo.' }, 500);
}

/** Cost, model and token counts are business data: only the administrator receives them. */
function sinDatosInternos<T extends Record<string, unknown>>(c: Context<Entorno>, datos: T): Partial<T> {
  if (esAdmin(c)) return datos;
  const { costeUsd: _c, modelo: _m, tokensEntrada: _te, tokensSalida: _ts, ...resto } = datos as Record<string, unknown>;
  return resto as Partial<T>;
}

export function crearApp({ claveOpenRouter, claveMaestra, rutaEnv, produccion }: OpcionesApp) {
  const opcionesClaves = { claveMaestra, rutaEnv, claveEnv: claveOpenRouter };
  const claveIA = () => claveIAEfectiva(opcionesClaves);
  const app = new Hono<Entorno>().basePath('/api');

  // Who is calling: resolved once per request from the session cookie.
  app.use('*', async (c, next) => {
    c.set('usuario', await usuarioDeSesion(getCookie(c, COOKIE_SESION)));
    await next();
  });

  // ---------------------------------------------------------------- public

  app.get('/estado', async (c) => {
    const configurado = Boolean((await claveIA()).clave);
    return c.json(esAdmin(c) ? { configurado, modeloPorDefecto: (await leerConfig()).modelos.analisis } : { configurado });
  });

  app.get('/recuperar', async (c) => {
    const proyecto = c.req.query('proyecto');
    if (!esProyecto(proyecto)) return c.json({ error: 'Proyecto no válido.' }, 400);
    try {
      const { analisis, redibujos } = await recuperar(proyecto);
      return c.json({
        analisis: analisis ? sinDatosInternos(c, analisis) : null,
        redibujos: redibujos.map((r) => sinDatosInternos(c, r)),
      });
    } catch (error) {
      console.error('[recuperar]', error);
      return c.json({ error: 'No se pudieron leer los datos guardados.' }, 500);
    }
  });

  /** Common checks for the two paid routes; returns the parsed body or a response. */
  async function prepararPeticionIA(c: Context<Entorno>) {
    const key = (await claveIA()).clave;
    if (!key) {
      console.error('[ia] no hay clave de la IA (ni en el panel ni en web-ui/.env)');
      const error = esAdmin(c) ? 'No hay clave de la IA: añádela en Panel de desarrollador → Proveedor de IA.' : 'El servicio no está disponible en este momento. Inténtalo más tarde.';
      return { respuesta: c.json({ error }, 503) };
    }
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
      // The configured model; the administrator may override it per request to compare.
      const modelo = esAdmin(c) && p.body?.modelo ? String(p.body.modelo) : (await leerConfig()).modelos.analisis;
      const resultado = await analyze(p.key, modelo, p.imagen);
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
      return c.json(sinDatosInternos(c, { ...resultado, idServidor }));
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
      const modelo = (await leerConfig()).modelos.redibujo;
      const resultado = await redraw(p.key, p.imagen, prompt, { resolution, background, seed }, modelo, await parametrosDe(modelo));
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
      return c.json(sinDatosInternos(c, { ...resultado, idServidor }));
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

  app.get('/admin/resumen', async (c) => {
    const { clave, origen } = await claveIA();
    const { modelos } = await leerConfig();
    return c.json({
      claveOpenRouter: clave ? `…${clave.slice(-4)}` : null,
      origenClave: origen,
      modeloAnalisis: modelos.analisis,
      modeloRedibujo: modelos.redibujo,
      node: process.version,
      activoDesde: Date.now() - Math.round(process.uptime() * 1000),
    });
  });

  // ---------------------------------------------------------------- admin: provider
  const quien = (c: Context<Entorno>) => c.get('usuario')?.email ?? 'desconocido';

  app.get('/admin/proveedor', async (c) => {
    const config = await leerConfig();
    const efectiva = await claveIA();
    return c.json({
      proveedor: 'openrouter',
      clave: efectiva.clave
        ? {
            origen: efectiva.origen,
            fin: efectiva.clave.slice(-4),
            fecha: config.claveIA?.fecha ?? null,
            por: config.claveIA?.por ?? null,
          }
        : null,
      // The .env key is still there as a fallback when the panel's is removed.
      hayClaveEnv: Boolean(claveOpenRouter()),
      gestion: config.claveGestion ? { fin: config.claveGestion.fin, fecha: config.claveGestion.fecha } : null,
    });
  });

  /** Saves a key only after OpenRouter has accepted it. */
  async function guardarVerificada(c: Context<Entorno>, campo: CampoClave) {
    const body = await c.req.json().catch(() => null);
    const clave = String(body?.clave ?? '').trim();
    if (!/^sk-or-[\w-]{10,}$/.test(clave)) return c.json({ error: 'Eso no parece una clave de OpenRouter (empieza por «sk-or-»).' }, 400);
    try {
      const detalle = campo === 'claveIA' ? await infoClave(clave) : await creditos(clave);
      await guardarClave(campo, clave, quien(c), opcionesClaves);
      return c.json({ ok: true, fin: clave.slice(-4), detalle });
    } catch (error) {
      if (error instanceof HttpError && [401, 403].includes(error.status)) {
        return c.json(
          {
            error:
              campo === 'claveIA'
                ? 'OpenRouter rechazó esa clave. Revisa que esté completa y activa.'
                : 'OpenRouter rechazó esa clave. Para ver el saldo hace falta una «management key», no la clave normal.',
          },
          400,
        );
      }
      return respuestaDeError(c, error);
    }
  }

  app.put('/admin/proveedor/clave', (c) => guardarVerificada(c, 'claveIA'));
  app.delete('/admin/proveedor/clave', async (c) => {
    await quitarClave('claveIA', quien(c));
    return c.json({ ok: true });
  });

  app.post('/admin/proveedor/probar', async (c) => {
    const { clave, origen } = await claveIA();
    if (!clave) return c.json({ error: 'No hay ninguna clave configurada.' }, 400);
    try {
      return c.json({ origen, fin: clave.slice(-4), ...(await infoClave(clave)) });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  app.put('/admin/proveedor/gestion', (c) => guardarVerificada(c, 'claveGestion'));
  app.delete('/admin/proveedor/gestion', async (c) => {
    await quitarClave('claveGestion', quien(c));
    return c.json({ ok: true });
  });

  app.get('/admin/proveedor/saldo', async (c) => {
    const clave = await leerClave('claveGestion', opcionesClaves);
    if (!clave) return c.json({ error: 'Añade una clave de gestión para ver el saldo.' }, 404);
    try {
      return c.json(await creditos(clave));
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  // ---------------------------------------------------------------- admin: models

  app.get('/admin/modelos', async (c) => {
    try {
      const [analisis, redibujo] = await Promise.all([modelosAnalisis(), modelosRedibujo()]);
      return c.json({ actuales: (await leerConfig()).modelos, analisis, redibujo });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  app.get('/admin/modelos/precio', async (c) => {
    const id = c.req.query('id') ?? '';
    if (!/^[\w.-]+\/[\w.:-]+$/.test(id)) return c.json({ error: 'Modelo no válido.' }, 400);
    try {
      return c.json({ id, lineas: await precioRedibujo(id) });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  app.put('/admin/modelos', async (c) => {
    const body = await c.req.json().catch(() => null);
    const analisis = String(body?.analisis ?? '');
    const redibujo = String(body?.redibujo ?? '');
    try {
      const [listaA, listaR] = await Promise.all([modelosAnalisis(), modelosRedibujo()]);
      if (!listaA.some((m) => m.id === analisis)) return c.json({ error: `«${analisis}» no es un modelo de visión disponible.` }, 400);
      if (!listaR.some((m) => m.id === redibujo)) return c.json({ error: `«${redibujo}» no es un modelo de imagen que acepte referencia.` }, 400);
      await guardarModelos({ analisis, redibujo }, quien(c));
      return c.json({ ok: true, actuales: { analisis, redibujo } });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  app.get('/admin/cambios', async (c) => c.json({ cambios: await leerCambios() }));

  app.notFound((c) => c.json({ error: 'Ruta no encontrada.' }, 404));
  app.onError((error, c) => {
    console.error('[api]', error);
    return c.json({ error: 'Error interno del servidor.' }, 500);
  });

  return app;
}
