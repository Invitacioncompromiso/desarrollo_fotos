import React, { ChangeEvent, DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  EyeIcon,
  FocusIcon,
  FolderOpenIcon,
  ImageUpIcon,
  LightbulbIcon,
  Loader2Icon,
  PlusIcon,
  ShirtIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  UserIcon,
  XIcon,
  ZoomInIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Stepper } from '@/components/ui/stepper';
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
import Visor, { ImagenVisor } from './Visor';
import Estudio, { EstudioRef } from './Estudio';
import Enderezar, { EnderezarRef, ResultadoEnderezado } from './Enderezar';
import PanelAdmin from './admin/PanelAdmin';
import { type UsuarioAdmin, sesionActual } from './admin/api';
import type { Version } from './redraw';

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

const defaults: Options = { colors: 8, detail: 0.6, smoothness: 0.5, tolerance: 1.5, mode: 'auto' };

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
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [guiaAbierta, setGuiaAbierta] = useState(false);
  const [visorAbierto, setVisorAbierto] = useState(false);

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
  const [options, setOptions] = useState<Options>(defaults);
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

  // Whether an administrator is signed in (shows admin-only tools in the wizard).
  useEffect(() => {
    void sesionActual()
      .then((s) => setUsuarioAdmin(s.usuario))
      .catch(() => setUsuarioAdmin(null));
  }, []);

  // Never show a step whose prerequisites are missing (e.g. a reload on
  // #/limpiar with no image): fall back to the furthest step that is available.
  useEffect(() => {
    if (vistaAdmin || disponible(paso)) return;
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
        if (inicial && inicial !== 'subir' && lista[0]) void abrirProyecto(lista[0].id);
      })
      .catch(() => setProyectos([]));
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

  async function eliminarProyecto(meta: MetaProyecto) {
    if (!window.confirm(`¿Borrar el proyecto «${meta.nombre}»?`)) return;
    await borrarProyecto(meta.id);
    setProyectos((lista) => lista.filter((p) => p.id !== meta.id));
    if (meta.id === proyectoId) {
      setProyectoId(null);
      setFile(null);
      setSourceUrl(null);
      setAnalisis(null);
      setEstadoAnalisis('sin-imagen');
      setVersiones([]);
      setElegida(null);
      setEnderezada(null);
      setEntrada(null);
    }
  }

  // Autosave, debounced: every change to what costs money (or effort) is kept.
  useEffect(() => {
    if (!proyectoId || !file || !metaActual.current) return;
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
  }, [proyectoId, file, analisis, listo, enderezada, versiones, elegida, paso]);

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
  async function irAVectorizar(fuente: Blob, url: string, titulo: string, origen: EntradaVector['origen'], colores?: number) {
    setPasando(true);
    try {
      const decoded = await decode(fuente);
      setEntrada({ ...decoded, url, titulo, origen });
      setReport(null);
      setDescargado(false);
      if (colores) setOptions((prev) => ({ ...prev, colors: Math.max(2, Math.min(32, colores)) }));
      irA('vectorizar');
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

  // ---------------------------------------------------------------- viewer

  const imagenesVisor: ImagenVisor[] = [];
  if (paso === 'vectorizar' && entrada) {
    imagenesVisor.push({ titulo: entrada.titulo, src: entrada.url });
    if (report) imagenesVisor.push({ titulo: 'SVG', svg: report.svg });
  } else if (sourceUrl) {
    imagenesVisor.push({ titulo: 'Original', src: sourceUrl });
    if (enderezada) imagenesVisor.push({ titulo: 'Enderezada', src: enderezada.url });
  }

  // ---------------------------------------------------------------- bottom bar per step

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

  const seccion = (id: Paso, extra = '') => clsx('absolute inset-0', paso === id ? extra : 'hidden');

  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      {/* ---------------------------------------------- top bar */}
      <header className="border-b border-border bg-card">
        <div className="flex h-14 items-center gap-2 px-3 sm:gap-4 sm:px-5">
          {/* Brand (neutral placeholder until the product has its own name and logo) */}
          <button type="button" onClick={() => irA('subir')} className="flex shrink-0 items-center gap-2.5 rounded-md focus-ring" title="Inicio">
            <MarcaApp />
            <span className="hidden flex-col leading-none sm:flex">
              <span className="text-sm font-semibold tracking-tight">Vectorizador</span>
              <span className="mt-0.5 text-[11px] text-muted-foreground">Logos a vector, listos para imprimir</span>
            </span>
          </button>

          <div className="mx-1 hidden h-6 w-px bg-border sm:block" aria-hidden="true" />

          {/* Current project: switch between projects without going back to step 1 */}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="sm" className="min-w-0 max-w-[16rem] gap-2 px-2">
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

          <div className="ms-auto flex items-center gap-1">
            {esAdminReal && verComoCliente && (
              <button
                type="button"
                onClick={() => setVerComoCliente(false)}
                title="Estás viendo la web como un cliente. Clic para volver a la vista de administrador."
                className="me-1 flex items-center gap-1.5 rounded-full border border-primary/50 bg-brand-muted px-2.5 py-1 text-xs text-primary focus-ring"
              >
                <EyeIcon className="size-3.5" />
                Vista de cliente
                <XIcon className="size-3" />
              </button>
            )}
            <ThemeToggle variant="dropdown" />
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
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* The wizard's steps, on their own strip */}
        <div className="border-t border-border px-3 py-3 sm:px-5">
          <Stepper
            className="mx-auto max-w-5xl"
            size="sm"
            steps={PASOS.map((p) => ({
              id: p.id,
              title: p.nombre,
              optional: p.id === 'enderezar' && !(listo && fotoEnAngulo),
            }))}
            activeStep={PASOS.findIndex((p) => p.id === paso)}
            completedSteps={PASOS.map((p, i) => (hecho(p.id) || (disponible(p.id) && PASOS.findIndex((q) => q.id === paso) > i) ? i : -1)).filter(
              (i) => i >= 0,
            )}
            clickable="completed"
            onStepClick={(i) => {
              if (disponible(PASOS[i].id)) irA(PASOS[i].id);
            }}
          />
        </div>
      </header>

      {error && (
        <div role="alert" className="flex items-center gap-3 border-b border-danger/30 bg-danger-muted px-4 py-2 text-sm text-danger">
          <AlertTriangleIcon className="size-4 shrink-0" />
          <span className="flex-1">{error}</span>
          <Button variant="ghost" size="icon-sm" onClick={() => setError(null)} aria-label="Cerrar aviso">
            <XIcon />
          </Button>
        </div>
      )}

      {aviso && (
        <div role="status" className="flex items-center gap-3 border-b border-success/30 bg-success-muted px-4 py-2 text-sm text-success">
          <CheckIcon className="size-4 shrink-0" />
          <span className="flex-1">{aviso}</span>
          <Button variant="ghost" size="icon-sm" onClick={() => setAviso(null)} aria-label="Cerrar aviso">
            <XIcon />
          </Button>
        </div>
      )}

      {/* ---------------------------------------------- the current step */}
      <main className="relative min-h-0 flex-1">
        {/* 1. Subir */}
        <section className={seccion('subir', 'overflow-auto')}>
          <div className="mx-auto flex min-h-full max-w-2xl flex-col justify-center px-4 py-8">
            <h2 className="mb-1 text-2xl font-semibold">Sube tu imagen</h2>
            <p className="mb-6 text-sm text-muted-foreground">Un logo, un icono o una foto de móvil. Primero la analizaremos para entender bien su diseño.</p>
            <label
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={clsx(
                'flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition',
                dragging ? 'border-primary bg-primary/10' : 'border-border hover:border-foreground/30',
                sourceUrl ? 'min-h-[260px]' : 'min-h-[320px]',
              )}
            >
              <input type="file" accept="image/*" className="hidden" onChange={onFileInput} />
              {sourceUrl ? (
                <>
                  <img src={sourceUrl} alt="Imagen subida" className="max-h-[300px] max-w-full rounded-sm object-contain" />
                  <span className="mt-3 text-sm font-medium">{file?.name}</span>
                  <span className="mt-1 text-xs text-primary">Haz clic o arrastra otra para cambiarla</span>
                </>
              ) : (
                <>
                  <span className="flex size-14 items-center justify-center rounded-full bg-brand-muted text-primary" aria-hidden="true">
                    <ImageUpIcon className="size-7" />
                  </span>
                  <span className="mt-4 text-base font-medium">Arrastra aquí tu logo o foto</span>
                  <span className="mt-1 text-sm text-muted-foreground">o haz clic para elegirla</span>
                  <span className="mt-3 text-xs text-muted-foreground">PNG, JPG, WebP… cualquier formato que lea tu navegador</span>
                </>
              )}
            </label>
            <button
              type="button"
              onClick={() => setGuiaAbierta(true)}
              className="mt-4 flex items-center gap-1.5 self-center rounded-sm text-sm text-primary hover:underline focus-ring"
            >
              <CameraIcon className="size-4" />
              ¿Es una foto de móvil? Cómo hacerla bien
            </button>

            {proyectos.length > 0 && (
              <div className="mt-10">
                <h3 className="mb-1 text-sm font-semibold">Mis proyectos</h3>
                <p className="mb-3 text-xs text-muted-foreground">
                  Todo se guarda solo. Ábrelos para seguir donde lo dejaste.
                </p>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {proyectos.map((p) => (
                    <li
                      key={p.id}
                      className={clsx(
                        'group flex gap-3 rounded-lg border bg-card p-2 transition',
                        p.id === proyectoId ? 'border-primary/70' : 'border-border hover:border-foreground/30',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => void abrirProyecto(p.id)}
                        disabled={p.id === proyectoId}
                        className="flex min-w-0 flex-1 gap-3 text-left disabled:cursor-default"
                        title={p.id === proyectoId ? 'Es el proyecto abierto' : 'Abrir y continuar'}
                      >
                        <span className="h-16 w-16 shrink-0 overflow-hidden rounded-sm bg-white">
                          {p.miniatura && <img src={p.miniatura} alt="" className="h-full w-full object-contain" />}
                        </span>
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium">{p.nombre}</span>
                          <span className="block text-xs text-muted-foreground">{fechaRelativa(p.actualizado)}</span>
                          <span className="mt-1 flex flex-wrap gap-1 text-[11px]">
                            {p.analizado && <span className="rounded-sm bg-success/10 px-1.5 text-success">Analizado</span>}
                            {p.redibujos > 0 && (
                              <span className="rounded-sm bg-primary/10 px-1.5 text-primary">
                                {p.redibujos} redibujo{p.redibujos === 1 ? '' : 's'}
                              </span>
                            )}
                            {esAdmin && p.gastoUsd > 0 && <span className="rounded-sm bg-muted px-1.5 text-muted-foreground">{p.gastoUsd.toFixed(3)} $</span>}
                            {p.id === proyectoId && <span className="rounded-sm bg-primary/20 px-1.5 text-primary">Abierto</span>}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void eliminarProyecto(p)}
                        className="self-start px-1 text-faint-foreground opacity-0 transition hover:text-danger group-hover:opacity-100 focus:opacity-100"
                        aria-label={`Borrar el proyecto ${p.nombre}`}
                        title="Borrar de este navegador"
                      >
                        <XIcon className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* 2. Analizar (kept mounted so the report survives navigation) */}
        <section className={seccion('analizar', 'overflow-auto')}>
          <div className="mx-auto grid max-w-7xl gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
            <Pane title="Imagen">
              {sourceUrl ? (
                // Sized to the image, so the analysis' normalised boxes map onto it.
                <div className="relative inline-block cursor-zoom-in overflow-hidden" onClick={() => setVisorAbierto(true)} title="Ampliar">
                  <span className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-sm bg-background/80 px-1.5 py-0.5 text-xs"><ZoomInIcon className="size-3.5" /></span>
                  <img src={sourceUrl} alt="Imagen a analizar" className="block max-h-[60vh] max-w-full" />
                  {analisis && resaltado && (
                    <Marca
                      caja={
                        resaltado.tipo === 'e'
                          ? analisis.analisis.elementos[resaltado.indice]?.caja
                          : analisis.analisis.textos[resaltado.indice]?.caja
                      }
                    />
                  )}
                </div>
              ) : (
                <Empty>Aún no hay imagen</Empty>
              )}
            </Pane>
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
          </div>
        </section>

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
        <section className={seccion('redibujar', 'overflow-auto')}>
          <div className="mx-auto max-w-6xl p-4">
            <RedrawPanel
              file={file}
              originalUrl={enderezada?.url ?? sourceUrl}
              fuente={enderezada?.url ?? null}
              onEnderezar={() => irA('enderezar')}
              proyecto={proyectoId}
              esAdmin={esAdmin}
              analisis={listo ? analisis : null}
              versiones={versiones}
              setVersiones={setVersiones}
              elegida={elegida}
              setElegida={setElegida}
            />
          </div>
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
        <section className={seccion('vectorizar', 'overflow-auto')}>
          {entrada && (
            <div className="mx-auto max-w-7xl space-y-4 p-4">
              {entrada.raster.width !== entrada.originalWidth && (
                <p className="rounded-md border border-warning/40 bg-warning-muted px-4 py-2 text-xs text-warning">
                  Reducida de {entrada.originalWidth}×{entrada.originalHeight} a {entrada.raster.width}×{entrada.raster.height}: por encima de{' '}
                  {MAX_DIMENSION}px no cabe en la memoria de WebAssembly.
                </p>
              )}
              <div className="grid gap-4 md:grid-cols-2">
                <Pane title={entrada.titulo}>
                  <img
                    src={entrada.url}
                    alt={entrada.titulo}
                    onClick={() => setVisorAbierto(true)}
                    className="max-h-[55vh] max-w-full cursor-zoom-in object-contain"
                  />
                </Pane>
                <Pane title={busy ? 'SVG · vectorizando…' : 'SVG'}>
                  {report ? (
                    <div
                      onClick={() => setVisorAbierto(true)}
                      title="Ampliar y comparar"
                      className="w-full cursor-zoom-in [&>svg]:h-auto [&>svg]:max-h-[55vh] [&>svg]:w-full"
                      // Our own engine's output: no scripts, no external references.
                      dangerouslySetInnerHTML={{ __html: report.svg }}
                    />
                  ) : (
                    <Empty>{busy ? 'Trabajando…' : 'Nada que mostrar'}</Empty>
                  )}
                </Pane>
              </div>

              {report && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  <Stat label="Formas" value={String(report.shapes)} />
                  <Stat label="Nodos" value={report.nodes.toLocaleString()} />
                  <Stat label="Primitivas" value={`${report.circles}c ${report.ellipses}e ${report.rects}r`} />
                  <Stat label="Precisión" value={report.accuracy.toFixed(5)} />
                  <Stat label="Tamaño SVG" value={formatBytes(report.svg.length)} />
                  <Stat label="Tiempo" value={elapsedMs === null ? '—' : `${Math.round(elapsedMs)} ms`} />
                </div>
              )}

              <details className="rounded-lg border border-border bg-card p-4">
                <summary className="cursor-pointer text-sm font-semibold">Ajustes avanzados del trazado</summary>
                <div className="mt-4 grid gap-5 md:grid-cols-2">
                  <label className="block text-sm">
                    <span className="font-medium">Tipo de trazado</span>
                    <select
                      value={options.mode}
                      onChange={(event) => {
                        const modo = modos.find((m) => m.id === event.target.value)!;
                        setOptions((prev) => ({ ...prev, ...modo.opciones, mode: modo.id }));
                      }}
                      className="mt-1 w-full rounded-sm border border-border bg-card px-2 py-1.5 text-sm"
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
                    hint="Máximo de colores. Si vienes del Estudio, ya está ajustado a tu paleta."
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
                  La precisión es 1 − el error medio de cobertura, medido renderizando el SVG y comparándolo con la imagen trazada. Léela
                  junto al número de nodos: cualquier vectorizador gana precisión añadiendo geometría.
                </p>
              </details>
            </div>
          )}
        </section>
      </main>

      {/* ---------------------------------------------- bottom: actions */}
      <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-card px-3 py-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] sm:px-5">
        {atras ? (
          <Button variant="ghost" onClick={() => irA(atras!)}>
            <ArrowLeftIcon />
            Atrás
          </Button>
        ) : (
          <span />
        )}
        <p className="min-w-0 flex-1 truncate text-center text-xs text-muted-foreground sm:text-sm">{pista}</p>
        {secundaria && (
          <Button variant="outline" onClick={secundaria.onClick} disabled={secundaria.disabled}>
            {secundaria.etiqueta}
          </Button>
        )}
        {principal && (
          <Button onClick={principal.onClick} disabled={principal.disabled}>
            {/* Labels end with "→" to mean "next step"; that becomes an icon. */}
            {principal.etiqueta.replace(/\s*→$/, '')}
            {principal.etiqueta.endsWith('→') && <ArrowRightIcon />}
          </Button>
        )}
      </footer>

      {vistaAdmin && <PanelAdmin onVolver={() => irA(paso)} onSesion={setUsuarioAdmin} />}

      {visorAbierto && imagenesVisor.length > 0 && <Visor imagenes={imagenesVisor} onCerrar={() => setVisorAbierto(false)} />}
      {guiaAbierta && <GuiaFotos onCerrar={() => setGuiaAbierta(false)} />}
    </div>
  );
}

// ------------------------------------------------------------------ pieces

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
      className={clsx(
        'hidden shrink-0 items-center gap-1.5 text-xs md:flex',
        estado === 'error' ? 'text-danger' : 'text-muted-foreground',
      )}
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
function GuiaFotos({ onCerrar }: { onCerrar: () => void }) {
  useEffect(() => {
    const alTeclear = (event: KeyboardEvent) => event.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [onCerrar]);
  const consejos: [React.ReactNode, string, string][] = [
    [<SmartphoneIcon key="a" />, 'De frente', 'Móvil paralelo al logo, sin inclinarlo. Cuanto más de frente, menos hay que enderezar.'],
    [<ZoomInIcon key="b" />, 'Que ocupe la foto', 'Acércate hasta que el logo llene casi toda la pantalla. Mejor acercarse que usar el zoom.'],
    [<LightbulbIcon key="c" />, 'Buena luz, sin flash', 'Luz natural o uniforme. El flash crea brillos y reflejos que se confunden con el diseño.'],
    [<ShirtIcon key="d" />, 'Tela estirada', 'Si es una camiseta o gorra, estírala sobre una mesa para quitar arrugas.'],
    [<FocusIcon key="e" />, 'Enfocada', 'Toca la pantalla sobre el logo para enfocar y espera un segundo antes de disparar.'],
  ];
  return (
    <div role="dialog" aria-modal="true" aria-label="Cómo fotografiar un logo" className="fixed inset-0 z-60 flex items-center justify-center bg-background/80 p-4" onClick={onCerrar}>
      <div className="max-h-full w-full max-w-lg overflow-auto rounded-xl border border-border bg-card p-5" onClick={(event) => event.stopPropagation()}>
        <h2 className="text-lg font-semibold">Cómo fotografiar un logo</h2>
        <p className="mt-1 text-sm text-muted-foreground">Puedes enviar estos consejos a tus clientes.</p>
        <ul className="mt-4 space-y-3">
          {consejos.map(([icono, titulo, texto]) => (
            <li key={titulo} className="flex gap-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-muted text-primary [&_svg]:size-4.5" aria-hidden="true">
                {icono}
              </span>
              <span>
                <span className="block text-sm font-medium">{titulo}</span>
                <span className="block text-sm text-muted-foreground">{texto}</span>
              </span>
            </li>
          ))}
        </ul>
        <button type="button" onClick={onCerrar} className="mt-5 w-full rounded-md bg-primary py-2 text-sm font-semibold text-primary-foreground">
          Entendido
        </button>
      </div>
    </div>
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
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function Pane({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
      <div className="flex min-h-[260px] items-center justify-center bg-damero p-3">
        {children}
      </div>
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

function Empty({ children }: { children: React.ReactNode }) {
  return <span className="text-sm text-faint-foreground">{children}</span>;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border bg-card px-3 py-2">
      <div className="text-xs uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-sm">{value}</div>
    </div>
  );
}
