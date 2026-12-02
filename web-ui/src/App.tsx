import React, { ChangeEvent, DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  CropIcon,
  DownloadIcon,
  EraserIcon,
  EyeIcon,
  FlaskConicalIcon,
  FocusIcon,
  FolderOpenIcon,
  ImageUpIcon,
  LightbulbIcon,
  Loader2Icon,
  PenToolIcon,
  PlusIcon,
  ScanSearchIcon,
  ShirtIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  UserIcon,
  WandSparklesIcon,
  XIcon,
  ZoomInIcon,
} from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ThemeToggle } from '@/components/ui/theme-toggle';

import type { VectorizeReport, VectorizeRequest, VectorizeResponse } from './vectorizer.worker';
import type { Raster } from './imageTools';
import AnalysisPanel, { EstadoAnalisis, Resaltado } from './AnalysisPanel';
import { Caja, ResultadoAnalisis, normalizarResultado } from './analysis';
import {
  MetaProyecto,
  borrarProyecto,
  crearMiniatura,
  fechaRelativa,
  guardarProyecto,
  huellaArchivo,
  leerDatos,
  leerMeta,
  listarProyectos,
  recuperarDelServidor,
} from './proyectos';
import RedrawPanel from './RedrawPanel';
import Visor from './Visor';
import { CabeceraPanel, Espacio, SeccionPanel } from './Espacio';
import Estudio, { EstudioRef } from './Estudio';
import Enderezar, { EnderezarRef, ResultadoEnderezado } from './Enderezar';
import PanelAdmin from './admin/PanelAdmin';
import { type UsuarioAdmin, sesionActual } from './admin/api';
import type { Version } from './redraw';
import { aplanar, configurarSimulacion, crearLogoEjemplo, resultadoEjemplo } from './simulacion';
import { useApariencia, valoresActuales } from './configuracion';

/**
 * Longest edge we hand to the engine, in pixels.
 *
 * Coverage is held as one full-canvas float field per palette colour, so memory
 * grows as `width * height * colours`. At 2048px with eight colours that is about
 * 150MB, which wasm32 handles; 4096px would be four times that and would fail on
 * mobile. Larger input is downscaled, and the page says so.
 */
const MAX_DIMENSION = 2048;

type Mode = 'auto' | 'logo' | 'poster' | 'pixel';

interface Options {
  colors: number;
  detail: number;
  smoothness: number;
  tolerance: number;
  mode: Mode;
}

/** Trace settings to start from: the defaults set in the developer panel. */
function opcionesIniciales(): Options {
  const t = valoresActuales().trazado;
  return { colors: t.colores, detail: t.detalle, smoothness: t.suavidad, tolerance: t.tolerancia, mode: t.modo };
}

/** Engine presets, now an advanced choice: the analysis and the Studio do the real work. */
const modos: { id: Mode; nombre: string; opciones: Partial<Options> }[] = [
  { id: 'auto', nombre: 'Automático', opciones: { detail: 0.6, smoothness: 0.5, tolerance: 1.5 } },
  { id: 'logo', nombre: 'Logo (curvas limpias)', opciones: { detail: 0.65, smoothness: 0.72, tolerance: 1.4 } },
  { id: 'poster', nombre: 'Ilustración (más detalle)', opciones: { detail: 0.85, smoothness: 0.45, tolerance: 1.5 } },
  { id: 'pixel', nombre: 'Pixel art (bordes exactos)', opciones: { detail: 1, smoothness: 0, tolerance: 0.5 } },
];

// ------------------------------------------------------------------ wizard

type Paso = 'subir' | 'analizar' | 'enderezar' | 'redibujar' | 'limpiar' | 'vectorizar';

const PASOS: { id: Paso; nombre: string }[] = [
  { id: 'subir', nombre: 'Subir' },
  { id: 'analizar', nombre: 'Analizar' },
  { id: 'enderezar', nombre: 'Enderezar' },
  { id: 'redibujar', nombre: 'Redibujar' },
  { id: 'limpiar', nombre: 'Limpiar' },
  { id: 'vectorizar', nombre: 'Vectorizar' },
];

/** Each step has its own address, so the browser's back button walks the wizard. */
function pasoDelHash(): Paso | null {
  const id = window.location.hash.replace(/^#\/?/, '');
  return PASOS.some((p) => p.id === id) ? (id as Paso) : null;
}

interface Decoded {
  raster: Raster;
  originalWidth: number;
  originalHeight: number;
}

/**
 * Decode with the browser's own decoders and downscale if needed. Every format
 * the browser reads is supported, and no image codec is compiled into the wasm.
 */
async function decode(file: Blob): Promise<Decoded> {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = Math.min(1, MAX_DIMENSION / longest);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    bitmap.close();
    throw new Error('Este navegador no ofrece un contexto de canvas 2D.');
  }
  context.drawImage(bitmap, 0, 0, width, height);
  const originalWidth = bitmap.width;
  const originalHeight = bitmap.height;
  bitmap.close();
  // getImageData hands back straight (non-premultiplied) RGBA, as the engine expects.
  const { data } = context.getImageData(0, 0, width, height);
  return { raster: { width, height, data }, originalWidth, originalHeight };
}

/** What the vector step traces, and where it came from. */
interface EntradaVector extends Decoded {
  url: string;
  titulo: string;
  origen: 'original' | 'redibujo' | 'limpia';
}

const CLAVE_MODO_DISENO = 'vectorizador:modo-diseno';

/** Browser preferences are a convenience: blocked storage just means defaults. */
function leerAjuste(clave: string): string | null {
  try {
    return localStorage.getItem(clave);
  } catch {
    return null;
  }
}

function guardarAjuste(clave: string, valor: string) {
  try {
    localStorage.setItem(clave, valor);
  } catch {
    // Ignored: see leerAjuste.
  }
}

function leerComoDataUrl(archivo: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(String(lector.result));
    lector.onerror = () => reject(lector.error);
    lector.readAsDataURL(archivo);
  });
}

function formatBytes(count: number) {
  if (count < 1024) return `${count} B`;
  if (count < 1024 * 1024) return `${(count / 1024).toFixed(1)} KB`;
  return `${(count / (1024 * 1024)).toFixed(1)} MB`;
}

