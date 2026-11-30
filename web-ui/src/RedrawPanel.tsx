import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { CropIcon, ZoomInIcon } from 'lucide-react';

import { ResultadoAnalisis, prepararImagen } from './analysis';
import { ErrorApi, Fondo, PeticionRedibujo, Resolucion, Version, costeEstimado, redibujar } from './redraw';
import { vistaPrompt } from './admin/api';
import Visor from './Visor';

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
}: {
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
  const [cantidad, setCantidad] = useState(2);
  const [resolucion, setResolucion] = useState<Resolucion>('2K');
  const [fondo, setFondo] = useState<Fondo>('blanco');
  const [extra, setExtra] = useState('');
  const [creativo, setCreativo] = useState(false);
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
      actualizar(id, { estado: 'lista', imagen: r.imagen, costeUsd: r.costeUsd, ms: r.ms, idServidor: r.idServidor });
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
  const listas = versiones.filter((v) => v.estado === 'lista' && v.imagen);
  const ampliadaVersion = listas.find((v) => v.id === ampliada);

  return (
    <div className={clsx('rounded-lg border bg-card', listo ? 'border-border' : 'border-dashed border-border opacity-60')}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <Icono estado={elegidaVersion ? 'listo' : generando ? 'generando' : 'pendiente'} />
          <div>
            <h2 className="text-sm font-semibold">Redibujo en limpio</h2>
            <p className="text-xs text-muted-foreground">
              {!listo && 'Disponible cuando termine el análisis.'}
              {listo && !versiones.length && 'Genera versiones limpias del logo, en colores planos, a partir del análisis.'}
              {listo && generando && 'Generando versiones… (unos segundos cada una)'}
              {listo && !generando && versiones.length > 0 && !elegidaVersion && 'Elige la versión que mejor conserve el diseño.'}
              {elegidaVersion && <span className="font-medium text-success">Versión elegida · lista para la siguiente fase</span>}
            </p>
          </div>
        </div>
        {esAdmin && gasto > 0 && <span className="text-xs text-muted-foreground">Gasto en redibujos: {usd(gasto)}</span>}
      </div>

      {listo && (
        <div className="space-y-4 px-4 py-4">
          {(analisis!.analisis.captura.es_foto || fuente) && (
            <div
              className={clsx(
                'flex flex-wrap items-center justify-between gap-2 rounded-sm border px-3 py-2 text-xs',
                fuente ? 'border-success/40 bg-success-muted text-success' : 'border-warning/40 bg-warning-muted text-warning',
              )}
            >
              <span>
                {fuente
                  ? 'Se enviará la foto enderezada (vista de frente).'
                  : `Es una foto de móvil (perspectiva ${analisis!.analisis.captura.perspectiva}). Enderézala antes de redibujar para obtener un resultado más fiel.`}
              </span>
              <button type="button" onClick={onEnderezar} className="rounded-md border border-current px-2.5 py-1 font-semibold">
                <CropIcon className="me-1 inline size-3.5 align-[-2px]" />{fuente ? 'Ajustar enderezado' : 'Enderezar foto'}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Modo</span>
            <div className="flex overflow-hidden rounded-md border border-border">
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
                  className={clsx('px-3 py-1.5', creativo === valor ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
                >
                  {nombre}
                </button>
              ))}
            </div>
            <span className="text-muted-foreground">
              {creativo
                ? 'Tus indicaciones tienen prioridad (añadir textos, elementos, colores…).'
                : 'Copia exacta del diseño original.'}
            </span>
          </div>

          <label className="block text-xs text-muted-foreground">
            {creativo ? 'Cambios que quieres (obligatorio en modo creativo)' : 'Indicaciones extra (opcional)'}
            <input
              value={extra}
              onChange={(event) => setExtra(event.target.value)}
              placeholder="Ej.: la cara del sol más simple, más hojas en el laurel, letras más gruesas…"
              className="mt-1 w-full rounded-sm border border-border bg-card px-2 py-1.5 text-sm text-foreground placeholder:text-faint-foreground"
            />
          </label>

          {/* Admin only: the instruction is part of the product's know-how. */}
          {esAdmin && <div>
            <button type="button" onClick={() => setVerPrompt((v) => !v)} className="text-xs text-primary hover:underline">
              {verPrompt ? 'Ocultar' : 'Ver / editar'} la instrucción completa que se envía a la IA
              <span className="ms-1.5 rounded-sm bg-muted px-1 py-px text-[10px] text-muted-foreground">admin</span>
            </button>
            {verPrompt && (
              <div className="mt-2">
                <textarea
                  value={prompt}
                  rows={12}
                  onChange={(event) => {
                    setPrompt(event.target.value);
                    setEditado(true);
                  }}
                  className="w-full rounded-sm border border-border bg-background p-2 font-mono text-[11px] leading-relaxed text-foreground/90"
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
          </div>}

          <div className="flex flex-wrap items-end gap-3">
            <Campo etiqueta="Versiones">
              <select value={cantidad} onChange={(event) => setCantidad(Number(event.target.value))} className="rounded-sm border border-border bg-card px-2 py-1.5 text-xs">
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Campo>
            <Campo etiqueta="Resolución">
              <select value={resolucion} onChange={(event) => setResolucion(event.target.value as Resolucion)} className="rounded-sm border border-border bg-card px-2 py-1.5 text-xs">
                <option value="2K">2K (recomendado para vectorizar)</option>
                <option value="1.5K">1.5K</option>
                <option value="1K">1K (más barato)</option>
              </select>
            </Campo>
            <Campo etiqueta="Fondo">
              <select value={fondo} onChange={(event) => setFondo(event.target.value as Fondo)} className="rounded-sm border border-border bg-card px-2 py-1.5 text-xs">
                <option value="blanco">Blanco</option>
                <option value="transparente">Transparente</option>
              </select>
            </Campo>
            <button
              type="button"
              disabled={generando || (manual && !prompt.trim())}
              onClick={() => generar(cantidad)}
              className="rounded-md bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
            >
              {versiones.length ? `Generar ${cantidad} más` : `Redibujar ${cantidad} ${cantidad === 1 ? 'versión' : 'versiones'}`}{esAdmin && ` (≈ ${usd(costeEstimado(resolucion, cantidad))})`}
            </button>
            {generando && (
              <button
                type="button"
                onClick={() => {
                  controlador.current?.abort();
                  cola.current = [];
                  enCurso.current = 0;
                  setVersiones((lista) => lista.filter((v) => v.estado !== 'generando' && v.estado !== 'en-cola'));
                }}
                className="rounded-md border border-border px-3 py-2 text-xs hover:border-foreground/30"
              >
                Cancelar
              </button>
            )}
          </div>
          {esAdmin && (
            <p className="text-[11px] text-faint-foreground">
              <span className="me-1.5 rounded-sm bg-muted px-1 py-px text-[10px]">admin</span>
              La imagen y la instrucción se envían a OpenRouter, al modelo de redibujo elegido en el panel. Una generación fallida no se cobra.
            </p>
          )}

          {versiones.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {versiones.map((v, i) => (
                <div
                  key={v.id}
                  className={clsx(
                    'overflow-hidden rounded-lg border',
                    v.id === elegida ? 'border-success ring-2 ring-success/40' : 'border-border',
                  )}
                >
                  <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-xs text-muted-foreground">
                    <span>
                      Versión {i + 1}
                      {v.id === elegida && <span className="ml-2 text-success">✓ Elegida</span>}
                    </span>
                    {esAdmin && v.estado === 'lista' && v.ms !== undefined && (
                      <span className="text-faint-foreground">
                        {(v.ms / 1000).toFixed(0)} s{v.costeUsd ? ` · ${usd(v.costeUsd)}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex aspect-square items-center justify-center bg-damero p-2">
                    {v.estado === 'generando' && <span className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />}
                    {v.estado === 'en-cola' && <span className="text-xs text-muted-foreground">En cola… (se generan de {SIMULTANEAS} en {SIMULTANEAS})</span>}
                    {v.estado === 'error' && (
                      <div className="max-w-xs px-4 text-center">
                        <p className="text-xs text-danger">{v.error}</p>
                        {v.codigo && <p className="mt-1 font-mono text-[10px] text-faint-foreground">{v.codigo}</p>}
                        <button
                          type="button"
                          onClick={() => reintentar(v.id)}
                          title={
                            v.reintentable
                              ? 'Volver a pedir esta versión con la misma instrucción'
                              : 'Volver a pedirla. Ojo: si el error no fue de conexión, puede repetirse'
                          }
                          className="mt-3 rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90"
                        >
                          ↻ Reintentar{esAdmin && ` (≈ ${usd(costeEstimado(pedidos.current.get(v.id)?.resolucion ?? resolucion, 1))})`}
                        </button>
                      </div>
                    )}
                    {v.estado === 'lista' && v.imagen && (
                      <button type="button" onClick={() => setAmpliada(v.id)} className="h-full w-full cursor-zoom-in" title="Ampliar y comparar con el original">
                        <img src={v.imagen} alt={`Versión ${i + 1}`} className="h-full w-full object-contain" />
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 border-t border-border px-3 py-2 text-xs">
                    {v.estado === 'lista' && (
                      <>
                        <button
                          type="button"
                          onClick={() => setElegida(v.id === elegida ? null : v.id)}
                          className={clsx(
                            'rounded-sm px-2.5 py-1 font-medium',
                            v.id === elegida ? 'bg-success text-success-foreground' : 'bg-muted text-foreground hover:bg-accent',
                          )}
                        >
                          {v.id === elegida ? '✓ Elegida' : 'Elegir esta'}
                        </button>
                        <button type="button" onClick={() => setAmpliada(v.id)} className="text-muted-foreground hover:text-foreground">
                          <ZoomInIcon className="me-1 inline size-3.5 align-[-2px]" />Comparar
                        </button>
                        <button type="button" onClick={() => descargar(v)} className="text-muted-foreground hover:text-foreground">
                          Descargar PNG
                        </button>
                      </>
                    )}
                    {v.estado !== 'generando' && v.estado !== 'en-cola' && (
                      <button
                        type="button"
                        onClick={() => {
                          setVersiones((lista) => lista.filter((x) => x.id !== v.id));
                          if (v.id === elegida) setElegida(null);
                        }}
                        className="ml-auto text-faint-foreground hover:text-danger"
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {ampliadaVersion?.imagen && originalUrl && (
        <Visor
          imagenes={[
            { titulo: 'Original', src: originalUrl },
            { titulo: `Versión ${versiones.indexOf(ampliadaVersion) + 1}`, src: ampliadaVersion.imagen },
          ]}
          onCerrar={() => setAmpliada(null)}
          pie={
            <>
              {/* Switching version keeps the zoom, so the same detail can be
                  compared across every version. */}
              {listas.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setAmpliada(v.id)}
                  className={clsx(
                    'rounded-md border px-3 py-1.5 text-xs',
                    v.id === ampliada ? 'border-primary bg-primary/20 text-primary' : 'border-border hover:border-foreground/30',
                  )}
                >
                  Versión {versiones.indexOf(v) + 1}
                  {v.id === elegida && ' ✓'}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setAmpliada(null);
                  setElegida(ampliadaVersion.id);
                }}
                className={clsx(
                  'ml-2 rounded-md px-4 py-1.5 text-xs font-semibold',
                  ampliadaVersion.id === elegida ? 'bg-success/30 text-success' : 'bg-success text-success-foreground',
                )}
              >
                {ampliadaVersion.id === elegida ? '✓ Elegida' : 'Elegir esta versión'}
              </button>
            </>
          }
        />
      )}
    </div>
  );
}

function Campo({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  return (
    <label className="block text-xs text-muted-foreground">
      <span className="mb-1 block">{etiqueta}</span>
      {children}
    </label>
  );
}

function Icono({ estado }: { estado: 'listo' | 'generando' | 'pendiente' }) {
  if (estado === 'listo') {
    return (
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-success text-success-foreground">
        <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        </svg>
      </span>
    );
  }
  if (estado === 'generando') return <span className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />;
  return <span className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-[10px] text-muted-foreground">2</span>;
}
