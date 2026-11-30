// The site's defaults and brand, as set in the developer panel (phase 2d).
//
// Loaded once before the page is drawn (main.tsx), with a copy kept in the
// browser so a reload paints the right colour and theme at once (index.html
// reads the same copy). Components read the values when they start; the brand
// is also observable, so the header follows a change made in the panel.

import { useSyncExternalStore } from 'react';

import {
  type Apariencia,
  type Valores,
  APARIENCIA_DEFECTO,
  VALORES_DEFECTO,
  normalizarApariencia,
  normalizarValores,
} from './valores-defecto';

/** Also read by the inline script in index.html: keep the name in step. */
const CLAVE_CACHE = 'vectorizador:marca';

function leerCache(): { valores: Valores; apariencia: Apariencia } {
  try {
    const raw = JSON.parse(localStorage.getItem(CLAVE_CACHE) ?? 'null');
    return { valores: normalizarValores(raw?.valores), apariencia: normalizarApariencia(raw?.apariencia) };
  } catch {
    return { valores: VALORES_DEFECTO, apariencia: APARIENCIA_DEFECTO };
  }
}

function guardarCache() {
  try {
    localStorage.setItem(CLAVE_CACHE, JSON.stringify({ valores, apariencia, tema: apariencia.tema }));
  } catch {
    // A full or blocked storage only costs the instant repaint on reload.
  }
}

let { valores, apariencia } = leerCache();
const oyentes = new Set<() => void>();
const avisar = () => oyentes.forEach((f) => f());

export const valoresActuales = () => valores;
export const aparienciaActual = () => apariencia;

/** The brand, kept current (the header re-renders when the panel saves). */
export function useApariencia(): Apariencia {
  return useSyncExternalStore(
    (f) => {
      oyentes.add(f);
      return () => oyentes.delete(f);
    },
    aparienciaActual,
  );
}

/** Fetch from the server, with a short wait: a slow server never blocks the page. */
export async function cargarConfiguracion() {
  aplicarMarca(apariencia);
  try {
    const respuesta = await fetch('api/configuracion', { signal: AbortSignal.timeout(2500) });
    if (!respuesta.ok) return;
    const datos = await respuesta.json();
    valores = normalizarValores(datos?.valores);
    apariencia = normalizarApariencia(datos?.apariencia);
    guardarCache();
    aplicarMarca(apariencia);
    avisar();
  } catch {
    // Offline or slow: the cached copy (or the built-in defaults) stays.
  }
}

/** After the panel saves: takes effect at once on this page. */
export function fijarValores(nuevos: Valores) {
  valores = nuevos;
  guardarCache();
}

export function fijarApariencia(nueva: Apariencia) {
  apariencia = nueva;
  guardarCache();
  aplicarMarca(nueva);
  avisar();
}

/** The accent tokens for a hue, same lightness and chroma as the stylesheet's violet. */
function cssDeTono(h: number) {
  return `:root{--primary:oklch(0.53 0.22 ${h});--brand:oklch(0.53 0.22 ${h});--brand-muted:oklch(0.95 0.03 ${h});--ring:oklch(0.62 0.18 ${h});--sidebar-primary:oklch(0.53 0.22 ${h})}
.dark{--primary:oklch(0.7 0.16 ${h});--primary-foreground:oklch(0.17 0.03 ${h});--brand:oklch(0.7 0.16 ${h});--brand-foreground:oklch(0.17 0.03 ${h});--brand-muted:oklch(0.3 0.07 ${h});--ring:oklch(0.62 0.16 ${h});--sidebar-primary:oklch(0.7 0.16 ${h})}`;
}

/** Accent colour, tab title and favicon. Also used for the panel's live preview. */
export function aplicarMarca(a: Apariencia) {
  let estilo = document.getElementById('marca-tono') as HTMLStyleElement | null;
  if (!estilo) {
    estilo = document.createElement('style');
    estilo.id = 'marca-tono';
    document.head.appendChild(estilo);
  }
  estilo.textContent = a.tono === APARIENCIA_DEFECTO.tono ? '' : cssDeTono(a.tono);
  document.title = a.lema ? `${a.nombre} · ${a.lema}` : a.nombre;

  let icono = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!icono) {
    icono = document.createElement('link');
    icono.rel = 'icon';
    document.head.appendChild(icono);
  }
  icono.href =
    a.logo ??
    `data:image/svg+xml,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="oklch(0.53 0.22 ${a.tono})"/><path d="M9 22 16 9l7 13" fill="none" stroke="white" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/><circle cx="16" cy="9" r="2.6" fill="white"/></svg>`,
    )}`;
}
