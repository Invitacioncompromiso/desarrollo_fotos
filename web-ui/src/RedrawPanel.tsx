import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangleIcon, CheckIcon, CropIcon, DownloadIcon, Loader2Icon, Trash2Icon, WandSparklesIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';

import { ResultadoAnalisis, prepararImagen } from './analysis';
import { ErrorApi, Fondo, PeticionRedibujo, Resolucion, Version, costeEstimado, redibujar } from './redraw';
import { vistaPrompt } from './admin/api';
import { simulando } from './simulacion';
import { valoresActuales } from './configuracion';
import Visor from './Visor';
import { CabeceraPanel, Espacio, SeccionPanel } from './Espacio';

/** Generations in flight at once. Four 2K requests together invite dropped connections. */
const SIMULTANEAS = 2;

const usd = (valor: number) => `${valor.toFixed(3)} $`;

// Seeded from the clock so ids never collide with versions restored from an
// earlier session.
let siguienteId = Date.now();

export default function RedrawPanel({
  file,
  originalUrl,
  analisis,
  versiones,
  setVersiones,
  elegida,
  setElegida,
  fuente,
  onEnderezar,
  proyecto,
  esAdmin,
  activo = true,
}: {
  /** The step is on screen (keyboard zoom for its viewer). */
  activo?: boolean;
  /** Project id, so the local server keeps a disk copy of every paid version. */
  proyecto: string | null;
  /** Only an administrator may see or edit the full instruction sent to the AI. */
  esAdmin: boolean;
  /** Straightened photo to send instead of the original, if any. */
  fuente: string | null;
  onEnderezar: () => void;
  file: File | null;
  originalUrl: string | null;
  analisis: ResultadoAnalisis | null;
  versiones: Version[];
  setVersiones: React.Dispatch<React.SetStateAction<Version[]>>;
  elegida: number | null;
  setElegida: (id: number | null) => void;
}) {
  const [cantidad, setCantidad] = useState(() => valoresActuales().redibujo.versiones);
  const [resolucion, setResolucion] = useState<Resolucion>(() => valoresActuales().redibujo.resolucion);
  const [fondo, setFondo] = useState<Fondo>(() => valoresActuales().redibujo.fondo);
  const [extra, setExtra] = useState('');
  const [creativo, setCreativo] = useState(() => valoresActuales().redibujo.modo === 'creativo');
  const [prompt, setPrompt] = useState('');
  const [editado, setEditado] = useState(false);
  const [verPrompt, setVerPrompt] = useState(false);
  const [gasto, setGasto] = useState(0);
  /** Id of the version open in the viewer. */
  const [ampliada, setAmpliada] = useState<number | null>(null);
  const controlador = useRef<AbortController | null>(null);

  // Administrator only: show the instruction the server would build, kept in
  // step with the analysis and options until it is taken over by hand.
  useEffect(() => {
    if (!esAdmin || !verPrompt || !analisis || editado) return;
    let vivo = true;
    const espera = setTimeout(() => {
      vistaPrompt({ analisis: analisis.analisis, fondo, pedido: extra, creativo, enderezada: Boolean(fuente) })
        .then((r) => vivo && setPrompt(r.prompt))
        .catch((e) => vivo && setPrompt(`(No se pudo obtener la instrucción: ${e instanceof Error ? e.message : String(e)})`));
    }, 300);
    return () => {
      vivo = false;
      clearTimeout(espera);
    };
  }, [esAdmin, verPrompt, analisis, fondo, extra, editado, fuente, creativo]);

  // A new image starts phase 2 from scratch.
  useEffect(() => {
    controlador.current?.abort();
    cola.current = [];
    imagenPreparada.current = null;
    setEditado(false);
    setExtra('');
    // Each new image starts from the defaults set in the panel.
    const v = valoresActuales().redibujo;
    setCantidad(v.versiones);
    setResolucion(v.resolucion);
    setFondo(v.fondo);
    setCreativo(v.modo === 'creativo');
  }, [file]);

  const generando = versiones.some((v) => v.estado === 'generando' || v.estado === 'en-cola');
  const listo = Boolean(analisis);
  /** The administrator rewrote the instruction by hand: it is sent as is. */
  const manual = esAdmin && editado;

  // ------------------------------------------------------------ queue
  // Versions wait in a queue and run SIMULTANEAS at a time. Each remembers the
  // analysis and settings it was requested with, so a retry repeats exactly it.
  const cola = useRef<number[]>([]);
  const enCurso = useRef(0);
  const pedidos = useRef(new Map<number, PeticionRedibujo>());
  const imagenPreparada = useRef<{ clave: string; datos: string } | null>(null);

  const actualizar = (id: number, cambio: Partial<Version>) =>
    setVersiones((lista) => lista.map((v) => (v.id === id ? { ...v, ...cambio } : v)));

  /** The image sent to the model, encoded once per source and reused by every version. */
  async function obtenerImagen(): Promise<string> {
    const clave = fuente ?? `${file!.name}:${file!.size}:${file!.lastModified}`;
    if (imagenPreparada.current?.clave === clave) return imagenPreparada.current.datos;
    // The straightened photo, when there is one, replaces the original.
    const entrada = fuente ? await (await fetch(fuente)).blob() : file!;
    const datos = await prepararImagen(entrada);
    imagenPreparada.current = { clave, datos };
    return datos;
  }

  async function procesar(id: number, signal: AbortSignal) {
    const pedido = pedidos.current.get(id);
    if (!pedido) return;
    actualizar(id, { estado: 'generando', error: undefined, codigo: undefined });
    try {
      const imagen = await obtenerImagen();
      const r = await redibujar(imagen, pedido, { signal, proyecto });
      if (r.costeUsd) setGasto((g) => g + r.costeUsd!);
      actualizar(id, { estado: 'lista', imagen: r.imagen, costeUsd: r.costeUsd, ms: r.ms, idServidor: r.idServidor, simulada: r.simulada });
    } catch (causa) {
      if (signal.aborted) return;
      const api = causa instanceof ErrorApi ? causa : null;
      actualizar(id, {
        estado: 'error',
        error: causa instanceof Error ? causa.message : String(causa),
        codigo: api?.codigo,
        reintentable: api ? api.reintentable : true,
      });
    }
  }

  function bombear() {
    const signal = controlador.current?.signal;
    if (!signal || signal.aborted) return;
    while (enCurso.current < SIMULTANEAS && cola.current.length) {
      const id = cola.current.shift()!;
      enCurso.current++;
      void procesar(id, signal).finally(() => {
        enCurso.current--;
        bombear();
      });
    }
  }

  function encolar(ids: number[]) {
    if (!controlador.current || controlador.current.signal.aborted) {
      controlador.current = new AbortController();
      enCurso.current = 0;
    }
    cola.current.push(...ids);
    bombear();
  }

  function generar(n: number) {
    if (!file || !analisis || (manual && !prompt.trim())) return;
    const peticion: PeticionRedibujo = {
      analisis: analisis.analisis,
      pedido: extra,
      creativo,
      enderezada: Boolean(fuente),
      resolucion,
      fondo,
      prompt: manual ? prompt : undefined,
    };
    const nuevas: Version[] = Array.from({ length: n }, () => ({ id: siguienteId++, estado: 'en-cola' }));
    for (const v of nuevas) pedidos.current.set(v.id, peticion);
    setVersiones((lista) => [...lista, ...nuevas]);
    setAmpliada(nuevas[0].id);
    encolar(nuevas.map((v) => v.id));
  }

  function reintentar(id: number) {
    actualizar(id, { estado: 'en-cola', error: undefined, codigo: undefined });
    encolar([id]);
  }

  function descargar(version: Version) {
    if (!version.imagen || !file) return;
    const a = document.createElement('a');
    a.href = version.imagen;
    a.download = `${file.name.replace(/\.[^.]+$/, '')}.redibujo-${version.id}.png`;
    a.click();
  }

  const elegidaVersion = versiones.find((v) => v.id === elegida);
  // The version on the canvas: the one clicked in the strip, else the chosen one, else the newest.
  const mostrada = versiones.find((v) => v.id === ampliada) ?? elegidaVersion ?? versiones[versiones.length - 1] ?? null;
  const numero = (v: Version) => versiones.indexOf(v) + 1;
  const SELECT = 'w-full rounded-md border border-input bg-card px-2 py-1.5 text-xs';

  const panel = (
    <>
      <CabeceraPanel
        icono={<WandSparklesIcon />}
        titulo="Redibujar en limpio"
        extra={esAdmin && gasto > 0 ? <span className="text-[11px] text-muted-foreground">{usd(gasto)}</span> : undefined}
      >
        {!listo ? (
          'Disponible cuando termine el análisis.'
        ) : generando ? (
          'Generando versiones… (unos segundos cada una)'
        ) : elegidaVersion ? (
          <span className="font-medium text-success">Versión {numero(elegidaVersion)} elegida · lista para limpiar</span>
        ) : versiones.length ? (
          'Elige la versión que mejor conserve el diseño.'
        ) : (
          'Genera versiones limpias del logo, en colores planos, a partir del análisis.'
        )}
      </CabeceraPanel>

      {listo && (
        <>
          {(analisis!.analisis.captura.es_foto || fuente) && (
            <SeccionPanel>
              <div
                className={clsx(
                  'rounded-md border px-3 py-2 text-xs',
                  fuente ? 'border-success/40 bg-success-muted text-success' : 'border-warning/40 bg-warning-muted text-warning',
                )}
              >
                <p>
                  {fuente
                    ? 'Se enviará la foto enderezada (vista de frente).'
                    : `Es una foto de móvil (perspectiva ${analisis!.analisis.captura.perspectiva}). Enderézala antes para un resultado más fiel.`}
                </p>
                <button type="button" onClick={onEnderezar} className="mt-1.5 font-semibold underline-offset-2 hover:underline">
                  <CropIcon className="me-1 inline size-3.5 align-[-2px]" />
                  {fuente ? 'Ajustar enderezado' : 'Enderezar foto'}
                </button>
              </div>
            </SeccionPanel>
          )}

          <SeccionPanel titulo="Modo">
            <div className="grid grid-cols-2 overflow-hidden rounded-md border border-border text-xs">
              {(
                [
                  [false, 'Fiel', 'Copia exacta del diseño; las indicaciones solo ajustan detalles'],
                  [true, 'Creativo', 'Tus indicaciones mandan: puede añadir, quitar o cambiar elementos y textos'],
                ] as [boolean, string, string][]
              ).map(([valor, nombre, ayuda]) => (
                <button
                  key={nombre}
                  type="button"
                  title={ayuda}
                  onClick={() => setCreativo(valor)}
                  className={clsx('px-3 py-1.5 font-medium', creativo === valor ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
                >
                  {nombre}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-muted-foreground">
              {creativo ? 'Tus indicaciones tienen prioridad (añadir textos, elementos, colores…).' : 'Copia exacta del diseño original.'}
            </p>
            <label className="mt-3 block text-xs">
              <span className="font-medium">{creativo ? 'Cambios que quieres' : 'Indicaciones extra (opcional)'}</span>
              <textarea
                value={extra}
                rows={2}
                onChange={(event) => setExtra(event.target.value)}
                placeholder="Ej.: la cara del sol más simple, más hojas en el laurel, letras más gruesas…"
                className="mt-1 w-full resize-y rounded-md border border-input bg-card px-2 py-1.5 text-sm text-foreground placeholder:text-faint-foreground focus-ring"
              />
            </label>

            {/* Admin only: the instruction is part of the product's know-how. */}
            {esAdmin && (
              <div className="mt-2">
                <button type="button" onClick={() => setVerPrompt((v) => !v)} className="text-xs text-primary hover:underline">
                  {verPrompt ? 'Ocultar' : 'Ver / editar'} la instrucción completa
                  <span className="ms-1.5 rounded-sm bg-muted px-1 py-px text-[10px] text-muted-foreground">admin</span>
                </button>
                {verPrompt && (
                  <div className="mt-2">
                    <textarea
                      value={prompt}
                      rows={10}
                      onChange={(event) => {
                        setPrompt(event.target.value);
                        setEditado(true);
                      }}
                      className="w-full rounded-md border border-border bg-background p-2 font-mono text-[11px] leading-relaxed text-foreground/90"
                    />
                    {editado ? (
                      <p className="text-xs text-warning">
                        Editada a mano: se enviará tal cual en lugar de la instrucción publicada.{' '}
                        <button type="button" onClick={() => setEditado(false)} className="text-muted-foreground underline hover:text-foreground">
                          Volver a la publicada
                        </button>
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Montada con las instrucciones publicadas en Panel de desarrollador → Prompts. Si la editas aquí, solo afecta a este redibujo.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </SeccionPanel>

          <SeccionPanel titulo="Generar">
            <div className="grid grid-cols-3 gap-2 text-xs">
              <label className="space-y-1">
                <span className="block text-muted-foreground">Versiones</span>
                <select value={cantidad} onChange={(event) => setCantidad(Number(event.target.value))} className={SELECT}>
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1">
                <span className="block text-muted-foreground">Resolución</span>
                <select value={resolucion} onChange={(event) => setResolucion(event.target.value as Resolucion)} className={SELECT}>
                  <option value="2K">2K</option>
                  <option value="1.5K">1.5K</option>
                  <option value="1K">1K</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="block text-muted-foreground">Fondo</span>
                <select value={fondo} onChange={(event) => setFondo(event.target.value as Fondo)} className={SELECT}>
                  <option value="blanco">Blanco</option>
                  <option value="transparente">Transparente</option>
                </select>
              </label>
            </div>
            <p className="mt-1.5 text-[11px] text-faint-foreground">2K es lo recomendado para vectorizar.</p>
            <div className="mt-3 flex gap-2">
              <Button className="flex-1" disabled={generando || (manual && !prompt.trim())} onClick={() => generar(cantidad)}>
                <WandSparklesIcon />
                {versiones.length ? `Generar ${cantidad} más` : `Redibujar ${cantidad} ${cantidad === 1 ? 'versión' : 'versiones'}`}
                {esAdmin && <span className="opacity-80">{simulando() ? '· simulado' : `≈ ${usd(costeEstimado(resolucion, cantidad))}`}</span>}
              </Button>
              {generando && (
                <Button
                  variant="outline"
                  onClick={() => {
                    controlador.current?.abort();
                    cola.current = [];
                    enCurso.current = 0;
                    setVersiones((lista) => lista.filter((v) => v.estado !== 'generando' && v.estado !== 'en-cola'));
                  }}
                >
                  Cancelar
                </Button>
              )}
            </div>
            {esAdmin && (
              <p className="mt-2 text-[11px] text-faint-foreground">
                <span className="me-1.5 rounded-sm bg-muted px-1 py-px text-[10px]">admin</span>
                La imagen y la instrucción se envían a OpenRouter, al modelo de redibujo elegido en el panel. Una generación fallida no se cobra.
              </p>
            )}
          </SeccionPanel>
        </>
      )}
    </>
  );

  return (
    <Espacio panel={panel}>
      <div className="absolute inset-0 flex flex-col">
        {/* The version on show, compared with the original (or the original alone) */}
        <div className="relative min-h-0 flex-1">
          {mostrada && mostrada.estado !== 'lista' ? (
            <div className="flex h-full items-center justify-center p-6">
              {mostrada.estado === 'error' ? (
                <div className="max-w-sm rounded-lg border border-border bg-card p-5 text-center shadow-sm">
                  <p className="text-sm text-danger">{mostrada.error}</p>
                  {mostrada.codigo && <p className="mt-1 font-mono text-[10px] text-faint-foreground">{mostrada.codigo}</p>}
                  <Button
                    size="sm"
                    className="mt-4"
                    onClick={() => reintentar(mostrada.id)}
                    title={
                      mostrada.reintentable
                        ? 'Volver a pedir esta versión con la misma instrucción'
                        : 'Volver a pedirla. Ojo: si el error no fue de conexión, puede repetirse'
                    }
                  >
                    ↻ Reintentar
                    {esAdmin && !simulando() && ` (≈ ${usd(costeEstimado(pedidos.current.get(mostrada.id)?.resolucion ?? resolucion, 1))})`}
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 text-sm text-muted-foreground">
                  <Loader2Icon className="size-8 animate-spin text-primary" />
                  {mostrada.estado === 'generando' ? `Generando la versión ${numero(mostrada)}…` : `Versión ${numero(mostrada)} en cola (se generan de ${SIMULTANEAS} en ${SIMULTANEAS})`}
                </div>
              )}
            </div>
          ) : (
            <Visor
              incrustado
              activo={activo}
              modoInicial="deslizador"
              imagenes={[
                ...(originalUrl ? [{ titulo: fuente ? 'Enderezada' : 'Original', src: originalUrl }] : []),
                ...(mostrada?.imagen ? [{ titulo: `Versión ${numero(mostrada)}`, src: mostrada.imagen }] : []),
              ]}
              vacio={listo ? 'Genera la primera versión desde el panel.' : 'Disponible cuando termine el análisis.'}
            />
          )}
        </div>

        {/* Versions strip, like the pages of a design */}
        {versiones.length > 0 && (
          <div className="shrink-0 border-t border-border bg-card">
            {mostrada && (
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-1.5 text-xs">
                <span className="font-medium">Versión {numero(mostrada)}</span>
                {mostrada.simulada && <span className="rounded-sm bg-warning-muted px-1.5 py-px text-[10px] font-semibold text-warning">simulada</span>}
                {esAdmin && mostrada.estado === 'lista' && mostrada.ms !== undefined && (
                  <span className="text-faint-foreground">
                    {(mostrada.ms / 1000).toFixed(0)} s{mostrada.costeUsd ? ` · ${usd(mostrada.costeUsd)}` : ''}
                  </span>
                )}
                {mostrada.estado === 'lista' && (
                  <>
                    <Button
                      size="xs"
                      variant={mostrada.id === elegida ? 'default' : 'outline'}
                      className={clsx(mostrada.id === elegida && 'bg-success text-success-foreground hover:bg-success/90')}
                      onClick={() => setElegida(mostrada.id === elegida ? null : mostrada.id)}
                    >
                      <CheckIcon />
                      {mostrada.id === elegida ? 'Elegida' : 'Elegir esta'}
                    </Button>
                    <Button size="xs" variant="ghost" onClick={() => descargar(mostrada)}>
                      <DownloadIcon />
                      PNG
                    </Button>
                  </>
                )}
                {mostrada.estado !== 'generando' && mostrada.estado !== 'en-cola' && (
                  <Button
                    size="xs"
                    variant="ghost"
                    className="ms-auto text-muted-foreground hover:text-danger"
                    onClick={() => {
                      setVersiones((lista) => lista.filter((x) => x.id !== mostrada.id));
                      if (mostrada.id === elegida) setElegida(null);
                    }}
                  >
                    <Trash2Icon />
                    Quitar
                  </Button>
                )}
              </div>
            )}
            <div className="flex gap-2 overflow-x-auto p-2" role="listbox" aria-label="Versiones">
              {versiones.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  role="option"
                  aria-selected={v.id === mostrada?.id}
                  onClick={() => setAmpliada(v.id)}
                  title={`Versión ${numero(v)}${v.id === elegida ? ' (elegida)' : ''}`}
                  className={clsx(
                    'relative flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-md border-2 bg-damero transition focus-ring',
                    v.id === mostrada?.id ? 'border-primary' : 'border-transparent ring-1 ring-border hover:ring-foreground/30',
                  )}
                >
                  {v.estado === 'lista' && v.imagen ? (
                    <img src={v.imagen} alt="" className="size-full object-contain" />
                  ) : v.estado === 'error' ? (
                    <AlertTriangleIcon className="size-5 text-danger" />
                  ) : (
                    <Loader2Icon className={clsx('size-5 text-primary', v.estado === 'generando' ? 'animate-spin' : 'opacity-40')} />
                  )}
                  <span className="absolute bottom-0.5 start-0.5 rounded-sm bg-background/85 px-1 text-[10px] font-semibold">{numero(v)}</span>
                  {v.id === elegida && (
                    <span className="absolute end-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-success text-success-foreground">
                      <CheckIcon className="size-3 stroke-3" />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </Espacio>
  );
}
