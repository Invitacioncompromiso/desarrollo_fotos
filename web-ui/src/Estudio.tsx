import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  AlertTriangleIcon,
  BrushIcon,
  DownloadIcon,
  EraserIcon,
  EyeIcon,
  HandIcon,
  LockIcon,
  LockOpenIcon,
  PaintBucketIcon,
  PipetteIcon,
  Redo2Icon,
  ScanEyeIcon,
  Undo2Icon,
  WandSparklesIcon,
  XIcon,
  ZoomInIcon,
  ZoomOutIcon,
  MaximizeIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';

import type { Analisis } from './analysis';
import { valoresActuales } from './configuracion';
import { BotonIcono as BotonBarra } from './Visor';
import type { Ajustes, ColorPaleta, MensajeLimpieza, PaletaSugerida, RespuestaLimpieza } from './limpieza.worker';

/** Same value as OVERRIDE_FONDO in the worker (kept local so the worker module is never bundled here). */
const OVERRIDE_FONDO = 255;
const MAX_HISTORIAL = 60;

type Herramienta = 'mano' | 'cuentagotas' | 'relleno' | 'varita' | 'pincel' | 'borrador';

interface ColorEstudio {
  id: number;
  hex: string;
  nombre: string;
  bloqueado: boolean;
}

interface Documento {
  paleta: ColorEstudio[];
  ajustes: Ajustes;
}

type Accion =
  | { tipo: 'pixeles'; nombre: string; indices: Int32Array; antes: Uint8Array; despues: number }
  | { tipo: 'estado'; nombre: string; antes: Documento; despues: Documento; clave?: string; t: number };

interface Resultado {
  rgba: Uint8ClampedArray;
  labels: Uint8Array;
  conteos: number[];
  zonas: number;
  zonasPequenas: number;
  ms: number;
}

// ------------------------------------------------------------------ helpers

const hexARgb = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgbAHex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
const cerca = (a: string, b: string, umbral = 18) => {
  const [r1, g1, b1] = hexARgb(a);
  const [r2, g2, b2] = hexARgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2) < umbral;
};