export default function App() {
  // ---------------------------------------------------------------- state
  const [paso, setPaso] = useState<Paso>(() => pasoDelHash() ?? 'subir');
  /** `#/admin` shows the developer panel over the wizard, which keeps its state underneath. */
  const [vistaAdmin, setVistaAdmin] = useState(() => window.location.hash === '#/admin');
  const [usuarioAdmin, setUsuarioAdmin] = useState<UsuarioAdmin | null>(null);
  /**
   * Customers see results only: no prices, no model names, no mention of how it
   * works. Costs and technical details are shown to the administrator alone.
   */
  const esAdminReal = usuarioAdmin?.rol === 'admin';
  /** The administrator can preview exactly what a customer sees, without signing out. */
  const [verComoCliente, setVerComoCliente] = useState(false);
  const esAdmin = esAdminReal && !verComoCliente;
  /**
   * Design mode (administrator only): every step open and the two paid calls
   * answered locally (simulacion.ts), to review screens without spending.
   */
  const [modoDiseno, setModoDiseno] = useState(() => leerAjuste(CLAVE_MODO_DISENO) === '1');
  const [fallarSimulado, setFallarSimulado] = useState(false);
  /** Name, tagline and logo set in Panel de desarrollador → Apariencia. */
  const marca = useApariencia();
  const simular = esAdminReal && modoDiseno;
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const [analisis, setAnalisis] = useState<ResultadoAnalisis | null>(null);
  const [estadoAnalisis, setEstadoAnalisis] = useState<EstadoAnalisis>('sin-imagen');
  const [resaltado, setResaltado] = useState<Resaltado>(null);
  const [pedidoAnalisis, setPedidoAnalisis] = useState(0);

  const [enderezada, setEnderezada] = useState<ResultadoEnderezado | null>(null);
  const [estadoEnderezar, setEstadoEnderezar] = useState({ valido: true, aplicando: false });

  const [versiones, setVersiones] = useState<Version[]>([]);
  const [elegida, setElegida] = useState<number | null>(null);
  const [estudioListo, setEstudioListo] = useState(false);
  const [pasando, setPasando] = useState(false);

  const [entrada, setEntrada] = useState<EntradaVector | null>(null);
  const [options, setOptions] = useState<Options>(opcionesIniciales);
  const [report, setReport] = useState<VectorizeReport | null>(null);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [descargado, setDescargado] = useState(false);

  // Projects: everything paid for is saved automatically (see proyectos.ts).
  const [proyectoId, setProyectoId] = useState<string | null>(null);
  const [proyectos, setProyectos] = useState<MetaProyecto[]>([]);
  const [guardado, setGuardado] = useState<'guardando' | 'guardado' | 'error' | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [pasoPendiente, setPasoPendiente] = useState<Paso | null>(null);
  const metaActual = useRef<{ creado: number; miniatura: string } | null>(null);
  /** Step in the address bar when the page loaded, before any redirect. */
  const pasoAlCargar = useRef(pasoDelHash());
  /** Reloading on a later step reopens the latest project first: don't bounce to «Subir» meanwhile. */
  const [reabriendo, setReabriendo] = useState(() => Boolean(pasoAlCargar.current && pasoAlCargar.current !== 'subir'));

  const worker = useRef<Worker | null>(null);
  const nextId = useRef(0);
  const latestId = useRef(0);
  const enderezarRef = useRef<EnderezarRef | null>(null);
  const estudioRef = useRef<EstudioRef | null>(null);

  const listo = estadoAnalisis === 'listo' && analisis !== null;
  const captura = listo ? analisis!.analisis.captura : null;
  const fotoEnAngulo = Boolean(captura?.es_foto && captura.perspectiva !== 'ninguna');
  const elegidaImagen = versiones.find((v) => v.id === elegida)?.imagen ?? null;

  // ---------------------------------------------------------------- navigation

  const disponible = (p: Paso): boolean => {
    if (simular) return true;
    switch (p) {
      case 'subir':
        return true;
      case 'analizar':
        return file !== null;
      case 'enderezar':
      case 'redibujar':
        return listo;
      case 'limpiar':
        return elegidaImagen !== null;
      case 'vectorizar':
        return entrada !== null;
    }
  };

  const hecho = (p: Paso): boolean => {
    switch (p) {
      case 'subir':
        return file !== null;
      case 'analizar':
        return listo;
      case 'enderezar':
        return enderezada !== null;
      case 'redibujar':
        return elegidaImagen !== null;
      case 'limpiar':
        return entrada?.origen === 'limpia';
      case 'vectorizar':
        return descargado;
    }
  };

  const irA = useCallback((p: Paso) => {
    if (window.location.hash !== `#/${p}`) window.location.hash = `#/${p}`;
    else setPaso(p);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const sincronizar = () => {
      const admin = window.location.hash === '#/admin';
      setVistaAdmin(admin);
      if (!admin) setPaso(pasoDelHash() ?? 'subir');
    };
    window.addEventListener('hashchange', sincronizar);
    return () => window.removeEventListener('hashchange', sincronizar);
  }, []);

  // The paid calls read this before every request (see simulacion.ts).
  configurarSimulacion({ activo: simular, fallar: fallarSimulado });

  useEffect(() => {
    guardarAjuste(CLAVE_MODO_DISENO, modoDiseno ? '1' : '0');
  }, [modoDiseno]);

  // Switching design mode on or off starts from a clean desk, so simulated
  // results never end up in a real (paid) redraw. Turning it on is done by
  // hand (cambiarModoDiseno); it can go off by hand or by signing out.
  const simularAntes = useRef(simular);
  useEffect(() => {
    const antes = simularAntes.current;
    simularAntes.current = simular;
    if (antes && !simular) {
      vaciarLienzo();
      irA('subir');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simular]);

  function cambiarModoDiseno(activar: boolean) {
    setModoDiseno(activar);
    setFallarSimulado(false);
    if (activar) {
      vaciarLienzo();
      irA('subir');
    }
  }

  // Whether an administrator is signed in (shows admin-only tools in the wizard).
  useEffect(() => {
    void sesionActual()
      .then((s) => setUsuarioAdmin(s.usuario))
      .catch(() => setUsuarioAdmin(null));
  }, []);

  // Never show a step whose prerequisites are missing (e.g. a reload on
  // #/limpiar with no image): fall back to the furthest step that is available.
  useEffect(() => {
    if (vistaAdmin || reabriendo || disponible(paso)) return;
    const orden = PASOS.map((p) => p.id);
    const respaldo = orden.slice(0, orden.indexOf(paso)).reverse().find(disponible) ?? 'subir';
    window.history.replaceState(null, '', `#/${respaldo}`);
    setPaso(respaldo);
  });

  // ---------------------------------------------------------------- vector engine

  useEffect(() => {
    const instance = new Worker(new URL('./vectorizer.worker.ts', import.meta.url), { type: 'module' });
    instance.onmessage = (event: MessageEvent<VectorizeResponse>) => {
      const message = event.data;
      // Options can change while a run is in flight; only the newest counts.
      if (message.id !== latestId.current) return;
      if (message.ok) {
        setReport(message.report);
        setElapsedMs(message.elapsedMs);
        setError(null);
      } else {
        setReport(null);
        setError(message.error);
      }
      setBusy(false);
    };
    instance.onerror = (event) => {
      setError(event.message || 'El vectorizador no pudo arrancar.');
      setBusy(false);
    };
    worker.current = instance;
    return () => instance.terminate();
  }, []);

  // Trace whenever the input or the options change, debounced for sliders.
  useEffect(() => {
    if (!entrada || !worker.current) return;
    const timer = window.setTimeout(() => {
      const id = ++nextId.current;
      latestId.current = id;
      setBusy(true);
      // Copied, because the same pixels are reused for every later run.
      const request: VectorizeRequest = {
        id,
        width: entrada.raster.width,
        height: entrada.raster.height,
        rgba: entrada.raster.data.slice().buffer as ArrayBuffer,
        optionsJson: JSON.stringify(options),
      };
      worker.current?.postMessage(request, [request.rgba]);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [entrada, options]);

  // ---------------------------------------------------------------- actions

  // ---------------------------------------------------------------- projects

  useEffect(() => {
    void listarProyectos()
      .then((lista) => {
        setProyectos(lista);
        // A reload in the middle of the work reopens the latest project where it was.
        const inicial = pasoAlCargar.current;
        if (inicial && inicial !== 'subir' && lista[0]) void abrirProyecto(lista[0].id).finally(() => setReabriendo(false));
        else setReabriendo(false);
      })
      .catch(() => {
        setProyectos([]);
        setReabriendo(false);
      });
    // Once, on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Clear the working state and show `archivo` as the current image. */
  function prepararLienzo(archivo: File) {
    setError(null);
    setAviso(null);
    setAnalisis(null);
    setEstadoAnalisis('pendiente');
    setEnderezada(null);
    setVersiones([]);
    setElegida(null);
    setEntrada(null);
    setReport(null);
    setDescargado(false);
    // A new image traces with the defaults set in the panel.
    setOptions(opcionesIniciales());
    setFile(archivo);
    setSourceUrl((previous) => {
      if (previous) URL.revokeObjectURL(previous);
      return URL.createObjectURL(archivo);
    });
  }

  /**
   * Add anything paid that the local server saved to disk but the browser does
   * not have (tab closed mid-request, browser data cleared…).
   */
  async function completarDesdeDisco(id: string, tieneAnalisis: boolean, versionesActuales: Version[]) {
    const rec = await recuperarDelServidor(id);
    if (!rec) return 0;
    let recuperados = 0;
    if (!tieneAnalisis && rec.analisis) {
      setAnalisis(normalizarResultado(rec.analisis));
      setEstadoAnalisis('listo');
      recuperados++;
    }
    const conocidas = new Set(versionesActuales.map((v) => v.idServidor).filter(Boolean));
    const nuevas: Version[] = rec.redibujos
      .filter((r) => !conocidas.has(r.idServidor))
      .map((r, i) => ({ id: Date.now() + i, estado: 'lista', imagen: r.imagen, costeUsd: r.costeUsd, ms: r.ms, idServidor: r.idServidor }));
    if (nuevas.length) {
      setVersiones((lista) => [...lista, ...nuevas]);
      recuperados += nuevas.length;
    }
    return recuperados;
  }

  async function abrirProyecto(id: string, archivoSubido?: File) {
    const datos = await leerDatos(id);
    const meta = await leerMeta(id);
    if (!datos || !meta) return false;
    const archivo = archivoSubido ?? new File([datos.archivo], datos.nombreArchivo, { type: datos.tipoArchivo });
    prepararLienzo(archivo);
    setProyectoId(id);
    metaActual.current = { creado: meta.creado, miniatura: meta.miniatura };
    if (datos.analisis) {
      setAnalisis(normalizarResultado(datos.analisis));
      setEstadoAnalisis('listo');
    }
    setEnderezada(datos.enderezada);
    setVersiones(datos.versiones);
    setElegida(datos.elegida);
    const extra = await completarDesdeDisco(id, Boolean(datos.analisis), datos.versiones);
    const partes = [
      datos.analisis || extra ? 'análisis' : null,
      datos.versiones.length ? `${datos.versiones.length} redibujo${datos.versiones.length === 1 ? '' : 's'}` : null,
    ].filter(Boolean);
    setAviso(
      `Proyecto recuperado${partes.length ? ` (${partes.join(' + ')})` : ''}: continúa donde lo dejaste.` +
        (extra ? ' Se recuperó también el trabajo guardado.' : ''),
    );
    setPasoPendiente(meta.paso as Paso);
    return true;
  }

  const accept = useCallback(
    async (next: File) => {
      let id: string;
      try {
        id = await huellaArchivo(next);
      } catch {
        setError('No se pudo leer esa imagen.');
        return;
      }
      if (id === proyectoId) return;
      // The same image was worked on before: reopen it instead of paying again.
      if (await abrirProyecto(id, next)) return;
      prepararLienzo(next);
      setProyectoId(id);
      metaActual.current = { creado: Date.now(), miniatura: await crearMiniatura(next).catch(() => '') };
      // Nothing in the browser, but the server may still hold paid results for it.
      const extra = await completarDesdeDisco(id, false, []);
      if (extra) setAviso('Se recuperó el trabajo guardado de esta imagen.');
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [proyectoId],
  );

  /** Back to an empty desk: no image, no project open. */
  function vaciarLienzo() {
    setProyectoId(null);
    metaActual.current = null;
    setFile(null);
    setSourceUrl(null);
    setAnalisis(null);
    setEstadoAnalisis('sin-imagen');
    setVersiones([]);
    setElegida(null);
    setEnderezada(null);
    setEntrada(null);
    setReport(null);
    setDescargado(false);
    setError(null);
    setAviso(null);
  }

  async function eliminarProyecto(meta: MetaProyecto) {
    if (!window.confirm(`¿Borrar el proyecto «${meta.nombre}»?`)) return;
    await borrarProyecto(meta.id);
    setProyectos((lista) => lista.filter((p) => p.id !== meta.id));
    if (meta.id === proyectoId) vaciarLienzo();
  }

  /**
   * Design mode: a sample logo with its analysis and two simulated versions,
   * so every step has something to show at once. Nothing is sent or saved.
   */
  async function cargarEjemplo() {
    const archivo = await crearLogoEjemplo();
    vaciarLienzo();
    prepararLienzo(archivo);
    setAnalisis(resultadoEjemplo());
    setEstadoAnalisis('listo');
    const original = await leerComoDataUrl(archivo);
    const nuevas: Version[] = await Promise.all(
      [4, 3].map(async (niveles, i) => ({
        id: Date.now() + i,
        estado: 'lista' as const,
        imagen: await aplanar(original, 'blanco', niveles),
        costeUsd: null,
        simulada: true,
      })),
    );
    setVersiones(nuevas);
    setElegida(nuevas[0].id);
    // The vector step gets the chosen version too, without leaving this screen.
    await irAVectorizar(await (await fetch(nuevas[0].imagen!)).blob(), nuevas[0].imagen!, 'Redibujo elegido', 'redibujo', undefined, false);
    setAviso('Logo de ejemplo cargado: todos los pasos tienen contenido (simulado, sin coste).');
    irA('analizar');
  }

  // Autosave, debounced: every change to what costs money (or effort) is kept.
  // Never in design mode: simulated results must not look like real ones later.
  useEffect(() => {
    if (simular || !proyectoId || !file || !metaActual.current) return;
    const timer = window.setTimeout(() => {
      const listas = versiones.filter((v) => v.estado === 'lista' && v.imagen);
      const gastoUsd = (analisis?.costeUsd ?? 0) + listas.reduce((suma, v) => suma + (v.costeUsd ?? 0), 0);
      const meta: MetaProyecto = {
        id: proyectoId,
        nombre: file.name,
        creado: metaActual.current!.creado,
        actualizado: Date.now(),
        paso,
        analizado: listo,
        redibujos: listas.length,
        gastoUsd,
        miniatura: metaActual.current!.miniatura,
      };
      setGuardado('guardando');
      guardarProyecto(meta, {
        id: proyectoId,
        archivo: file,
        nombreArchivo: file.name,
        tipoArchivo: file.type,
        analisis: listo ? analisis : null,
        enderezada,
        versiones: listas.map(({ id, estado, imagen, costeUsd, ms, idServidor }) => ({ id, estado, imagen, costeUsd, ms, idServidor })),
        elegida,
      })
        .then(() => {
          setGuardado('guardado');
          setProyectos((lista) => [meta, ...lista.filter((p) => p.id !== meta.id)]);
        })
        .catch(() => setGuardado('error'));
    }, 800);
    return () => window.clearTimeout(timer);
  }, [proyectoId, file, analisis, listo, enderezada, versiones, elegida, paso, simular]);

  // After reopening a project, go back to the step it was left on (or the
  // furthest one still reachable: e.g. the vector step is recomputed, not saved).
  useEffect(() => {
    if (!pasoPendiente) return;
    const orden = PASOS.map((p) => p.id);
    const destino = orden.slice(0, orden.indexOf(pasoPendiente) + 1).reverse().find(disponible) ?? 'subir';
    setPasoPendiente(null);
    if (destino !== 'subir') irA(destino);
  });

  function onFileInput(event: ChangeEvent<HTMLInputElement>) {
    const next = event.target.files?.[0];
    event.target.value = '';
    if (next) void accept(next);
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    const next = event.dataTransfer.files?.[0];
    if (next) void accept(next);
  }

  /** Start the analysis (only if there is none yet) and go to its step. */
  function analizar() {
    if (estadoAnalisis !== 'listo' && estadoAnalisis !== 'analizando') setPedidoAnalisis((n) => n + 1);
    irA('analizar');
  }

  /** Hand an image to the vector step and go there. */
  async function irAVectorizar(fuente: Blob, url: string, titulo: string, origen: EntradaVector['origen'], colores?: number, navegar = true) {
    setPasando(true);
    try {
      const decoded = await decode(fuente);
      setEntrada({ ...decoded, url, titulo, origen });
      setReport(null);
      setDescargado(false);
      if (colores) setOptions((prev) => ({ ...prev, colors: Math.max(2, Math.min(32, colores)) }));
      if (navegar) irA('vectorizar');
    } catch (causa) {
      setError(causa instanceof Error ? causa.message : 'No se pudo preparar la imagen para vectorizar.');
    } finally {
      setPasando(false);
    }
  }

  async function vectorizarOriginal() {
    if (!file || !sourceUrl) return;
    if (enderezada) {
      const blob = await (await fetch(enderezada.url)).blob();
      await irAVectorizar(blob, enderezada.url, 'Foto enderezada', 'original');
    } else {
      await irAVectorizar(file, sourceUrl, 'Original', 'original');
    }
  }

  async function vectorizarRedibujo() {
    if (!elegidaImagen) return;
    const blob = await (await fetch(elegidaImagen)).blob();
    await irAVectorizar(blob, elegidaImagen, 'Redibujo elegido', 'redibujo');
  }

  function descargar() {
    if (!report || !file) return;
    const blob = new Blob([report.svg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${file.name.replace(/\.[^.]+$/, '')}.svg`;
    anchor.click();
    URL.revokeObjectURL(url);
    setDescargado(true);
  }

  const onEstadoEnderezar = useCallback((estado: { valido: boolean; aplicando: boolean }) => setEstadoEnderezar(estado), []);
  const onEstadoEstudio = useCallback(({ listo: l }: { listo: boolean }) => setEstudioListo(l), []);

  // A confirmation (e.g. "project recovered") goes away by itself.
  useEffect(() => {
    if (!aviso) return;
    const timer = window.setTimeout(() => setAviso(null), 8000);
    return () => window.clearTimeout(timer);
  }, [aviso]);

  // ---------------------------------------------------------------- actions of the current step (top bar)

  interface Accion {
    etiqueta: string;
    onClick: () => void;
    disabled?: boolean;
  }
  let atras: Paso | null = null;
  let pista = '';
  let secundaria: Accion | null = null;
  let principal: Accion | null = null;

  switch (paso) {
    case 'subir':
      pista = file ? `Imagen lista: ${file.name}` : 'Empieza subiendo el logo o la foto del cliente.';
      principal = { etiqueta: 'Analizar imagen →', onClick: analizar, disabled: !file };
      break;
    case 'analizar':
      atras = 'subir';
      pista =
        estadoAnalisis === 'analizando'
          ? 'Analizando la imagen… (≈ 30 s)'
          : listo
            ? 'Revisa el informe y corrige lo que haga falta.'
            : estadoAnalisis === 'error'
              ? 'El análisis falló: reinténtalo desde el panel.'
              : 'Pulsa «Analizar imagen» en el panel.';
      if (listo) {
        secundaria = { etiqueta: 'Vectorizar directamente', onClick: () => void vectorizarOriginal(), disabled: pasando };
        principal = fotoEnAngulo
          ? { etiqueta: 'Enderezar foto →', onClick: () => irA('enderezar') }
          : { etiqueta: 'Redibujar en plano →', onClick: () => irA('redibujar') };
      } else {
        principal = { etiqueta: 'Redibujar en plano →', onClick: () => irA('redibujar'), disabled: true };
      }
      break;
    case 'enderezar':
      atras = 'analizar';
      pista = estadoEnderezar.valido ? 'Coloca los 4 puntos en las esquinas del logo.' : 'Las esquinas se cruzan: colócalas en orden.';
      secundaria = { etiqueta: enderezada ? 'Continuar con el enderezado actual' : 'Seguir sin enderezar', onClick: () => irA('redibujar') };
      principal = {
        etiqueta: estadoEnderezar.aplicando ? 'Enderezando…' : 'Aplicar y redibujar →',
        onClick: () => void enderezarRef.current?.aplicar(),
        disabled: !estadoEnderezar.valido || estadoEnderezar.aplicando,
      };
      break;
    case 'redibujar':
      atras = fotoEnAngulo || enderezada ? 'enderezar' : 'analizar';
      pista = elegidaImagen ? 'Versión elegida. Puedes generar más o continuar.' : 'Genera versiones y elige la que mejor conserve el diseño.';
      secundaria = elegidaImagen ? { etiqueta: 'Vectorizar sin limpiar', onClick: () => void vectorizarRedibujo(), disabled: pasando } : null;
      principal = { etiqueta: 'Limpiar esta versión →', onClick: () => irA('limpiar'), disabled: !elegidaImagen };
      break;
    case 'limpiar':
      atras = 'redibujar';
      pista = estudioListo ? 'Revisa colores, halos y restos. Mantén «A» para ver el antes.' : 'Limpiando la imagen…';
      principal = {
        etiqueta: pasando ? 'Preparando…' : 'Vectorizar →',
        onClick: () => void estudioRef.current?.continuar(),
        disabled: !estudioListo || pasando,
      };
      break;
    case 'vectorizar':
      atras = entrada?.origen === 'limpia' ? 'limpiar' : entrada?.origen === 'redibujo' ? 'redibujar' : 'analizar';
      pista = busy ? 'Vectorizando…' : report ? `${report.nodes.toLocaleString()} nodos · precisión ${report.accuracy.toFixed(4)}` : '';
      principal = { etiqueta: descargado ? 'Descargar SVG otra vez' : 'Descargar SVG', onClick: descargar, disabled: !report };
      break;
  }

  // ---------------------------------------------------------------- render

  const seccion = (id: Paso) => clsx('absolute inset-0', paso !== id && 'hidden');
  const indicePaso = PASOS.findIndex((p) => p.id === paso);

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground">
      {/* ---------------------------------------------- top bar: brand, project, step and its actions */}
      <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-card px-2 sm:gap-2 sm:px-3">
        {/* Brand (neutral placeholder until the product has its own name and logo) */}
        <button type="button" onClick={() => irA('subir')} className="flex shrink-0 items-center gap-2 rounded-md focus-ring" title="Inicio">
          {marca.logo ? <img src={marca.logo} alt="" className="size-8 shrink-0 rounded-lg object-contain" /> : <MarcaApp />}
          <span className="hidden flex-col leading-tight xl:flex">
            <span className="text-sm font-semibold tracking-tight">{marca.nombre}</span>
            {marca.lema && <span className="max-w-[14rem] truncate text-[10px] text-muted-foreground">{marca.lema}</span>}
          </span>
        </button>

        <div className="mx-0.5 hidden h-6 w-px bg-border sm:block" aria-hidden="true" />

        {/* Current project: switch between projects without going back to step 1 */}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button variant="ghost" size="sm" className="min-w-0 max-w-[9rem] gap-2 px-2 sm:max-w-[14rem]">
                <FolderOpenIcon className="text-muted-foreground" />
                <span className="truncate">{file ? file.name : 'Sin proyecto'}</span>
                <ChevronDownIcon className="text-muted-foreground" />
              </Button>
            }
          />
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Proyectos recientes</DropdownMenuLabel>
              {proyectos.length === 0 && <DropdownMenuItem disabled>Aún no hay proyectos</DropdownMenuItem>}
              {proyectos.slice(0, 6).map((p) => (
                <DropdownMenuItem key={p.id} disabled={p.id === proyectoId} onClick={() => void abrirProyecto(p.id)}>
                  <span className="size-7 shrink-0 overflow-hidden rounded-sm border border-border bg-white">
                    {p.miniatura && <img src={p.miniatura} alt="" className="size-full object-contain" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{p.nombre}</span>
                    <span className="block text-xs text-muted-foreground">{fechaRelativa(p.actualizado)}</span>
                  </span>
                  {p.id === proyectoId && <CheckIcon className="size-3.5" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => irA('subir')}>
              <PlusIcon />
              Nuevo proyecto
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        {file && <EstadoGuardado estado={guardado} />}

        {/* Where we are, and what to do now */}
        <div className="mx-2 hidden min-w-0 flex-1 items-baseline gap-2 lg:flex">
          <span className="truncate text-xs text-muted-foreground">
            Paso {indicePaso + 1} de {PASOS.length} · <span className="font-medium text-foreground">{PASOS[indicePaso]?.nombre}</span>
          </span>
          {pista && (
            <span className="hidden truncate text-xs text-faint-foreground lg:inline" title={pista}>
              {pista}
            </span>
          )}
        </div>

        <div className="ms-auto flex shrink-0 items-center gap-1.5 lg:ms-0">
          {atras && (
            <Button variant="ghost" size="icon-sm" onClick={() => irA(atras!)} title="Paso anterior" aria-label="Paso anterior">
              <ArrowLeftIcon />
            </Button>
          )}
          {secundaria && (
            <Button variant="outline" size="sm" className="hidden sm:inline-flex" onClick={secundaria.onClick} disabled={secundaria.disabled}>
              {secundaria.etiqueta}
            </Button>
          )}
          {principal && (
            <Button size="sm" onClick={principal.onClick} disabled={principal.disabled}>
              {/* Labels end with "→" to mean "next step"; that becomes an icon. */}
              {principal.etiqueta.replace(/\s*→$/, '')}
              {principal.etiqueta.endsWith('→') && <ArrowRightIcon />}
            </Button>
          )}
        </div>

        <div className="mx-0.5 hidden h-6 w-px bg-border sm:block" aria-hidden="true" />

        <div className="flex shrink-0 items-center gap-0.5">
          {esAdminReal && verComoCliente && (
            <button
              type="button"
              onClick={() => setVerComoCliente(false)}
              title="Estás viendo la web como un cliente. Clic para volver a la vista de administrador."
              className="me-1 hidden items-center gap-1.5 rounded-full border border-primary/50 bg-brand-muted px-2.5 py-1 text-xs text-primary focus-ring sm:flex"
            >
              <EyeIcon className="size-3.5" />
              Vista de cliente
              <XIcon className="size-3" />
            </button>
          )}
          <span className="hidden sm:contents">
            <ThemeToggle variant="dropdown" />
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon" aria-label="Menú de usuario" className="rounded-full">
                  <span className="flex size-7 items-center justify-center rounded-full bg-brand-muted text-xs font-semibold text-primary">
                    <UserIcon className="size-4" />
                  </span>
                </Button>
              }
            />
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Mi cuenta</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => irA('subir')}>
                  <FolderOpenIcon />
                  Mis proyectos
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => (window.location.hash = '#/admin')}>
                <SlidersHorizontalIcon />
                Panel de desarrollador
                {esAdminReal && <span className="ms-auto text-xs text-muted-foreground">admin</span>}
              </DropdownMenuItem>
              {esAdminReal && (
                <DropdownMenuItem onClick={() => setVerComoCliente((v) => !v)}>
                  <EyeIcon />
                  Ver como cliente
                  {verComoCliente && <CheckIcon className="ms-auto size-3.5" />}
                </DropdownMenuItem>
              )}
              {esAdminReal && (
                <DropdownMenuItem onClick={() => cambiarModoDiseno(!modoDiseno)}>
                  <FlaskConicalIcon />
                  Modo diseño (sin gastar)
                  {modoDiseno && <CheckIcon className="ms-auto size-3.5" />}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* ---------------------------------------------- steps rail (bottom bar on a phone) */}
        <nav
          aria-label="Pasos"
          className="order-last flex shrink-0 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] md:order-first md:w-[76px] md:flex-col md:gap-1 md:border-t-0 md:border-r md:py-2"
        >
          {PASOS.map((p, i) => {
            const actual = p.id === paso;
            const puede = disponible(p.id);
            // In design mode every step is open, so only real work earns the tick.
            const completo = hecho(p.id) || (!simular && puede && indicePaso > i);
            const opcional = p.id === 'enderezar' && !(listo && fotoEnAngulo);
            return (
              <button
                key={p.id}
                type="button"
                disabled={!puede}
                aria-current={actual ? 'step' : undefined}
                onClick={() => irA(p.id)}
                title={!puede ? 'Aún no disponible' : opcional ? `${p.nombre} (opcional)` : p.nombre}
                className={clsx(
                  'relative flex flex-1 flex-col items-center gap-1 rounded-lg px-0.5 py-2 text-[10px] font-medium leading-none transition focus-ring md:mx-1.5 md:flex-none md:py-2.5',
                  actual
                    ? 'bg-brand-muted text-primary'
                    : puede
                      ? 'text-muted-foreground hover:bg-accent hover:text-foreground'
                      : 'cursor-not-allowed text-faint-foreground opacity-50',
                )}
              >
                {actual && <span className="absolute inset-y-2 -start-1.5 hidden w-1 rounded-full bg-primary md:block" aria-hidden="true" />}
                <span className="relative [&_svg]:size-5" aria-hidden="true">
                  {ICONOS_PASO[p.id]}
                  {completo && !actual && (
                    <span className="absolute -end-1.5 -top-1 flex size-3.5 items-center justify-center rounded-full bg-success text-success-foreground ring-2 ring-card">
                      <CheckIcon className="size-2.5! stroke-3" />
                    </span>
                  )}
                </span>
                <span>{p.nombre}</span>
                {opcional && <span className="hidden text-[9px] font-normal text-faint-foreground md:block">opcional</span>}
              </button>
            );
          })}
        </nav>

        {/* ---------------------------------------------- the current step */}
        <main className="relative min-h-0 min-w-0 flex-1">
          {/* 1. Subir: the whole step is a drop target */}
          <section
            className={seccion('subir')}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={onDrop}
          >
            <Espacio
              panel={
                <>
                  <CabeceraPanel icono={<ImageUpIcon />} titulo="Sube tu imagen">
                    Un logo, un icono o una foto de móvil. Primero la analizaremos para entender bien su diseño.
                  </CabeceraPanel>
                  <SeccionPanel>
                    <label className={clsx(buttonVariants({ variant: file ? 'outline' : 'default' }), 'w-full cursor-pointer')}>
                      <input type="file" accept="image/*" className="sr-only" onChange={onFileInput} />
                      <ImageUpIcon />
                      {file ? 'Cambiar imagen' : 'Elegir imagen'}
                    </label>
                    {file && <p className="mt-2 truncate text-xs text-muted-foreground" title={file.name}>{file.name}</p>}
                  </SeccionPanel>
                  <SeccionPanel titulo="¿Es una foto de móvil?">
                    <ConsejosFoto />
                  </SeccionPanel>
                  {proyectos.length > 0 && (
                    <SeccionPanel titulo="Mis proyectos">
                      <p className="mb-2 text-xs text-muted-foreground">Todo se guarda solo. Ábrelos para seguir donde lo dejaste.</p>
                      <ul className="space-y-1.5">
                        {proyectos.map((p) => (
                          <li
                            key={p.id}
                            className={clsx(
                              'group flex items-center gap-2 rounded-lg border p-1.5 transition',
                              p.id === proyectoId ? 'border-primary/70 bg-brand-muted/40' : 'border-border hover:border-foreground/30',
                            )}
                          >
                            <button
                              type="button"
                              onClick={() => void abrirProyecto(p.id)}
                              disabled={p.id === proyectoId}
                              className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                              title={p.id === proyectoId ? 'Es el proyecto abierto' : 'Abrir y continuar'}
                            >
                              <span className="size-11 shrink-0 overflow-hidden rounded-sm border border-border bg-white">
                                {p.miniatura && <img src={p.miniatura} alt="" className="size-full object-contain" />}
                              </span>
                              <span className="min-w-0">
                                <span className="block truncate text-sm font-medium">{p.nombre}</span>
                                <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                                  {fechaRelativa(p.actualizado)}
                                  {p.analizado && <span className="rounded-sm bg-success/10 px-1 text-success">Analizado</span>}
                                  {p.redibujos > 0 && (
                                    <span className="rounded-sm bg-primary/10 px-1 text-primary">
                                      {p.redibujos} redibujo{p.redibujos === 1 ? '' : 's'}
                                    </span>
                                  )}
                                  {esAdmin && p.gastoUsd > 0 && <span className="rounded-sm bg-muted px-1">{p.gastoUsd.toFixed(3)} $</span>}
                                </span>
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void eliminarProyecto(p)}
                              className="self-start p-1 text-faint-foreground opacity-0 transition hover:text-danger group-hover:opacity-100 focus:opacity-100"
                              aria-label={`Borrar el proyecto ${p.nombre}`}
                              title="Borrar de este navegador"
                            >
                              <XIcon className="size-3.5" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </SeccionPanel>
                  )}
                </>
              }
            >
              {sourceUrl ? (
                <Visor incrustado activo={paso === 'subir'} imagenes={[{ titulo: 'Original', src: sourceUrl }]} />
              ) : (
                <label
                  className={clsx(
                    'absolute inset-3 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed bg-card p-6 text-center transition sm:inset-6',
                    dragging ? 'border-primary bg-primary/10' : 'border-border hover:border-foreground/30',
                  )}
                >
                  <input type="file" accept="image/*" className="sr-only" onChange={onFileInput} />
                  <span className="flex size-16 items-center justify-center rounded-full bg-brand-muted text-primary" aria-hidden="true">
                    <ImageUpIcon className="size-8" />
                  </span>
                  <span className="mt-4 text-lg font-medium">Arrastra aquí tu logo o foto</span>
                  <span className="mt-1 text-sm text-muted-foreground">o haz clic para elegirla</span>
                  <span className="mt-3 text-xs text-muted-foreground">PNG, JPG, WebP… cualquier formato que lea tu navegador</span>
                </label>
              )}
              {dragging && sourceUrl && (
                <div className="pointer-events-none absolute inset-3 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10 text-sm font-medium text-primary sm:inset-6">
                  Suelta para cambiar la imagen
                </div>
              )}
            </Espacio>
          </section>

          {/* 2. Analizar (kept mounted so the report survives navigation) */}
          <section className={seccion('analizar')}>
            <Espacio
              panel={
                <AnalysisPanel
                  file={file}
                  resultado={analisis}
                  setResultado={setAnalisis}
                  estado={estadoAnalisis}
                  setEstado={setEstadoAnalisis}
                  setResaltado={setResaltado}
                  onUsarColores={(cantidad) => setOptions((prev) => ({ ...prev, colors: Math.max(2, Math.min(32, cantidad)) }))}
                  onEnderezar={() => irA('enderezar')}
                  iniciar={pedidoAnalisis}
                  proyecto={proyectoId}
                  esAdmin={esAdmin}
                />
              }
            >
              <Visor
                incrustado
                activo={paso === 'analizar'}
                imagenes={sourceUrl ? [{ titulo: 'Original', src: sourceUrl }] : []}
                vacio="Aún no hay imagen"
                capa={
                  analisis && resaltado ? (
                    <Marca
                      caja={resaltado.tipo === 'e' ? analisis.analisis.elementos[resaltado.indice]?.caja : analisis.analisis.textos[resaltado.indice]?.caja}
                    />
                  ) : null
                }
              />
            </Espacio>
          </section>

          {/* Design mode opens every step: one with nothing to show says so */}
          {simular && ((paso === 'enderezar' && !file) || (paso === 'limpiar' && !elegidaImagen)) && (
            <section className="absolute inset-0 flex items-center justify-center p-6">
              <div className="max-w-sm text-center">
                <span className="mx-auto flex size-12 items-center justify-center rounded-full bg-warning-muted text-warning">
                  <FlaskConicalIcon className="size-5" />
                </span>
                <p className="mt-3 text-sm font-medium">{paso === 'enderezar' ? 'Aún no hay imagen' : 'Aún no hay una versión elegida'}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {paso === 'enderezar' ? 'Sube una imagen' : 'Elige una versión en Redibujar'} o carga el logo de ejemplo para ver esta pantalla.
                </p>
                <Button size="sm" className="mt-4" onClick={() => void cargarEjemplo()}>
                  Cargar logo de ejemplo
                </Button>
              </div>
            </section>
          )}

          {/* 3. Enderezar (mounted only while on screen; the result is kept) */}
          {paso === 'enderezar' && file && sourceUrl && (
            <section className="absolute inset-0">
              <Enderezar
                ref={enderezarRef}
                file={file}
                fuenteUrl={sourceUrl}
                captura={captura}
                previo={enderezada}
                onEstado={onEstadoEnderezar}
                onAplicar={(resultado) => {
                  setEnderezada(resultado);
                  irA('redibujar');
                }}
                onQuitar={() => setEnderezada(null)}
              />
            </section>
          )}

          {/* 4. Redibujar (kept mounted: generations keep running in the background) */}
          <section className={seccion('redibujar')}>
            <RedrawPanel
              file={file}
              originalUrl={enderezada?.url ?? sourceUrl}
              fuente={enderezada?.url ?? null}
              onEnderezar={() => irA('enderezar')}
              proyecto={proyectoId}
              esAdmin={esAdmin}
              activo={paso === 'redibujar'}
              analisis={listo ? analisis : null}
              versiones={versiones}
              setVersiones={setVersiones}
              elegida={elegida}
              setElegida={setElegida}
            />
          </section>

          {/* 5. Limpiar (kept mounted so Studio edits survive going back and forth) */}
          {elegidaImagen && (
            <section className={seccion('limpiar')}>
              <Estudio
                // A different version starts a fresh Studio.
                key={elegida}
                ref={estudioRef}
                imagen={elegidaImagen}
                analisis={analisis?.analisis ?? null}
                activo={paso === 'limpiar'}
                onEstado={onEstadoEstudio}
                onContinuar={(png, colores) => void irAVectorizar(png, URL.createObjectURL(png), 'Imagen limpia', 'limpia', colores)}
              />
            </section>
          )}

          {/* 6. Vectorizar */}
          <section className={seccion('vectorizar')}>
            <Espacio
              panel={
                <>
                  <CabeceraPanel icono={<PenToolIcon />} titulo="Vectorizar">
                    {busy ? 'Vectorizando…' : report ? 'Revisa el resultado y descarga el SVG.' : 'Preparando el trazado…'}
                  </CabeceraPanel>
                  {entrada && (
                    <>
                      <SeccionPanel>
                        <Button className="w-full" onClick={descargar} disabled={!report}>
                          <DownloadIcon />
                          {descargado ? 'Descargar SVG otra vez' : 'Descargar SVG'}
                        </Button>
                        {entrada.raster.width !== entrada.originalWidth && (
                          <p className="mt-2 rounded-md border border-warning/40 bg-warning-muted px-3 py-2 text-xs text-warning">
                            Reducida de {entrada.originalWidth}×{entrada.originalHeight} a {entrada.raster.width}×{entrada.raster.height} para poder
                            trazarla.
                          </p>
                        )}
                      </SeccionPanel>
                      {report && (
                        <SeccionPanel titulo="Resultado">
                          <div className="grid grid-cols-2 gap-2">
                            <Stat label="Formas" value={String(report.shapes)} />
                            <Stat label="Nodos" value={report.nodes.toLocaleString()} />
                            <Stat label="Precisión" value={report.accuracy.toFixed(4)} />
                            <Stat label="Tamaño" value={formatBytes(report.svg.length)} />
                            {esAdmin && <Stat label="Primitivas" value={`${report.circles}c ${report.ellipses}e ${report.rects}r`} />}
                            {esAdmin && <Stat label="Tiempo" value={elapsedMs === null ? '—' : `${Math.round(elapsedMs)} ms`} />}
                          </div>
                        </SeccionPanel>
                      )}
                      <SeccionPanel titulo="Ajustes del trazado">
                        <div className="space-y-4">
                          <label className="block text-sm">
                            <span className="font-medium">Tipo de trazado</span>
                            <select
                              value={options.mode}
                              onChange={(event) => {
                                const modo = modos.find((m) => m.id === event.target.value)!;
                                setOptions((prev) => ({ ...prev, ...modo.opciones, mode: modo.id }));
                              }}
                              className="mt-1 w-full rounded-md border border-input bg-card px-2 py-1.5 text-sm"
                            >
                              {modos.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.nombre}
                                </option>
                              ))}
                            </select>
                          </label>
                          <Slider
                            label="Colores"
                            value={options.colors}
                            min={2}
                            max={32}
                            step={1}
                            format={(value) => String(value)}
                            hint="Máximo de colores. Si vienes de Limpiar, ya está ajustado a tu paleta."
                            onChange={(colors) => setOptions((prev) => ({ ...prev, colors }))}
                          />
                          <Slider
                            label="Detalle"
                            value={options.detail}
                            min={0}
                            max={1}
                            step={0.05}
                            format={(value) => value.toFixed(2)}
                            hint="Cuánta estructura pequeña conservar."
                            onChange={(detail) => setOptions((prev) => ({ ...prev, detail }))}
                          />
                          <Slider
                            label="Suavidad"
                            value={options.smoothness}
                            min={0}
                            max={1}
                            step={0.05}
                            format={(value) => value.toFixed(2)}
                            hint="Más alto = curvas más suaves y menos esquinas."
                            onChange={(smoothness) => setOptions((prev) => ({ ...prev, smoothness }))}
                          />
                          <Slider
                            label="Tolerancia"
                            value={options.tolerance}
                            min={0.1}
                            max={10}
                            step={0.1}
                            format={(value) => `${value.toFixed(1)} (~${(value * 0.25).toFixed(2)}px)`}
                            hint="Error geométrico máximo: más alto = menos nodos."
                            onChange={(tolerance) => setOptions((prev) => ({ ...prev, tolerance }))}
                          />
                        </div>
                        <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
                          La precisión compara el SVG con la imagen trazada. Léela junto al número de nodos: menos nodos = archivo más limpio para
                          editar.
                        </p>
                      </SeccionPanel>
                    </>
                  )}
                </>
              }
            >
              <Visor
                incrustado
                activo={paso === 'vectorizar'}
                imagenes={entrada ? [{ titulo: entrada.titulo, src: entrada.url }, ...(report ? [{ titulo: 'SVG', svg: report.svg }] : [])] : []}
                vacio="Nada que mostrar todavía"
              />
              {busy && (
                <span className="pointer-events-none absolute bottom-4 right-4 z-10 flex items-center gap-2 rounded-md bg-card px-3 py-1.5 text-xs shadow-md ring-1 ring-border">
                  <Loader2Icon className="size-3.5 animate-spin text-primary" />
                  Vectorizando…
                </span>
              )}
            </Espacio>
          </section>

          {reabriendo && (
            <div role="status" className="absolute inset-0 z-20 flex items-center justify-center bg-background/80">
              <span className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2Icon className="size-4 animate-spin text-primary" />
                Abriendo tu proyecto…
              </span>
            </div>
          )}

          {/* Messages float over the work instead of pushing it down */}
          {(error || aviso) && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex flex-col items-center gap-2 px-4">
              {error && (
                <div role="alert" className="pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-lg border border-danger/30 bg-danger-muted px-4 py-2.5 text-sm text-danger shadow-lg">
                  <AlertTriangleIcon className="size-4 shrink-0" />
                  <span className="flex-1">{error}</span>
                  <Button variant="ghost" size="icon-sm" onClick={() => setError(null)} aria-label="Cerrar aviso">
                    <XIcon />
                  </Button>
                </div>
              )}
              {aviso && (
                <div role="status" className="pointer-events-auto flex w-full max-w-xl items-center gap-3 rounded-lg border border-success/30 bg-success-muted px-4 py-2.5 text-sm text-success shadow-lg">
                  <CheckIcon className="size-4 shrink-0" />
                  <span className="flex-1">{aviso}</span>
                  <Button variant="ghost" size="icon-sm" onClick={() => setAviso(null)} aria-label="Cerrar aviso">
                    <XIcon />
                  </Button>
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Design mode: impossible to miss, its controls in one place, at the bottom so it takes no room from the work */}
      {simular && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-warning/30 bg-warning-muted px-3 py-1 pb-[calc(0.25rem+env(safe-area-inset-bottom))] text-xs text-warning">
          <span className="flex items-center gap-1.5 font-semibold">
            <FlaskConicalIcon className="size-3.5" />
            Modo diseño
          </span>
          <span className="hidden text-warning/90 md:inline">Nada se envía a la IA · sin coste · todos los pasos abiertos · no se guarda</span>
          <div className="ms-auto flex items-center gap-2">
            <label className="flex items-center gap-1.5">
              Simular
              <select
                value={fallarSimulado ? 'error' : 'exito'}
                onChange={(event) => setFallarSimulado(event.target.value === 'error')}
                className="rounded-md border border-warning/40 bg-card px-1.5 py-0.5 text-xs text-foreground"
              >
                <option value="exito">Éxito</option>
                <option value="error">Error</option>
              </select>
            </label>
            <Button size="xs" variant="outline" onClick={() => void cargarEjemplo()}>
              Cargar logo de ejemplo
            </Button>
            <Button size="xs" variant="ghost" onClick={() => cambiarModoDiseno(false)}>
              Salir
            </Button>
          </div>
        </div>
      )}

      {vistaAdmin && <PanelAdmin onVolver={() => irA(paso)} onSesion={setUsuarioAdmin} />}

      {/* ---------------------------------------------- pie de página */}
      <footer className="flex h-7 shrink-0 items-center justify-center border-t border-border bg-card text-xs text-muted-foreground">Jimi 2.0</footer>
    </div>
  );
}

// ------------------------------------------------------------------ pieces

const ICONOS_PASO: Record<Paso, React.ReactNode> = {
  subir: <ImageUpIcon />,
  analizar: <ScanSearchIcon />,
  enderezar: <CropIcon />,
  redibujar: <WandSparklesIcon />,
  limpiar: <EraserIcon />,
  vectorizar: <PenToolIcon />,
};

/** Placeholder brand mark, in the accent colour, until the product has its logo. */
function MarcaApp() {
  return (
    <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 18 12 5l7 13" />
        <circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="5" cy="18" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="18" r="1.6" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}

/** Small autosave indicator: a cloud, ticked once everything is stored. */
function EstadoGuardado({ estado }: { estado: 'guardando' | 'guardado' | 'error' | null }) {
  if (!estado) return null;
  const texto = estado === 'guardando' ? 'Guardando…' : estado === 'error' ? 'No se pudo guardar' : 'Guardado';
  return (
    <span
      className={clsx('hidden shrink-0 items-center gap-1.5 text-xs lg:flex', estado === 'error' ? 'text-danger' : 'text-muted-foreground')}
      title="Tu trabajo se guarda automáticamente."
      role="status"
    >
      {estado === 'guardando' ? (
        <Loader2Icon className="size-3.5 animate-spin" />
      ) : estado === 'error' ? (
        <AlertTriangleIcon className="size-3.5" />
      ) : (
        <span className="relative">
          <CloudIcon className="size-4" />
          <CheckIcon className="absolute inset-0 m-auto size-2.5 translate-y-px stroke-3 text-success" />
        </span>
      )}
      {texto}
    </span>
  );
}

/** Tips to send to clients before they photograph a logo. */
function ConsejosFoto() {
  const consejos: [React.ReactNode, string, string][] = [
    [<SmartphoneIcon key="a" />, 'De frente', 'Móvil paralelo al logo, sin inclinarlo.'],
    [<ZoomInIcon key="b" />, 'Que ocupe la foto', 'Acércate hasta que el logo llene casi toda la pantalla.'],
    [<LightbulbIcon key="c" />, 'Buena luz, sin flash', 'El flash crea brillos que se confunden con el diseño.'],
    [<ShirtIcon key="d" />, 'Tela estirada', 'Camisetas o gorras, estiradas sobre una mesa.'],
    [<FocusIcon key="e" />, 'Enfocada', 'Toca la pantalla sobre el logo antes de disparar.'],
  ];
  return (
    <ul className="space-y-2.5">
      {consejos.map(([icono, titulo, texto]) => (
        <li key={titulo} className="flex gap-2.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-muted text-primary [&_svg]:size-3.5" aria-hidden="true">
            {icono}
          </span>
          <span className="text-xs">
            <span className="block font-medium">{titulo}</span>
            <span className="block text-muted-foreground">{texto}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  hint,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  hint: string;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <label className="text-sm font-medium">{label}</label>
        <span className="font-mono text-xs text-muted-foreground">{format(value)}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="mt-1 w-full accent-primary"
      />
      <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/** Outline over the source image for the element or text being hovered. */
function Marca({ caja }: { caja: Caja | undefined }) {
  if (!caja || caja.x1 <= caja.x0 || caja.y1 <= caja.y0) return null;
  const pct = (v: number) => `${Math.max(0, Math.min(100, v / 10))}%`;
  return (
    <div
      className="pointer-events-none absolute rounded-sm border-2 border-primary bg-primary/15 shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] transition-all"
      style={{ left: pct(caja.x0), top: pct(caja.y0), width: pct(caja.x1 - caja.x0), height: pct(caja.y1 - caja.y0) }}
    />
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-background/50 px-2.5 py-1.5">
      <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 truncate font-mono text-sm">{value}</div>
    </div>
  );
}
