import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

import { servidorApi } from './server/vite-plugin';

/**
 * Asset paths are relative by default, so one build works wherever it is served.
 *
 * This page is deployed at two URLs — a GitHub Pages project site under
 * `/open-vectorizer/` and a custom domain at the root — and a relative base
 * resolves correctly at both without the build having to know which. It also
 * means changing or adding a domain never silently 404s every asset.
 *
 * Safe here because this is a single page with no client-side routing; relative
 * paths would break for an app that served nested URLs.
 *
 * `BASE_PATH=/some/prefix` forces an absolute base if one is ever needed.
 */
function resolveBase(value: string | undefined): string {
  if (value === undefined) return './';
  const trimmed = value.replace(/^\/+|\/+$/g, '');
  return trimmed === '' ? '/' : `/${trimmed}/`;
}

export default defineConfig(({ mode }) => ({
  base: resolveBase(process.env.BASE_PATH),
  resolve: {
    // `@/components/...`, as used by shadcn/ui and VibraUI components.
    alias: { '@': path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'src') },
  },
  plugins: [
    react(),
    tailwindcss(),
    // The API (Hono). The key has no VITE_ prefix, so Vite never bundles it
    // into client code; only the server reads it.
    servidorApi({
      claveOpenRouter: () => loadEnv(mode, process.cwd(), '').OPENROUTER_API_KEY || undefined,
      claveMaestra: () => loadEnv(mode, process.cwd(), '').VECTORIZADOR_CLAVE_MAESTRA || undefined,
      rutaEnv: path.resolve(process.cwd(), '.env'),
      produccion: false,
      // A local DATABASE_URL in .env uses that PostgreSQL; without it, PGlite in datos/.
      cookieSegura: false,
    }),
  ],
  server: {
    // Modo desarrollo como web pública (Dockerfile.dev): acepta el dominio del
    // servidor y conecta la recarga en vivo a través del HTTPS de Easypanel.
    ...(process.env.VECTORIZADOR_DEV_PUBLICO
      ? { allowedHosts: true as const, hmr: { clientPort: Number(process.env.VECTORIZADOR_HMR_PUERTO || 443) } }
      : {}),
    // Saved paid results (images, JSON) must never trigger a reload.
    watch: { ignored: ['**/datos/**'] },
  },
  worker: {
    // The vectorizer worker imports the wasm glue as an ES module.
    format: 'es',
  },
  build: {
    // Keep the wasm a separate file. Inlining it as a base64 data URL would bloat
    // the bundle and give up streaming compilation.
    assetsInlineLimit: 0,
  },
}));
