// The application's API, as a Hono app.
//
// In development it is mounted inside Vite (see vite-plugin.ts), so `npx vite`
// still starts everything; for production the same app is served by
// @hono/node-server. Routes live under /api.

import { getConnInfo } from '@hono/node-server/conninfo';
import { randomBytes } from 'node:crypto';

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
  borrarUsuario,
  guardarUsuario,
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
import {
  ANALISIS_EJEMPLO,
  type IdPrompt,
  type OpcionesRedibujo,
  construirPromptRedibujo,
  esIdPrompt,
  estadoPrompts,
  leerAnalisis,
  plantillaDe,
  publicarPrompt,
  restaurarPrompt,
  textosPublicados,
  validarPlantilla,
} from './prompts';
import { type TipoLlamada, anotar, codigoDeError, resumenRegistro } from './registro';
import { guardarApariencia, guardarValores, leerApariencia, leerValores } from './valores';

type Entorno = { Variables: { usuario: UsuarioPublico | null } };

export interface OpcionesApp {
  /** Fallback AI key from .env, read on every request. The panel's key, when set, wins. */
  claveOpenRouter: () => string | undefined;
  /** Master key that encrypts keys saved from the panel (VECTORIZADOR_CLAVE_MAESTRA). */
  claveMaestra: () => string | undefined;
  /** web-ui/.env, where a missing master key is generated (this PC). Null on a server. */
  rutaEnv: string | null;
  /** The real server (not `npx vite`): no development-only routes. */
  produccion: boolean;
  /** Session cookie only over HTTPS. On with a domain and certificate; off on a local network over http. */
  cookieSegura?: boolean;
  /** Behind a proxy (Easypanel's Traefik): the visitor's IP is in X-Forwarded-For. */
  detrasDeProxy?: boolean;
}

const LIMITE_IMAGEN = bodyLimit({
  maxSize: 15 * 1024 * 1024,
  onError: (c) => c.json({ error: 'La imagen es demasiado grande para procesarla.' }, 413),
});

/** Redraw options as the page sends them, made safe. */
function opcionesRedibujo(body: any): OpcionesRedibujo {
  return {
    fondo: body?.fondo === 'transparente' ? 'transparente' : 'blanco',
    pedido: typeof body?.pedido === 'string' ? body.pedido.slice(0, 1000) : '',
    creativo: body?.creativo === true,
    enderezada: body?.enderezada === true,
  };
}

const resolucionDe = (valor: unknown) => (['1K', '1.5K', '2K'].includes(valor as string) ? (valor as string) : '2K');

function ipDe(c: Context, detrasDeProxy = false): string {
  // Behind a proxy every request comes from the proxy itself: the visitor is the
  // first address of X-Forwarded-For. Only trusted when we know there is one.
  if (detrasDeProxy) {
    const reenviada = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    if (reenviada) return reenviada;
  }
  try {
    return getConnInfo(c).remote.address ?? 'desconocida';
  } catch {
    return 'desconocida';
  }
}

const esLocal = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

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

