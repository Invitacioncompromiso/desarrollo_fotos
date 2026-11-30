// Production server: the compiled page (dist/) and the API (/api) on one port,
// with @hono/node-server. This is what the Docker image runs (see ../../Dockerfile).
//
// Settings, all from environment variables (in Easypanel: the app's Environment):
//   PORT                         port to listen on (default 3000)
//   DATABASE_URL                 PostgreSQL; without it, PGlite under VECTORIZADOR_DATOS
//   VECTORIZADOR_DATOS           folder for images and data (a volume; default ./datos)
//   VECTORIZADOR_CLAVE_MAESTRA   encrypts the keys saved from the panel (required to save them)
//   OPENROUTER_API_KEY           optional fallback AI key (the panel's wins)
//   COOKIE_SEGURA=true           only with HTTPS (a domain with a certificate)
//   DETRAS_DE_PROXY=true         only when visitors arrive through Easypanel's domain (its proxy)

import { existsSync } from 'node:fs';
import path from 'node:path';

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';

import { crearApp } from './app';
import { bd } from './db';

const DIST = path.resolve(process.cwd(), 'dist');
if (!existsSync(path.join(DIST, 'index.html'))) {
  console.error(`No está la web compilada en ${DIST}. Ejecuta antes «npm run build».`);
  process.exit(1);
}

const api = crearApp({
  claveOpenRouter: () => process.env.OPENROUTER_API_KEY || undefined,
  claveMaestra: () => process.env.VECTORIZADOR_CLAVE_MAESTRA || undefined,
  rutaEnv: null,
  produccion: true,
  cookieSegura: process.env.COOKIE_SEGURA === 'true',
  // Only behind a proxy that sets it: otherwise anyone could fake their IP and dodge the login lockout.
  detrasDeProxy: process.env.DETRAS_DE_PROXY === 'true',
});

const servidor = new Hono();
servidor.route('/', api);
// Hashed files never change: cache them for a year. The page itself, never.
servidor.use(
  '/assets/*',
  serveStatic({
    root: path.relative(process.cwd(), DIST),
    onFound: (_ruta, c) => c.header('Cache-Control', 'public, max-age=31536000, immutable'),
  }),
);
servidor.use(
  '/*',
  serveStatic({
    root: path.relative(process.cwd(), DIST),
    // The page names this version's files: after an update it must be fetched again.
    onFound: (ruta, c) => {
      if (ruta.endsWith('.html')) c.header('Cache-Control', 'no-cache');
    },
  }),
);
// The page handles its own steps (#/analizar…): any other path gets index.html.
servidor.get('*', serveStatic({ path: path.relative(process.cwd(), path.join(DIST, 'index.html')), onFound: (_r, c) => c.header('Cache-Control', 'no-cache') }));

const puerto = Number(process.env.PORT) || 3000;

// Open the database before taking requests: a wrong DATABASE_URL fails here, loudly.
await bd();
if (!process.env.VECTORIZADOR_CLAVE_MAESTRA) {
  console.warn('[aviso] Falta VECTORIZADOR_CLAVE_MAESTRA: no se podrán guardar claves desde el panel.');
}

const http = serve({ fetch: servidor.fetch, port: puerto, hostname: '0.0.0.0' }, (info) => {
  console.log(`Vectorizador escuchando en http://0.0.0.0:${info.port}`);
});

// Docker stops containers with SIGTERM: finish open requests, then exit.
for (const senal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(senal, () => {
    console.log(`[${senal}] cerrando…`);
    http.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  });
}
