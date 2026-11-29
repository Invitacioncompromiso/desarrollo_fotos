import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';

import { ResultadoAnalisis, prepararImagen } from './analysis';
import { ErrorApi, Fondo, Resolucion, Version, construirPrompt, costeEstimado, redibujar } from './redraw';

/** Generations in flight at once. Four 2K requests together invite dropped connections. */
const SIMULTANEAS = 2;

interface Pedido {
  prompt: string;
  resolucion: Resolucion;
  fondo: Fondo;
}
import Visor from './Visor';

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
}: {
  /** Project id, so the local server keeps a disk copy of every paid version. */
  proyecto: string | null;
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

  // Keep the instruction in step with the reviewed analysis, unless the user has
  // taken it over by editing it by hand.
  useEffect(() => {
    if (!analisis || editado) return;
    setPrompt(construirPrompt(analisis.analisis, fondo, extra, { enderezada: Boolean(fuente), creativo }));
  }, [analisis, fondo, extra, editado, fuente, creativo]);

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

  // ------------------------------------------------------------ queue
  // Versions wait in a queue and run SIMULTANEAS at a time. Each remembers the
  // prompt and settings it was requested with, so a retry repeats exactly it.
  const cola = useRef<number[]>([]);
  const enCurso = useRef(0);
  const pedidos = useRef(new Map<number, Pedido>());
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
      const r = await redibujar(imagen, pedido.prompt, { resolucion: pedido.resolucion, fondo: pedido.fondo, signal, proyecto });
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
    if (!file || !prompt.trim()) return;
    const nuevas: Version[] = Array.from({ length: n }, () => ({ id: siguienteId++, estado: 'en-cola' }));
    for (const v of nuevas) pedidos.current.set(v.id, { prompt, resolucion, fondo });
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
    <div className={clsx('rounded-lg border bg-slate-900/50', listo ? 'border-slate-800' : 'border-dashed border-slate-800 opacity-60')}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-3">
          <Icono estado={elegidaVersion ? 'listo' : generando ? 'generando' : 'pendiente'} />
          <div>
            <h2 className="text-sm font-semibold">Redibujo plano con IA</h2>
            <p className="text-xs text-slate-400">
              {!listo && 'Disponible cuando termine el análisis (fase 1).'}
              {listo && !versiones.length && 'Seedream 5.5 redibuja el logo en colores planos usando tu análisis.'}
              {listo && generando && 'Generando versiones… (≈ 20–40 s cada una, en paralelo)'}
              {listo && !generando && versiones.length > 0 && !elegidaVersion && 'Elige la versión que mejor conserve el diseño.'}
              {elegidaVersion && <span className="font-medium text-emerald-300">Versión elegida · lista para la siguiente fase</span>}
            </p>
          </div>
        </div>
        {gasto > 0 && <span className="text-xs text-slate-500">Gasto en redibujos: {usd(gasto)}</span>}
      </div>

      {listo && (
        <div className="space-y-4 px-4 py-4">
          {(analisis!.analisis.captura.es_foto || fuente) && (
            <div
              className={clsx(
                'flex flex-wrap items-center justify-between gap-2 rounded border px-3 py-2 text-xs',
                fuente ? 'border-emerald-700/60 bg-emerald-950/30 text-emerald-200' : 'border-amber-700/60 bg-amber-950/30 text-amber-200',
              )}
            >
              <span>
                {fuente
                  ? '✓ Se enviará la foto enderezada (vista de frente).'
                  : `📷 Es una foto de móvil (perspectiva ${analisis!.analisis.captura.perspectiva}). Enderézala antes de redibujar para que la IA no tenga que adivinar el ángulo.`}
              </span>
              <button type="button" onClick={onEnderezar} className="rounded-md border border-current px-2.5 py-1 font-semibold">
                📐 {fuente ? 'Ajustar enderezado' : 'Enderezar foto'}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-400">Modo</span>
            <div className="flex overflow-hidden rounded-md border border-slate-700">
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
                  className={clsx('px-3 py-1.5', creativo === valor ? 'bg-violet-500 text-white' : 'hover:bg-slate-800')}
                >
                  {nombre}
                </button>
              ))}
            </div>
            <span className="text-slate-500">
              {creativo
                ? 'Tus indicaciones tienen prioridad (añadir textos, elementos, colores…).'
                : 'Copia exacta del diseño original.'}
            </span>
          </div>

          <label className="block text-xs text-slate-400">
            {creativo ? 'Cambios que quieres (obligatorio en modo creativo)' : 'Indicaciones extra (opcional)'}
            <input
              value={extra}
              onChange={(event) => setExtra(event.target.value)}
              placeholder="Ej.: la cara del sol más simple, más hojas en el laurel, letras más gruesas…"
              className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-slate-100 placeholder:text-slate-600"
            />
          </label>

          <div>
            <button type="button" onClick={() => setVerPrompt((v) => !v)} className="text-xs text-violet-300 hover:underline">
              {verPrompt ? 'Ocultar' : 'Ver / editar'} la instrucción completa que se envía a la IA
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
                  className="w-full rounded border border-slate-700 bg-slate-950 p-2 font-mono text-[11px] leading-relaxed text-slate-300"
                />
                {editado && (
                  <button type="button" onClick={() => setEditado(false)} className="text-xs text-slate-400 hover:text-slate-200">
                    Restablecer desde el análisis
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <Campo etiqueta="Versiones">
              <select value={cantidad} onChange={(event) => setCantidad(Number(event.target.value))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs">
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Campo>
            <Campo etiqueta="Resolución">
              <select value={resolucion} onChange={(event) => setResolucion(event.target.value as Resolucion)} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs">
                <option value="2K">2K (recomendado para vectorizar)</option>
                <option value="1.5K">1.5K</option>
                <option value="1K">1K (más barato)</option>
              </select>
            </Campo>
            <Campo etiqueta="Fondo">
              <select value={fondo} onChange={(event) => setFondo(event.target.value as Fondo)} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs">
                <option value="blanco">Blanco</option>
                <option value="transparente">Transparente</option>
              </select>
            </Campo>
            <button
              type="button"
              disabled={generando || !prompt.trim()}
              onClick={() => generar(cantidad)}
              className="rounded-md bg-violet-500 px-4 py-2 text-xs font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:bg-slate-800 disabled:text-slate-500"
            >
              {versiones.length ? `Generar ${cantidad} más` : `Redibujar ${cantidad} ${cantidad === 1 ? 'versión' : 'versiones'}`} (≈ {usd(costeEstimado(resolucion, cantidad))})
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
                className="rounded-md border border-slate-700 px-3 py-2 text-xs hover:border-slate-500"
              >
                Cancelar
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-600">
            La imagen y la instrucción se envían a OpenRouter (Seedream 5.5). Una generación fallida no se cobra.
          </p>

          {versiones.length > 0 && (
            <div className="grid gap-3 sm:grid-cols-2">
              {versiones.map((v, i) => (
                <div
                  key={v.id}
                  className={clsx(
                    'overflow-hidden rounded-lg border',
                    v.id === elegida ? 'border-emerald-500 ring-2 ring-emerald-500/40' : 'border-slate-800',
                  )}
                >
                  <div className="flex items-center justify-between border-b border-slate-800 px-3 py-1.5 text-xs text-slate-400">
                    <span>
                      Versión {i + 1}
                      {v.id === elegida && <span className="ml-2 text-emerald-300">✓ Elegida</span>}
                    </span>
                    {v.estado === 'lista' && v.ms !== undefined && (
                      <span className="text-slate-600">
                        {(v.ms / 1000).toFixed(0)} s{v.costeUsd ? ` · ${usd(v.costeUsd)}` : ''}
                      </span>
                    )}
                  </div>
                  <div className="flex aspect-square items-center justify-center bg-[conic-gradient(#1e293b_90deg,transparent_90deg_180deg,#1e293b_180deg_270deg,transparent_270deg)] bg-[length:16px_16px] p-2">
                    {v.estado === 'generando' && <span className="h-8 w-8 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />}
                    {v.estado === 'en-cola' && <span className="text-xs text-slate-500">En cola… (se generan de {SIMULTANEAS} en {SIMULTANEAS})</span>}
                    {v.estado === 'error' && (
                      <div className="max-w-xs px-4 text-center">
                        <p className="text-xs text-rose-300">{v.error}</p>
                        {v.codigo && <p className="mt-1 font-mono text-[10px] text-slate-600">{v.codigo}</p>}
                        <button
                          type="button"
                          onClick={() => reintentar(v.id)}
                          title={
                            v.reintentable
                              ? 'Volver a pedir esta versión con la misma instrucción'
                              : 'Volver a pedirla. Ojo: si el error no fue de conexión, puede repetirse'
                          }
                          className="mt-3 rounded-md bg-violet-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-400"
                        >
                          ↻ Reintentar (≈ {usd(costeEstimado(pedidos.current.get(v.id)?.resolucion ?? resolucion, 1))})
                        </button>
                      </div>
                    )}
                    {v.estado === 'lista' && v.imagen && (
                      <button type="button" onClick={() => setAmpliada(v.id)} className="h-full w-full cursor-zoom-in" title="Ampliar y comparar con el original">
                        <img src={v.imagen} alt={`Versión ${i + 1}`} className="h-full w-full object-contain" />
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 border-t border-slate-800 px-3 py-2 text-xs">
                    {v.estado === 'lista' && (
                      <>
                        <button
                          type="button"
                          onClick={() => setElegida(v.id === elegida ? null : v.id)}
                          className={clsx(
                            'rounded px-2.5 py-1 font-medium',
                            v.id === elegida ? 'bg-emerald-500 text-slate-950' : 'bg-slate-800 text-slate-200 hover:bg-slate-700',
                          )}
                        >
                          {v.id === elegida ? '✓ Elegida' : 'Elegir esta'}
                        </button>
                        <button type="button" onClick={() => setAmpliada(v.id)} className="text-slate-400 hover:text-slate-200">
                          🔍 Comparar
                        </button>
                        <button type="button" onClick={() => descargar(v)} className="text-slate-400 hover:text-slate-200">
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
                        className="ml-auto text-slate-600 hover:text-rose-300"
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
                    v.id === ampliada ? 'border-violet-400 bg-violet-500/20 text-violet-100' : 'border-slate-700 hover:border-slate-500',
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
                  ampliadaVersion.id === elegida ? 'bg-emerald-500/30 text-emerald-200' : 'bg-emerald-500 text-slate-950',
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
    <label className="block text-xs text-slate-400">
      <span className="mb-1 block">{etiqueta}</span>
      {children}
    </label>
  );
}

function Icono({ estado }: { estado: 'listo' | 'generando' | 'pendiente' }) {
  if (estado === 'listo') {
    return (
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-500 text-slate-950">
        <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        </svg>
      </span>
    );
  }
  if (estado === 'generando') return <span className="h-8 w-8 animate-spin rounded-full border-2 border-violet-500 border-t-transparent" />;
  return <span className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-700 text-[10px] text-slate-500">2</span>;
}
