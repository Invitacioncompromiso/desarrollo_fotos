// Mounts the Hono API (app.ts) inside Vite's dev and preview servers, so a
// single `npx vite` serves both the page and /api. In production the same app
// runs on @hono/node-server instead.

import { getRequestListener } from '@hono/node-server';
import type { Connect, Plugin } from 'vite';

import { type OpcionesApp, crearApp } from './app';

export function servidorApi(opciones: OpcionesApp): Plugin {
  const app = crearApp(opciones);
  const escuchar = getRequestListener(app.fetch);
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    if (!req.url?.startsWith('/api/')) return next();
    void escuchar(req, res);
  };
  return {
    name: 'servidor-api',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