/** Palette from the analysis: flat colours plus both tones of every gradient. */
function paletaInicial(analisis: Analisis | null): ColorEstudio[] {
  const lista: ColorEstudio[] = [];
  let id = 1;
  const agregar = (hex: string, nombre: string) => {
    if (!/^#?[0-9a-f]{6}$/i.test(hex.trim())) return;
    const limpio = hex.startsWith('#') ? hex.toLowerCase() : `#${hex.toLowerCase()}`;
    if (lista.some((c) => cerca(c.hex, limpio, 10))) return;
    lista.push({ id: id++, hex: limpio, nombre, bloqueado: false });
  };
  analisis?.paleta.forEach((p) => agregar(p.hex, p.nombre || p.hex));
  analisis?.degradados.forEach((d) => {
    agregar(d.tono_claro, `${d.elemento} (claro)`);
    agregar(d.tono_oscuro, `${d.elemento} (oscuro)`);
  });
  if (!lista.length) agregar('#000000', 'Negro');
  // White is almost always present (background, letters); seeding it keeps the
  // background from being absorbed into a light palette colour.
  agregar('#ffffff', 'Blanco');
  return lista.slice(0, 64);
}

/** Tested on a real 2K redraw: removes mottling without eating real detail. */
/** Cleaning settings to start from: the defaults set in the developer panel. */
function ajustesIniciales(): Ajustes {
  const { grano, detalleMin, fondo, toleranciaFondo, halo } = valoresActuales().limpieza;
  return { grano, detalleMin, fondo, toleranciaFondo, halo };
}

/** Review backdrops: only change what is behind the canvas, never the image. */
const fondosVista = {
  damero: 'bg-damero',
  negro: 'bg-black',
  blanco: 'bg-white',
  magenta: 'bg-fuchsia-600',
} as const;
type FondoVista = keyof typeof fondosVista;

// ------------------------------------------------------------------ component

/** What the wizard's bottom bar drives: its primary button hands the clean PNG on. */
export interface EstudioRef {
  continuar: () => Promise<void>;
}

interface EstudioProps {
  /** The chosen redraw (data URL). */
  imagen: string;
  analisis: Analisis | null;
  /** False while the Studio is mounted but hidden, so its state survives. */
  activo: boolean;
  onContinuar: (png: Blob, colores: number) => void;
  /** Reports whether a clean result exists yet, so the wizard can enable "Vectorizar". */
  onEstado?: (estado: { listo: boolean }) => void;
}

const Estudio = forwardRef<EstudioRef, EstudioProps>(function Estudio(
  { imagen, analisis, activo, onContinuar, onEstado },
  ref,
) {
  const [paleta, setPaleta] = useState<ColorEstudio[]>(() => paletaInicial(analisis));
  const [ajustes, setAjustes] = useState<Ajustes>(ajustesIniciales);
  const [seleccion, setSeleccion] = useState<number | 'fondo'>(() => paletaInicial(analisis)[0]?.id ?? 'fondo');
  const [herramienta, setHerramienta] = useState<Herramienta>('relleno');
  const [pincel, setPincel] = useState(12);
  const [toleranciaVarita, setToleranciaVarita] = useState(40);
  const [fondoVista, setFondoVista] = useState<FondoVista>('damero');
  const [vista, setVista] = useState({ s: 1, x: 0, y: 0 });
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [procesando, setProcesando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verAntes, setVerAntes] = useState(false);
  const [aislar, setAislar] = useState<number | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number; px: number; py: number } | null>(null);
  const [espacio, setEspacio] = useState(false);
  const [versionOverrides, setVersionOverrides] = useState(0);
  const [, setVersionHistorial] = useState(0);
  const [tamano, setTamano] = useState<{ w: number; h: number } | null>(null);
  /** The first clean-up waits for the palette fitted to the redraw. */
  const [paletaLista, setPaletaLista] = useState(false);
  const [separacion, setSeparacion] = useState(() => valoresActuales().limpieza.separacion);
  const [ajustandoPaleta, setAjustandoPaleta] = useState(false);
  const semillas = useRef<ColorEstudio[]>(paletaInicial(analisis));
  const pedidoPaleta = useRef<{ id: number; registrar: boolean }>({ id: 0, registrar: false });
  /** Latest document, readable from the worker callback without re-subscribing. */
  const documento = useRef<Documento>({ paleta: [], ajustes });

  const worker = useRef<Worker | null>(null);
  const ultimoId = useRef(0);
  const original = useRef<Uint8ClampedArray | null>(null);
  const base = useRef<Uint8ClampedArray | null>(null);
  const overrides = useRef<Uint8Array>(new Uint8Array(0));
  const lienzo = useRef<HTMLCanvasElement | null>(null);
  const visor = useRef<HTMLDivElement | null>(null);
  const historial = useRef<Accion[]>([]);
  const puntero = useRef(0); // number of applied actions
  const trazo = useRef<{ mapa: Map<number, number>; valor: number; ultimo: { x: number; y: number } | null } | null>(null);
  const arrastre = useRef<{ x: number; y: number } | null>(null);
  /** True while the view fits the window; a manual zoom or pan turns it off. */
  const ajustado = useRef(true);
  const siguienteId = useRef(100);

  // ---------------------------------------------------------------- worker

  useEffect(() => {
    const w = new Worker(new URL('./limpieza.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<RespuestaLimpieza | PaletaSugerida>) => {
      const datos = event.data;
      if ('tipo' in datos && datos.tipo === 'paleta') {
        if (datos.id !== pedidoPaleta.current.id) return;
        setAjustandoPaleta(false);
        if (!datos.colores.length) {
          setPaletaLista(true);
          return;
        }
        const nueva: ColorEstudio[] = datos.colores.map((c) => ({
          id: siguienteId.current++,
          hex: rgbAHex(c.r, c.g, c.b),
          nombre: semillas.current[c.semilla]?.nombre ?? rgbAHex(c.r, c.g, c.b),
          bloqueado: false,
        }));
        if (pedidoPaleta.current.registrar) {
          empujarRef.current({
            tipo: 'estado',
            nombre: 'Recalcular paleta',
            antes: documento.current,
            despues: { paleta: nueva, ajustes: documento.current.ajustes },
            t: Date.now(),
          });
        }
        setPaleta(nueva);
        setSeleccion(nueva[0]?.id ?? 'fondo');
        setPaletaLista(true);
        return;
      }
      const r = datos as RespuestaLimpieza;
      if (r.id !== ultimoId.current) return;
      setProcesando(false);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setError(null);
      if (r.base) base.current = new Uint8ClampedArray(r.base);
      setResultado({
        rgba: new Uint8ClampedArray(r.rgba),
        labels: new Uint8Array(r.labels),
        conteos: r.conteos,
        zonas: r.zonas,
        zonasPequenas: r.zonasPequenas,
        ms: r.ms,
      });
    };
    worker.current = w;
    return () => w.terminate();
  }, []);

  // Decode the redraw once.
  useEffect(() => {
    let vivo = true;
    (async () => {
      const blob = await (await fetch(imagen)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      if (!vivo) return;
      original.current = data;
      base.current = data;
      overrides.current = new Uint8Array(canvas.width * canvas.height);
      const mensaje: MensajeLimpieza = { tipo: 'cargar', width: canvas.width, height: canvas.height, rgba: data.slice().buffer };
      worker.current?.postMessage(mensaje, [mensaje.rgba]);
      setTamano({ w: canvas.width, h: canvas.height });
      pedirPaleta(10, false);
    })().catch((causa) => setError(causa instanceof Error ? causa.message : String(causa)));
    return () => {
      vivo = false;
    };
  }, [imagen]);

  /** Fit the palette to the colours actually in the redraw (see sugerirPaleta). */
  function pedirPaleta(distanciaMin: number, registrar: boolean) {
    const id = pedidoPaleta.current.id + 1;
    pedidoPaleta.current = { id, registrar };
    setAjustandoPaleta(true);
    const mensaje: MensajeLimpieza = {
      tipo: 'sugerirPaleta',
      id,
      semillas: semillas.current.map((c) => hexARgb(c.hex)),
      distanciaMin,
    };
    worker.current?.postMessage(mensaje);
  }

  // Re-process whenever the document changes; debounced for sliders.
  useEffect(() => {
    if (!tamano || !worker.current || !paletaLista) return;
    const timer = window.setTimeout(() => {
      const id = ++ultimoId.current;
      setProcesando(true);
      const mensaje: MensajeLimpieza = {
        tipo: 'procesar',
        id,
        paleta: paleta.map((c): ColorPaleta => {
          const [r, g, b] = hexARgb(c.hex);
          return { id: c.id, r, g, b, bloqueado: c.bloqueado };
        }),
        ajustes,
        overrides: overrides.current.slice().buffer,
      };
      worker.current?.postMessage(mensaje, [mensaje.overrides]);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [tamano, paleta, ajustes, versionOverrides, paletaLista]);

  documento.current = { paleta, ajustes };

  // ---------------------------------------------------------------- drawing

  const dibujar = useCallback(() => {
    const canvas = lienzo.current;
    if (!canvas || !tamano) return;
    const ctx = canvas.getContext('2d')!;
    let datos: Uint8ClampedArray | null = null;
    if (verAntes || !resultado) datos = original.current;
    else if (aislar !== null) {
      // Everything except the isolated colour is dimmed to a dark grey.
      const etiqueta = aislar === -1 ? paleta.length : paleta.findIndex((c) => c.id === aislar);
      datos = new Uint8ClampedArray(resultado.rgba);
      for (let p = 0; p < resultado.labels.length; p++) {
        if (resultado.labels[p] === etiqueta) continue;
        const i = p * 4;
        datos[i] = datos[i] * 0.12 + 30;
        datos[i + 1] = datos[i + 1] * 0.12 + 33;
        datos[i + 2] = datos[i + 2] * 0.12 + 45;
        datos[i + 3] = 255;
      }
    } else datos = resultado.rgba;
    if (!datos) return;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(datos), tamano.w, tamano.h), 0, 0);
  }, [aislar, paleta, resultado, tamano, verAntes]);

  useEffect(dibujar, [dibujar]);

  /** Fits the image in the viewport, if the viewport has a size (it may be hidden). */
  const encajar = useCallback(() => {
    const nodo = visor.current;
    if (!nodo || !tamano || !nodo.clientWidth || !nodo.clientHeight) return;
    const s = Math.min(nodo.clientWidth / tamano.w, nodo.clientHeight / tamano.h) * 0.94;
    setVista({ s, x: (nodo.clientWidth - tamano.w * s) / 2, y: (nodo.clientHeight - tamano.h * s) / 2 });
  }, [tamano]);

  // The view follows the window (resizing, phone rotation, the step being
  // shown) until the user zooms or pans by hand; "Ajustar" goes back to that.
  useLayoutEffect(() => {
    const nodo = visor.current;
    if (!nodo || !tamano) return;
    const seguir = () => {
      if (ajustado.current) encajar();
    };
    seguir();
    const obs = new ResizeObserver(seguir);
    obs.observe(nodo);
    return () => obs.disconnect();
  }, [tamano, activo, encajar]);

  const ajustarVista = () => {
    ajustado.current = true;
    encajar();
  };

  const zoomEn = (px: number, py: number, factor: number) => {
    ajustado.current = false;
    setVista((v) => {
      const s = Math.min(40, Math.max(0.05, v.s * factor));
      const k = s / v.s;
      return { s, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
    });
  };

  // ---------------------------------------------------------------- history

  const empujar = (accion: Accion) => {
    const lista = historial.current.slice(0, puntero.current);
    const ultima = lista[lista.length - 1];
    if (
      accion.tipo === 'estado' &&
      ultima?.tipo === 'estado' &&
      accion.clave &&
      ultima.clave === accion.clave &&
      accion.t - ultima.t < 1500
    ) {
      // Coalesce a slider drag or colour-picker sweep into one step.
      lista[lista.length - 1] = { ...ultima, despues: accion.despues, t: accion.t };
    } else {
      lista.push(accion);
    }
    while (lista.length > MAX_HISTORIAL) lista.shift();
    historial.current = lista;
    puntero.current = lista.length;
    setVersionHistorial((v) => v + 1);
  };
  const empujarRef = useRef(empujar);
  empujarRef.current = empujar;

  const cambiarDocumento = (despues: Documento, nombre: string, clave?: string) => {
    empujar({ tipo: 'estado', nombre, antes: { paleta, ajustes }, despues, clave, t: Date.now() });
    setPaleta(despues.paleta);
    setAjustes(despues.ajustes);
  };

  const aplicar = (accion: Accion, sentido: 'deshacer' | 'rehacer') => {
    if (accion.tipo === 'pixeles') {
      const o = overrides.current;
      for (let k = 0; k < accion.indices.length; k++) {
        o[accion.indices[k]] = sentido === 'deshacer' ? accion.antes[k] : accion.despues;
      }
      setVersionOverrides((v) => v + 1);
    } else {
      const doc = sentido === 'deshacer' ? accion.antes : accion.despues;
      setPaleta(doc.paleta);
      setAjustes(doc.ajustes);
    }
  };

  const deshacer = () => {
    if (!puntero.current) return;
    puntero.current--;
    aplicar(historial.current[puntero.current], 'deshacer');
    setVersionHistorial((v) => v + 1);
  };

  const rehacer = () => {
    if (puntero.current >= historial.current.length) return;
    aplicar(historial.current[puntero.current], 'rehacer');
    puntero.current++;
    setVersionHistorial((v) => v + 1);
  };

  // ---------------------------------------------------------------- tools

  const aImagen = (clientX: number, clientY: number) => {
    const r = visor.current!.getBoundingClientRect();
    const px = clientX - r.left;
    const py = clientY - r.top;
    return { px, py, x: Math.floor((px - vista.x) / vista.s), y: Math.floor((py - vista.y) / vista.s) };
  };

  const dentro = (x: number, y: number) => tamano !== null && x >= 0 && y >= 0 && x < tamano.w && y < tamano.h;

  const valorSeleccion = () => (seleccion === 'fondo' ? OVERRIDE_FONDO : seleccion);

  const colorDeValor = (valor: number) =>
    valor === OVERRIDE_FONDO ? null : paleta.find((c) => c.id === valor)?.hex ?? '#ff00ff';

  /** Paint a disc into the edit layer and, for instant feedback, onto the canvas. */
  const pintarDisco = (cx: number, cy: number) => {
    const t = trazo.current;
    if (!t || !tamano) return;
    const r = Math.max(0.5, pincel / 2);
    const o = overrides.current;
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(tamano.h - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(tamano.w - 1, Math.ceil(cx + r)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue;
        const p = y * tamano.w + x;
        if (!t.mapa.has(p)) t.mapa.set(p, o[p]);
        o[p] = t.valor;
      }
    }
    const ctx = lienzo.current?.getContext('2d');
    if (!ctx) return;
    const color = colorDeValor(t.valor);
    ctx.save();
    if (!color && ajustes.fondo === 'transparente') ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = color ?? '#ffffff';
    ctx.beginPath();
    ctx.arc(cx + 0.5, cy + 0.5, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  const rellenar = (x: number, y: number) => {
    if (!resultado || !tamano) return;
    const { labels } = resultado;
    const W = tamano.w;
    const inicio = y * W + x;
    const objetivo = labels[inicio];
    const valor = valorSeleccion();
    const visto = new Uint8Array(labels.length);
    const pila = [inicio];
    visto[inicio] = 1;
    const indices: number[] = [];
    while (pila.length) {
      const p = pila.pop()!;
      indices.push(p);
      const px = p % W;
      const vecinos = [px > 0 ? p - 1 : -1, px < W - 1 ? p + 1 : -1, p - W, p + W];
      for (const q of vecinos) {
        if (q >= 0 && q < labels.length && !visto[q] && labels[q] === objetivo) {
          visto[q] = 1;
          pila.push(q);
        }
      }
    }
    const o = overrides.current;
    const arr = Int32Array.from(indices);
    const antes = new Uint8Array(arr.length);
    arr.forEach((p, k) => {
      antes[k] = o[p];
      o[p] = valor;
    });
    empujar({ tipo: 'pixeles', nombre: `Relleno (${arr.length.toLocaleString()} px)`, indices: arr, antes, despues: valor });
    setVersionOverrides((v) => v + 1);
  };

  /**
   * Background wand: everything connected to the clicked pixel whose colour
   * (in the denoised source) is within the tolerance of it becomes background.
   * Clears leftover fringe or a hole that should be transparent in one click.
   */
  const varitaFondo = (x: number, y: number) => {
    const src = base.current;
    if (!src || !tamano) return;
    const W = tamano.w;
    const total = tamano.w * tamano.h;
    const inicio = y * W + x;
    const r0 = src[inicio * 4], g0 = src[inicio * 4 + 1], b0 = src[inicio * 4 + 2];
    const tol2 = toleranciaVarita * toleranciaVarita;
    const parecido = (p: number) => {
      const i = p * 4;
      return (src[i] - r0) ** 2 + (src[i + 1] - g0) ** 2 + (src[i + 2] - b0) ** 2 <= tol2;
    };
    const visto = new Uint8Array(total);
    const pila = new Int32Array(total);
    let tope = 0;
    const indices: number[] = [];
    const visitar = (q: number) => {
      if (!visto[q] && parecido(q)) { visto[q] = 1; pila[tope++] = q; }
    };
    visitar(inicio);
    while (tope) {
      const p = pila[--tope];
      indices.push(p);
      const px = p % W;
      if (px > 0) visitar(p - 1);
      if (px < W - 1) visitar(p + 1);
      if (p >= W) visitar(p - W);
      if (p < total - W) visitar(p + W);
    }
    const o = overrides.current;
    const arr = Int32Array.from(indices);
    const antes = new Uint8Array(arr.length);
    arr.forEach((p, k) => {
      antes[k] = o[p];
      o[p] = OVERRIDE_FONDO;
    });
    empujar({ tipo: 'pixeles', nombre: `Varita de fondo (${arr.length.toLocaleString()} px)`, indices: arr, antes, despues: OVERRIDE_FONDO });
    setVersionOverrides((v) => v + 1);
  };

  const tomarColor = (x: number, y: number) => {
    const src = base.current;
    if (!src || !tamano) return;
    let r = 0, g = 0, b = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dentro(x + dx, y + dy)) continue;
        const i = ((y + dy) * tamano.w + x + dx) * 4;
        r += src[i]; g += src[i + 1]; b += src[i + 2]; n++;
      }
    }
    const hex = rgbAHex(r / n, g / n, b / n);
    const existente = paleta.find((c) => cerca(c.hex, hex));
    if (existente) {
      setSeleccion(existente.id);
      return;
    }
    const nuevo: ColorEstudio = { id: siguienteId.current++, hex, nombre: `Color ${paleta.length + 1}`, bloqueado: false };
    cambiarDocumento({ paleta: [...paleta, nuevo], ajustes }, `Añadir color ${hex}`);
    setSeleccion(nuevo.id);
  };

  const herramientaActiva: Herramienta = espacio ? 'mano' : herramienta;

  const alPresionar = (event: React.PointerEvent) => {
    if (!tamano) return;
    const p = aImagen(event.clientX, event.clientY);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    if (herramientaActiva === 'mano' || event.button === 1) {
      arrastre.current = { x: event.clientX, y: event.clientY };
      return;
    }
    if (!dentro(p.x, p.y)) return;
    if (herramientaActiva === 'cuentagotas') tomarColor(p.x, p.y);
    else if (herramientaActiva === 'relleno') rellenar(p.x, p.y);
    else if (herramientaActiva === 'varita') varitaFondo(p.x, p.y);
    else {
      trazo.current = {
        mapa: new Map(),
        valor: herramientaActiva === 'borrador' ? OVERRIDE_FONDO : valorSeleccion(),
        ultimo: { x: p.x, y: p.y },
      };
      pintarDisco(p.x, p.y);
    }
  };

  const alMover = (event: React.PointerEvent) => {
    const p = aImagen(event.clientX, event.clientY);
    setCursor(dentro(p.x, p.y) ? p : { ...p, x: -1, y: -1 });
    if (arrastre.current) {
      const dx = event.clientX - arrastre.current.x;
      const dy = event.clientY - arrastre.current.y;
      arrastre.current = { x: event.clientX, y: event.clientY };
      ajustado.current = false;
      setVista((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      return;
    }
    const t = trazo.current;
    if (t?.ultimo) {
      // Fill the gap between pointer events so fast strokes stay continuous.
      const pasos = Math.max(1, Math.ceil(Math.hypot(p.x - t.ultimo.x, p.y - t.ultimo.y) / Math.max(1, pincel / 4)));
      for (let k = 1; k <= pasos; k++) {
        pintarDisco(t.ultimo.x + ((p.x - t.ultimo.x) * k) / pasos, t.ultimo.y + ((p.y - t.ultimo.y) * k) / pasos);
      }
      t.ultimo = { x: p.x, y: p.y };
    }
  };

  const alSoltar = () => {
    arrastre.current = null;
    const t = trazo.current;
    trazo.current = null;
    if (!t || !t.mapa.size) return;
    const indices = Int32Array.from(t.mapa.keys());
    const antes = Uint8Array.from(t.mapa.values());
    empujar({
      tipo: 'pixeles',
      nombre: t.valor === OVERRIDE_FONDO ? `Borrar (${indices.length.toLocaleString()} px)` : `Pincel (${indices.length.toLocaleString()} px)`,
      indices,
      antes,
      despues: t.valor,
    });
    setVersionOverrides((v) => v + 1);
  };

  // Wheel zoom (non-passive, so the page does not scroll).
  useEffect(() => {
    const nodo = visor.current;
    if (!nodo) return;
    const alRodar = (event: WheelEvent) => {
      event.preventDefault();
      const r = nodo.getBoundingClientRect();
      zoomEn(event.clientX - r.left, event.clientY - r.top, Math.exp(-event.deltaY * 0.0015));
    };
    nodo.addEventListener('wheel', alRodar, { passive: false });
    return () => nodo.removeEventListener('wheel', alRodar);
  }, []);

  // Keyboard shortcuts, only while the Studio is on screen.
  useEffect(() => {
    if (!activo) return;
    const escribiendo = (e: KeyboardEvent) => (e.target as HTMLElement)?.closest('input, textarea, select');
    const abajo = (e: KeyboardEvent) => {
      if (escribiendo(e)) return;
      const ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) rehacer();
        else deshacer();
        return;
      }
      if (ctrl && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        rehacer();
        return;
      }
      if (ctrl) return;
      if (e.key === ' ') {
        e.preventDefault();
        setEspacio(true);
      }
      const teclas: Record<string, Herramienta> = { h: 'mano', i: 'cuentagotas', g: 'relleno', w: 'varita', b: 'pincel', e: 'borrador' };
      const t = teclas[e.key.toLowerCase()];
      if (t) setHerramienta(t);
      if (e.key.toLowerCase() === 'a') setVerAntes(true);
      if (e.key === '[') setPincel((v) => Math.max(1, Math.round(v / 1.25)));
      if (e.key === ']') setPincel((v) => Math.min(300, Math.round(v * 1.25) + 1));
      const nodo = visor.current;
      if (nodo && (e.key === '+' || e.key === '=')) zoomEn(nodo.clientWidth / 2, nodo.clientHeight / 2, 1.4);
      if (nodo && e.key === '-') zoomEn(nodo.clientWidth / 2, nodo.clientHeight / 2, 1 / 1.4);
      if (e.key === '0') ajustarVista();
    };
    const arriba = (e: KeyboardEvent) => {
      if (e.key === ' ') setEspacio(false);
      if (e.key.toLowerCase() === 'a') setVerAntes(false);
    };
    window.addEventListener('keydown', abajo);
    window.addEventListener('keyup', arriba);
    return () => {
      window.removeEventListener('keydown', abajo);
      window.removeEventListener('keyup', arriba);
    };
  });

  // ---------------------------------------------------------------- output

  const aPng = () =>
    new Promise<Blob>((resolve, reject) => {
      if (!resultado || !tamano) return reject(new Error('Aún no hay resultado.'));
      const c = document.createElement('canvas');
      c.width = tamano.w;
      c.height = tamano.h;
      c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(resultado.rgba), tamano.w, tamano.h), 0, 0);
      c.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No se pudo crear el PNG.'))), 'image/png');
    });

  const exportar = async () => {
    const blob = await aPng();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'logo-limpio.png';
    a.click();
    URL.revokeObjectURL(url);
  };

  const continuar = async () => {
    try {
      const blob = await aPng();
      onContinuar(blob, paleta.length + (ajustes.fondo === 'blanco' ? 1 : 0));
    } catch (causa) {
      setError(causa instanceof Error ? causa.message : String(causa));
    }
  };

  // ---------------------------------------------------------------- derived

  const total = tamano ? tamano.w * tamano.h : 1;
  const bajoCursor = useMemo(() => {
    if (!cursor || cursor.x < 0 || !resultado || !tamano) return null;
    const l = resultado.labels[cursor.y * tamano.w + cursor.x];
    if (l === paleta.length) return { nombre: 'Fondo', hex: ajustes.fondo === 'blanco' ? '#ffffff' : 'transparente' };
    const c = paleta[l];
    return c ? { nombre: c.nombre, hex: c.hex } : null;
  }, [ajustes.fondo, cursor, paleta, resultado, tamano]);

  const herramientas: { id: Herramienta; icono: React.ReactNode; nombre: string; tecla: string }[] = [
    { id: 'mano', icono: <HandIcon />, nombre: 'Mano (mover)', tecla: 'H / Espacio' },
    { id: 'cuentagotas', icono: <PipetteIcon />, nombre: 'Cuentagotas: añade el color a la paleta', tecla: 'I' },
    { id: 'relleno', icono: <PaintBucketIcon />, nombre: 'Relleno: cambia una zona al color elegido', tecla: 'G' },
    { id: 'varita', icono: <WandSparklesIcon />, nombre: 'Varita de fondo: convierte en fondo una zona de color parecido', tecla: 'W' },
    { id: 'pincel', icono: <BrushIcon />, nombre: 'Pincel con el color elegido', tecla: 'B' },
    { id: 'borrador', icono: <EraserIcon />, nombre: 'Borrador: pinta fondo', tecla: 'E' },
  ];

  useImperativeHandle(ref, () => ({ continuar }));
  const listo = Boolean(resultado) && !procesando;
  useEffect(() => onEstado?.({ listo }), [listo, onEstado]);

  const historialVisible = historial.current.slice(0, puntero.current).slice(-12).reverse();
  const usaPincel = herramientaActiva === 'pincel' || herramientaActiva === 'borrador';

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground md:flex-row">
        {/* -------------------------------------------------- side panel */}
        <aside className="order-2 max-h-[48%] min-h-0 w-full shrink-0 space-y-5 overflow-y-auto overscroll-contain border-t border-border bg-card p-4 text-xs md:order-1 md:max-h-none md:w-[340px] md:border-r md:border-t-0 xl:w-[370px]">
          {herramientaActiva === 'varita' && (
            <Seccion titulo="Varita de fondo">
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min={5}
                  max={120}
                  value={toleranciaVarita}
                  onChange={(e) => setToleranciaVarita(Number(e.target.value))}
                  className="flex-1 accent-primary"
                />
                <span className="w-12 text-right font-mono">{toleranciaVarita}</span>
              </div>
              <p className="mt-1 text-muted-foreground">
                Clic en un resto de fondo: toda la zona conectada de color parecido pasa a ser fondo. Más tolerancia = abarca colores más
                distintos.
              </p>
            </Seccion>
          )}

          {usaPincel && (
            <Seccion titulo="Pincel">
              <div className="flex items-center gap-2">
                <input type="range" min={1} max={200} value={pincel} onChange={(e) => setPincel(Number(e.target.value))} className="flex-1 accent-primary" />
                <span className="w-12 text-right font-mono">{pincel}px</span>
              </div>
              <p className="mt-1 text-muted-foreground">Teclas [ y ] para cambiar el tamaño.</p>
            </Seccion>
          )}

          <Seccion
            titulo={`Paleta (${paleta.length} colores)`}
            extra={
              <button type="button" onClick={() => setHerramienta('cuentagotas')} className="text-primary hover:underline">
                <PipetteIcon className="inline size-3.5" /> Cuentagotas
              </button>
            }
          >
            <ul className="space-y-1">
              {paleta.map((c, i) => {
                const pct = resultado ? (resultado.conteos[i] / total) * 100 : 0;
                return (
                  <li
                    key={c.id}
                    onClick={() => setSeleccion(c.id)}
                    className={clsx(
                      'flex cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1',
                      seleccion === c.id ? 'bg-brand-muted ring-1 ring-primary/60' : 'hover:bg-accent',
                    )}
                  >
                    <input
                      type="color"
                      value={c.hex}
                      title="Cambiar este color en todo el logo"
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        cambiarDocumento(
                          { ajustes, paleta: paleta.map((x) => (x.id === c.id ? { ...x, hex: e.target.value } : x)) },
                          `Recolorear ${c.nombre}`,
                          `color-${c.id}`,
                        )
                      }
                      className="h-6 w-6 shrink-0 cursor-pointer rounded-sm border-0 bg-transparent p-0"
                    />
                    <input
                      value={c.nombre}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) =>
                        cambiarDocumento(
                          { ajustes, paleta: paleta.map((x) => (x.id === c.id ? { ...x, nombre: e.target.value } : x)) },
                          'Renombrar color',
                          `nombre-${c.id}`,
                        )
                      }
                      className="min-w-0 flex-1 bg-transparent outline-hidden focus:underline"
                    />
                    <span className="w-10 text-right font-mono text-muted-foreground">{pct >= 0.1 ? `${pct.toFixed(1)}%` : '—'}</span>
                    <BotonIcono
                      titulo={aislar === c.id ? 'Dejar de aislar' : 'Aislar: ver solo este color'}
                      activo={aislar === c.id}
                      onClick={() => setAislar(aislar === c.id ? null : c.id)}
                    >
                      <ScanEyeIcon className="size-3.5" />
                    </BotonIcono>
                    <BotonIcono
                      titulo={c.bloqueado ? 'Desbloquear' : 'Bloquear: la limpieza no elimina sus detalles pequeños'}
                      activo={c.bloqueado}
                      onClick={() =>
                        cambiarDocumento(
                          { ajustes, paleta: paleta.map((x) => (x.id === c.id ? { ...x, bloqueado: !x.bloqueado } : x)) },
                          `${c.bloqueado ? 'Desbloquear' : 'Bloquear'} ${c.nombre}`,
                        )
                      }
                    >
                      {c.bloqueado ? <LockIcon className="size-3.5" /> : <LockOpenIcon className="size-3.5" />}
                    </BotonIcono>
                    <BotonIcono
                      titulo="Quitar: sus píxeles pasan al color más parecido"
                      disabled={paleta.length <= 1}
                      onClick={() => {
                        cambiarDocumento({ ajustes, paleta: paleta.filter((x) => x.id !== c.id) }, `Quitar ${c.nombre}`);
                        if (seleccion === c.id) setSeleccion('fondo');
                        if (aislar === c.id) setAislar(null);
                      }}
                    >
                      <XIcon className="size-3.5" />
                    </BotonIcono>
                  </li>
                );
              })}
              <li
                onClick={() => setSeleccion('fondo')}
                className={clsx(
                  'flex cursor-pointer items-center gap-2 rounded-sm px-1.5 py-1',
                  seleccion === 'fondo' ? 'bg-primary/15 ring-1 ring-primary/60' : 'hover:bg-card',
                )}
              >
                <span className="h-6 w-6 shrink-0 rounded-sm" style={{ background: 'repeating-conic-gradient(#94a3b8 0 25%, #f8fafc 0 50%) 0 0 / 8px 8px' }} />
                <span className="flex-1 text-foreground/90">Fondo</span>
                <span className="w-10 text-right font-mono text-muted-foreground">
                  {resultado ? `${((resultado.conteos[paleta.length] / total) * 100).toFixed(1)}%` : '—'}
                </span>
                <BotonIcono titulo="Aislar el fondo" activo={aislar === -1} onClick={() => setAislar(aislar === -1 ? null : -1)}>
                  <ScanEyeIcon className="size-3.5" />
                </BotonIcono>
              </li>
            </ul>
            <p className="mt-2 text-muted-foreground">
              Clic en un color para usarlo con el relleno o el pincel. Cambiar el muestrario recolorea todo el logo.
            </p>
            <div className="mt-3 rounded-sm border border-border p-2">
              <div className="flex justify-between">
                <span className="text-foreground/90">Separación entre colores</span>
                <span className="font-mono text-muted-foreground">ΔE {separacion}</span>
              </div>
              <input
                type="range"
                min={4}
                max={30}
                step={1}
                value={separacion}
                onChange={(e) => setSeparacion(Number(e.target.value))}
                className="w-full accent-primary"
              />
              <p className="text-muted-foreground">Más alto = menos colores (se fusionan los parecidos).</p>
              <button
                type="button"
                disabled={ajustandoPaleta}
                onClick={() => pedirPaleta(separacion, true)}
                title="Vuelve a calcular la paleta a partir del redibujo. Los retoques hechos con colores que desaparezcan vuelven a la limpieza automática."
                className="mt-1 text-primary hover:underline disabled:opacity-40"
              >
                {ajustandoPaleta ? 'Calculando…' : '↻ Recalcular paleta desde la imagen'}
              </button>
            </div>
          </Seccion>

          <Seccion titulo="Limpieza automática">
            <Control
              etiqueta="Quitar grano"
              valor={ajustes.grano === 0 ? 'no' : `${ajustes.grano} pasada${ajustes.grano > 1 ? 's' : ''}`}
              ayuda="Suaviza el ruido dentro de cada color sin mover los bordes."
            >
              <input
                type="range"
                min={0}
                max={3}
                step={1}
                value={ajustes.grano}
                onChange={(e) => cambiarDocumento({ paleta, ajustes: { ...ajustes, grano: Number(e.target.value) } }, 'Quitar grano', 'grano')}
                className="w-full accent-primary"
              />
            </Control>
            <Control
              etiqueta="Detalle mínimo"
              valor={`${ajustes.detalleMin} px`}
              ayuda="Las manchas más pequeñas se funden con el color que las rodea. Bloquea un color para proteger sus detalles."
            >
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(Math.sqrt(ajustes.detalleMin / 2000) * 100)}
                onChange={(e) => {
                  const v = Math.round(((Number(e.target.value) / 100) ** 2) * 2000);
                  cambiarDocumento({ paleta, ajustes: { ...ajustes, detalleMin: v } }, 'Detalle mínimo', 'detalle');
                }}
                className="w-full accent-primary"
              />
            </Control>
            <Control
              etiqueta="Tolerancia del fondo exterior"
              valor={`ΔE ${ajustes.toleranciaFondo}`}
              ayuda="Cuánto puede diferir del fondo un píxel del borde exterior y seguir siendo fondo. El blanco de dentro del logo no se toca."
            >
              <input
                type="range"
                min={0}
                max={60}
                step={1}
                value={ajustes.toleranciaFondo}
                onChange={(e) =>
                  cambiarDocumento({ paleta, ajustes: { ...ajustes, toleranciaFondo: Number(e.target.value) } }, 'Tolerancia del fondo', 'tolfondo')
                }
                className="w-full accent-primary"
              />
            </Control>
            <Control
              etiqueta="Quitar halo"
              valor={ajustes.halo === 0 ? 'no' : `${ajustes.halo} px`}
              ayuda="Elimina las líneas finas del color del fondo pegadas al borde exterior del logo (como «Eliminar halo» de Photoshop). 1 px suele bastar."
            >
              <input
                type="range"
                min={0}
                max={3}
                step={1}
                value={ajustes.halo}
                onChange={(e) => cambiarDocumento({ paleta, ajustes: { ...ajustes, halo: Number(e.target.value) } }, 'Quitar halo', 'halo')}
                className="w-full accent-primary"
              />
            </Control>
            <div className="mt-3 flex items-center gap-4">
              <span className="text-muted-foreground">Fondo</span>
              {(['blanco', 'transparente'] as const).map((f) => (
                <label key={f} className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="fondo"
                    className="accent-primary"
                    checked={ajustes.fondo === f}
                    onChange={() => cambiarDocumento({ paleta, ajustes: { ...ajustes, fondo: f } }, `Fondo ${f}`)}
                  />
                  {f === 'blanco' ? 'Blanco' : 'Transparente'}
                </label>
              ))}
            </div>
          </Seccion>

          {resultado && resultado.zonasPequenas > 0 && (
            <p className="rounded-sm border border-warning/40 bg-warning-muted px-3 py-2 text-warning">
              <AlertTriangleIcon className="me-1 inline size-3.5 align-[-2px]" /> Quedan {resultado.zonasPequenas} zonas de menos de 50 px. Si son motas, sube «Detalle mínimo»; si son detalles
              buenos, bloquea su color.
            </p>
          )}

          <Seccion titulo="Historial">
            {historialVisible.length === 0 ? (
              <p className="text-muted-foreground">Aún no hay cambios.</p>
            ) : (
              <ol className="space-y-0.5 text-muted-foreground">
                {historialVisible.map((a, i) => (
                  <li key={i} className={i === 0 ? 'text-foreground' : undefined}>
                    · {a.nombre}
                  </li>
                ))}
              </ol>
            )}
          </Seccion>
        </aside>
      <div className="order-1 flex min-h-0 min-w-0 flex-1 flex-col md:order-2">
      {/* ---------------------------------------------------- top bar */}
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs">
        <h2 className="mr-2 text-sm font-semibold">Estudio de limpieza</h2>
        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="icon-sm" onClick={deshacer} disabled={!puntero.current} title="Deshacer (Ctrl+Z)" aria-label="Deshacer">
            <Undo2Icon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            onClick={rehacer}
            disabled={puntero.current >= historial.current.length}
            title="Rehacer (Ctrl+Y)"
            aria-label="Rehacer"
          >
            <Redo2Icon />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onPointerDown={() => setVerAntes(true)}
            onPointerUp={() => setVerAntes(false)}
            onPointerLeave={() => setVerAntes(false)}
            title="Mantén pulsado (o la tecla A) para ver el redibujo sin limpiar"
            className={clsx(verAntes && 'border-warning bg-warning/20')}
          >
            <EyeIcon />
            Ver antes
          </Button>
          <Button variant="outline" size="sm" onClick={() => void exportar()} disabled={!resultado}>
            <DownloadIcon />
            Exportar PNG
          </Button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* -------------------------------------------------- toolbar */}
        <nav className="flex shrink-0 gap-1 border-b border-border p-1.5 md:flex-col md:border-b-0 md:border-r" aria-label="Herramientas">
          {herramientas.map((h) => (
            <button
              key={h.id}
              type="button"
              title={`${h.nombre} (${h.tecla})`}
              aria-label={h.nombre}
              onClick={() => setHerramienta(h.id)}
              className={clsx(
                'flex h-10 w-10 items-center justify-center rounded-md transition focus-ring [&_svg]:size-[18px]',
                herramientaActiva === h.id ? 'bg-brand-muted text-primary ring-1 ring-primary/60' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              {h.icono}
            </button>
          ))}
          <div className="mx-1 my-1 h-px w-8 bg-muted md:mx-auto" />
          <span
            title={`Color activo: ${seleccion === 'fondo' ? 'Fondo' : paleta.find((c) => c.id === seleccion)?.nombre}`}
            className="mx-auto h-8 w-8 rounded-md border-2 border-foreground/30"
            style={{
              background:
                seleccion === 'fondo'
                  ? 'repeating-conic-gradient(#94a3b8 0 25%, #f8fafc 0 50%) 0 0 / 10px 10px'
                  : paleta.find((c) => c.id === seleccion)?.hex,
            }}
          />
        </nav>

        {/* -------------------------------------------------- canvas */}
        <div
          ref={visor}
          onPointerDown={alPresionar}
          onPointerMove={alMover}
          onPointerUp={alSoltar}
          onPointerCancel={alSoltar}
          onPointerLeave={() => setCursor(null)}
          className={clsx(
            'relative min-h-[40vh] flex-1 touch-none overflow-hidden',
            fondosVista[fondoVista],
            herramientaActiva === 'mano' ? 'cursor-grab active:cursor-grabbing' : usaPincel ? 'cursor-none' : 'cursor-crosshair',
          )}
        >
          {tamano && (
            <canvas
              ref={lienzo}
              width={tamano.w}
              height={tamano.h}
              className="absolute left-0 top-0 origin-top-left shadow-2xl"
              style={{
                transform: `translate(${vista.x}px, ${vista.y}px) scale(${vista.s})`,
                imageRendering: vista.s >= 3 ? 'pixelated' : 'auto',
              }}
            />
          )}
          {usaPincel && cursor && cursor.x >= 0 && (
            <div
              className="pointer-events-none absolute rounded-full border border-white mix-blend-difference"
              style={{
                width: pincel * vista.s,
                height: pincel * vista.s,
                left: cursor.px - (pincel * vista.s) / 2,
                top: cursor.py - (pincel * vista.s) / 2,
              }}
            />
          )}
          {(procesando || !resultado) && (
            <span className="pointer-events-none absolute right-3 top-3 flex items-center gap-2 rounded-sm bg-background/80 px-2 py-1 text-xs">
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              Limpiando…
            </span>
          )}
          {verAntes && (
            <span className="pointer-events-none absolute left-3 top-3 rounded-sm bg-warning px-2 py-1 text-xs font-semibold text-warning-foreground">
              ANTES (redibujo sin limpiar)
            </span>
          )}
          {aislar !== null && !verAntes && (
            <span className="pointer-events-none absolute left-3 top-3 rounded-sm bg-primary/90 px-2 py-1 text-xs font-semibold">
              Aislando: {aislar === -1 ? 'Fondo' : paleta.find((c) => c.id === aislar)?.nombre}
            </span>
          )}
          {error && <p className="absolute bottom-3 left-3 rounded-sm bg-danger-muted px-3 py-2 text-xs text-danger">{error}</p>}
        </div>

      </div>

      {/* ---------------------------------------------------- status bar */}
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
        <span className="flex items-center gap-0.5 font-sans">
          <BotonBarra etiqueta="Alejar" onClick={() => visor.current && zoomEn(visor.current.clientWidth / 2, visor.current.clientHeight / 2, 1 / 1.4)}>
            <ZoomOutIcon />
          </BotonBarra>
          <span className="w-11 text-center font-mono">{Math.round(vista.s * 100)}%</span>
          <BotonBarra etiqueta="Acercar" onClick={() => visor.current && zoomEn(visor.current.clientWidth / 2, visor.current.clientHeight / 2, 1.4)}>
            <ZoomInIcon />
          </BotonBarra>
          <BotonBarra etiqueta="Ajustar a la pantalla" onClick={ajustarVista}>
            <MaximizeIcon />
          </BotonBarra>
        </span>
        <span className="flex items-center gap-1" title="Fondo de revisión: solo cambia la vista. Sobre negro o magenta los restos blancos saltan a la vista.">
          Ver sobre:
          {(Object.keys(fondosVista) as FondoVista[]).map((f) => (
            <button
              key={f}
              type="button"
              aria-label={`Ver sobre ${f}`}
              onClick={() => setFondoVista(f)}
              className={clsx('h-4 w-4 rounded-xs border', fondoVista === f ? 'border-primary ring-1 ring-primary' : 'border-foreground/30', fondosVista[f])}
            />
          ))}
        </span>
        {cursor && cursor.x >= 0 && (
          <span>
            x {cursor.x} · y {cursor.y}
            {bajoCursor && (
              <>
                {' · '}
                <span className="inline-block h-2.5 w-2.5 rounded-xs align-middle" style={{ background: bajoCursor.hex.startsWith('#') ? bajoCursor.hex : 'transparent' }} /> {bajoCursor.nombre}{' '}
                {bajoCursor.hex}
              </>
            )}
          </span>
        )}
        {resultado && (
          <span className="ml-auto">
            {paleta.length} colores · {resultado.zonas.toLocaleString()} zonas · {Math.round(resultado.ms)} ms
          </span>
        )}
      </footer>
      </div>
    </div>
  );
});

export default Estudio;

function Seccion({ titulo, extra, children }: { titulo: string; extra?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold uppercase tracking-wide text-muted-foreground">{titulo}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}

function Control({ etiqueta, valor, ayuda, children }: { etiqueta: string; valor: string; ayuda: string; children: React.ReactNode }) {
  return (
    <div className="mb-3">
      <div className="flex justify-between">
        <span className="font-medium text-foreground">{etiqueta}</span>
        <span className="font-mono text-muted-foreground">{valor}</span>
      </div>
      {children}
      <p className="text-muted-foreground">{ayuda}</p>
    </div>
  );
}

function BotonIcono({
  titulo,
  activo,
  disabled,
  onClick,
  children,
}: {
  titulo: string;
  activo?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={titulo}
      aria-label={titulo}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={clsx('w-5 shrink-0 text-center disabled:opacity-20', activo ? 'text-primary' : 'text-muted-foreground hover:text-foreground')}
    >
      {children}
    </button>
  );
}