export function crearApp({ claveOpenRouter, claveMaestra, rutaEnv, produccion, cookieSegura = false, detrasDeProxy = false }: OpcionesApp) {
  const opcionesClaves = { claveMaestra, rutaEnv, claveEnv: claveOpenRouter };
  const claveIA = () => claveIAEfectiva(opcionesClaves);
  const app = new Hono<Entorno>().basePath('/api');

  // Who is calling: resolved once per request from the session cookie.
  app.use('*', async (c, next) => {
    c.set('usuario', await usuarioDeSesion(getCookie(c, COOKIE_SESION)));
    await next();
  });

  // ---------------------------------------------------------------- AI call log

  const quienLlama = (c: Context<Entorno>) => (esAdmin(c) ? ('admin' as const) : ('cliente' as const));

  function anotarLlamada(c: Context<Entorno>, tipo: TipoLlamada, r: { modelo?: string; ms?: number; costeUsd?: number | null }) {
    void anotar({ t: Date.now(), tipo, ok: true, quien: quienLlama(c), modelo: r.modelo, ms: r.ms, costeUsd: r.costeUsd ?? null });
  }

  function anotarError(c: Context<Entorno>, tipo: TipoLlamada, modelo: string | undefined, error: unknown) {
    const e = error as HttpError;
    void anotar({
      t: Date.now(),
      tipo,
      ok: false,
      quien: quienLlama(c),
      modelo,
      codigo: codigoDeError(e ?? {}),
      error: String(e?.message ?? error).slice(0, 300),
    });
  }

  // ---------------------------------------------------------------- public

  /** Defaults and brand: what every visitor's page starts from. Nothing internal in it. */
  app.get('/configuracion', async (c) => c.json({ valores: await leerValores(), apariencia: await leerApariencia() }));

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
    // The configured model; the administrator may override it per request to compare.
    const modelo = esAdmin(c) && p.body?.modelo ? String(p.body.modelo) : (await leerConfig()).modelos.analisis;
    try {
      let resultado;
      try {
        resultado = await analyze(p.key, modelo, p.imagen, (await textosPublicados()).analisis);
        anotarLlamada(c, 'analisis', resultado);
      } catch (error) {
        anotarError(c, 'analisis', modelo, error);
        throw error;
      }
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
    const opciones = opcionesRedibujo(p.body);
    const analisis = leerAnalisis(p.body?.analisis);
    // The instruction is built here from the published templates. Only the
    // administrator may send one written by hand (the editor in the redraw step).
    const manual = esAdmin(c) && typeof p.body?.prompt === 'string' ? p.body.prompt.trim().slice(0, 20000) : '';
    if (!manual && !analisis) return c.json({ error: 'Falta el análisis de la imagen. Vuelve al paso «Analizar».' }, 400);
    const resolution = resolucionDe(p.body?.resolucion);
    const background = opciones.fondo === 'transparente' ? 'transparent' : 'opaque';
    const seed = Number.isInteger(p.body?.semilla) ? p.body.semilla : undefined;
    const modelo = (await leerConfig()).modelos.redibujo;
    try {
      const prompt = manual || construirPromptRedibujo(analisis!, opciones, await textosPublicados());
      let resultado;
      try {
        resultado = await redraw(p.key, p.imagen, prompt, { resolution, background, seed }, modelo, await parametrosDe(modelo));
        anotarLlamada(c, 'redibujo', { ...resultado, modelo });
      } catch (error) {
        anotarError(c, 'redibujo', modelo, error);
        throw error;
      }
      let idServidor: string | undefined;
      if (esProyecto(p.body?.proyecto)) {
        idServidor = nuevoId('redibujo');
        try {
          await guardarEnDisco(p.body.proyecto, `${idServidor}.png`, Buffer.from(resultado.imagen.split(',')[1] ?? '', 'base64'));
          await guardarEnDisco(
            p.body.proyecto,
            `${idServidor}.json`,
            JSON.stringify(
              { modelo, costeUsd: resultado.costeUsd, ms: resultado.ms, resolucion: resolution, fondo: background, plantilla: manual ? 'manual' : plantillaDe(opciones), prompt },
              null,
              2,
            ),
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
    const ip = ipDe(c, detrasDeProxy);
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
      secure: cookieSegura,
      path: '/',
      maxAge: Math.floor(DURACION_SESION_MS / 1000),
    });
    return c.json({ usuario });
  });

  // Development only (never on the server): a temporary administrator for the
  // automated browser tests, created when they start and deleted when they end,
  // so no test account is left behind. Answers only to this same PC.
  if (!produccion) {
    const EMAIL_PRUEBAS = 'pruebas-temporales@local.test';
    app.post('/dev/cuenta-pruebas', async (c) => {
      if (!esLocal(ipDe(c))) return c.json({ error: 'Solo desde este equipo.' }, 403);
      const contrasena = randomBytes(18).toString('base64url');
      await guardarUsuario(EMAIL_PRUEBAS, 'Pruebas automáticas (temporal)', 'admin', contrasena);
      return c.json({ email: EMAIL_PRUEBAS, contrasena });
    });
    app.delete('/dev/cuenta-pruebas', async (c) => {
      if (!esLocal(ipDe(c))) return c.json({ error: 'Solo desde este equipo.' }, 403);
      return c.json({ borrada: await borrarUsuario(EMAIL_PRUEBAS) });
    });
  }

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

  // ---------------------------------------------------------------- admin: defaults, log, appearance

  app.put('/admin/valores', async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') return c.json({ error: 'Faltan los valores.' }, 400);
    return c.json({ ok: true, valores: await guardarValores(body, quien(c)) });
  });

  app.get('/admin/registro', async (c) => {
    const dias = [7, 30, 90].includes(Number(c.req.query('dias'))) ? Number(c.req.query('dias')) : 30;
    return c.json(await resumenRegistro(dias));
  });

  app.put('/admin/apariencia', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: 'El logo es demasiado grande (máximo 200 KB).' }, 413) }), async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!body || typeof body !== 'object') return c.json({ error: 'Faltan los datos de apariencia.' }, 400);
    if (body.logo && typeof body.logo === 'string' && body.logo.length > 200 * 1024) {
      return c.json({ error: 'El logo es demasiado grande (máximo 200 KB).' }, 400);
    }
    if (body.logo && !/^data:image\/(png|webp|svg\+xml);base64,/.test(String(body.logo))) {
      return c.json({ error: 'El logo debe ser PNG, WebP o SVG.' }, 400);
    }
    return c.json({ ok: true, apariencia: await guardarApariencia(body, quien(c)) });
  });

  // ---------------------------------------------------------------- admin: prompts

  app.get('/admin/prompts', async (c) => c.json({ prompts: await estadoPrompts() }));

  /** Drafts sent from the panel, checked like a save would check them. */
  function leerBorradores(entrada: unknown): { textos: Partial<Record<IdPrompt, string>>; errores: string[] } {
    const textos: Partial<Record<IdPrompt, string>> = {};
    const errores: string[] = [];
    if (entrada && typeof entrada === 'object') {
      for (const [id, texto] of Object.entries(entrada)) {
        if (!esIdPrompt(id) || typeof texto !== 'string') continue;
        errores.push(...validarPlantilla(id, texto));
        textos[id] = texto;
      }
    }
    return { textos, errores };
  }

  app.put('/admin/prompts/:id', async (c) => {
    const id = c.req.param('id');
    if (!esIdPrompt(id)) return c.json({ error: 'Instrucción desconocida.' }, 404);
    const body = await c.req.json().catch(() => null);
    const texto = String(body?.texto ?? '').replace(/\r\n/g, '\n');
    const errores = validarPlantilla(id, texto);
    if (errores.length) return c.json({ error: errores.join(' '), errores }, 400);
    const version = await publicarPrompt(id, texto, String(body?.nota ?? '').trim(), quien(c));
    return c.json({ ok: true, version });
  });

  app.post('/admin/prompts/:id/restaurar', async (c) => {
    const id = c.req.param('id');
    if (!esIdPrompt(id)) return c.json({ error: 'Instrucción desconocida.' }, 404);
    const body = await c.req.json().catch(() => null);
    try {
      return c.json({ ok: true, version: await restaurarPrompt(id, Number(body?.version), quien(c)) });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  });

  /** The redraw instruction that a set of drafts would produce. Free: nothing is sent to the AI. */
  app.post('/admin/prompts/vista', async (c) => {
    const body = await c.req.json().catch(() => null);
    const { textos, errores } = leerBorradores(body?.borradores);
    const opciones = opcionesRedibujo(body);
    const analisis = leerAnalisis(body?.analisis);
    const prompt = construirPromptRedibujo(analisis ?? ANALISIS_EJEMPLO, opciones, { ...(await textosPublicados()), ...textos });
    return c.json({ prompt, plantilla: plantillaDe(opciones), ejemplo: !analisis, errores });
  });

  /**
   * Runs a draft against a real image (this one is paid). With `comparar`, the
   * published version runs too, so the two results sit side by side. The
   * redraw needs an analysis: the page sends back the one from a previous test
   * of the same image, or a new one is made with the published analysis prompt.
   */
  app.post('/admin/prompts/probar', LIMITE_IMAGEN, async (c) => {
    const p = await prepararPeticionIA(c);
    if ('respuesta' in p) return p.respuesta;
    const id = p.body?.id;
    if (!esIdPrompt(id)) return c.json({ error: 'Instrucción desconocida.' }, 400);
    const borrador = String(p.body?.texto ?? '').replace(/\r\n/g, '\n');
    const errores = validarPlantilla(id, borrador);
    if (errores.length) return c.json({ error: errores.join(' '), errores }, 400);
    const comparar = p.body?.comparar === true;
    const publicados = await textosPublicados();
    const config = await leerConfig();

    try {
      if (id === 'analisis') {
        const ejecutar = async (etiqueta: string, instruccion: string) => {
          try {
            const r = await analyze(p.key, config.modelos.analisis, p.imagen, instruccion);
            anotarLlamada(c, 'prueba', r);
            return { etiqueta, ...r };
          } catch (error) {
            anotarError(c, 'prueba', config.modelos.analisis, error);
            throw error;
          }
        };
        const resultados = await Promise.all([
          ejecutar('Borrador', borrador),
          ...(comparar ? [ejecutar('Publicada', publicados.analisis)] : []),
        ]);
        return c.json({ tipo: 'analisis', resultados });
      }

      const opciones = opcionesRedibujo(p.body);
      if (id === 'redibujo_creativo' && !(opciones.creativo && opciones.pedido.trim())) {
        return c.json({ error: 'Para probar el modo creativo escribe unos cambios en «Cambios que pide el cliente».' }, 400);
      }
      let analisisCrudo: unknown = p.body?.analisis;
      let costeAnalisis: number | null = null;
      if (!leerAnalisis(analisisCrudo)) {
        let a;
        try {
          a = await analyze(p.key, config.modelos.analisis, p.imagen, publicados.analisis);
          anotarLlamada(c, 'prueba', a);
        } catch (error) {
          anotarError(c, 'prueba', config.modelos.analisis, error);
          throw error;
        }
        analisisCrudo = a.analisis;
        costeAnalisis = a.costeUsd;
      }
      const analisis = leerAnalisis(analisisCrudo)!;
      const modelo = config.modelos.redibujo;
      const parametros = await parametrosDe(modelo);
      const resolution = resolucionDe(p.body?.resolucion ?? '1K');
      const background = opciones.fondo === 'transparente' ? 'transparent' : 'opaque';
      const ejecutar = async (etiqueta: string, textos: Record<IdPrompt, string>) => {
        const prompt = construirPromptRedibujo(analisis, opciones, textos);
        try {
          const r = await redraw(p.key, p.imagen, prompt, { resolution, background }, modelo, parametros);
          anotarLlamada(c, 'prueba', { ...r, modelo });
          return { etiqueta, prompt, ...r };
        } catch (error) {
          anotarError(c, 'prueba', modelo, error);
          throw error;
        }
      };
      // Each side settles on its own, so one failed generation does not hide the other.
      const intentos = await Promise.allSettled([
        ejecutar('Borrador', { ...publicados, [id]: borrador }),
        ...(comparar ? [ejecutar('Publicada', publicados)] : []),
      ]);
      const resultados = intentos.map((r, i) =>
        r.status === 'fulfilled'
          ? r.value
          : { etiqueta: i === 0 ? 'Borrador' : 'Publicada', error: r.reason instanceof HttpError && r.reason.upstream ? explain(r.reason.status, r.reason.message) : String(r.reason?.message ?? r.reason) },
      );
      return c.json({ tipo: 'redibujo', analisis: analisisCrudo, costeAnalisis, resultados });
    } catch (error) {
      return respuestaDeError(c, error);
    }
  });

  app.notFound((c) => c.json({ error: 'Ruta no encontrada.' }, 404));
  app.onError((error, c) => {
    console.error('[api]', error);
    return c.json({ error: 'Error interno del servidor.' }, 500);
  });

  return app;
}
