import React, { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { CameraIcon, CropIcon, LightbulbIcon, MonitorIcon, ScanSearchIcon, XIcon } from 'lucide-react';

import {
  Analisis,
  FormaTexto,
  MODELO_POR_DEFECTO,
  ResultadoAnalisis,
  analizar,
  estadoServidor,
  etiquetaForma,
  etiquetaNitidez,
  modelos,
  prepararImagen,
} from './analysis';

export type EstadoAnalisis = 'sin-imagen' | 'pendiente' | 'analizando' | 'listo' | 'error';

/** Which element or text the pointer is over, so the source image can mark it. */
export type Resaltado = { tipo: 'e' | 't'; indice: number } | null;

function leerPreferencia(clave: string, porDefecto: string) {
  try {
    return localStorage.getItem(clave) ?? porDefecto;
  } catch {
    return porDefecto;
  }
}

function guardarPreferencia(clave: string, valor: string) {
  try {
    localStorage.setItem(clave, valor);
  } catch {
    // Preferences are a convenience; ignore blocked storage.
  }
}

const usd = (valor: number) => (valor < 0.01 ? `${(valor * 100).toFixed(2)} ¢` : `${valor.toFixed(3)} $`);

export default function AnalysisPanel({
  file,
  resultado,
  setResultado,
  estado,
  setEstado,
  setResaltado,
  onUsarColores,
  onEnderezar,
  iniciar,
  proyecto,
  esAdmin,
}: {
  /** Costs, model, tokens and setup hints are for the administrator only. */
  esAdmin: boolean;
  /** Project id, so the local server keeps a disk copy of the paid result. */
  proyecto: string | null;
  onEnderezar: () => void;
  /** Incremented by the wizard to start an analysis (the "Analizar" button). */
  iniciar: number;
  file: File | null;
  resultado: ResultadoAnalisis | null;
  setResultado: React.Dispatch<React.SetStateAction<ResultadoAnalisis | null>>;
  estado: EstadoAnalisis;
  setEstado: (estado: EstadoAnalisis) => void;
  setResaltado: (resaltado: Resaltado) => void;
  onUsarColores: (cantidad: number) => void;
}) {
  const [modelo, setModelo] = useState(() => leerPreferencia('analisis:modelo-v2', MODELO_POR_DEFECTO));
  const [configurado, setConfigurado] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gastoSesion, setGastoSesion] = useState(0);
  const [segundos, setSegundos] = useState(0);
  const peticion = useRef<AbortController | null>(null);

  useEffect(() => {
    void estadoServidor().then((estado) => setConfigurado(estado?.configurado ?? false));
  }, []);

  const ejecutar = useCallback(
    async (forzar = false) => {
      if (!file) return;
      peticion.current?.abort();
      const controlador = new AbortController();
      peticion.current = controlador;
      setEstado('analizando');
      setError(null);
      setSegundos(0);
      const inicio = Date.now();
      const reloj = window.setInterval(() => setSegundos(Math.round((Date.now() - inicio) / 1000)), 500);
      try {
        const imagen = await prepararImagen(file);
        const nuevo = await analizar(imagen, modelo, { forzar, signal: controlador.signal, proyecto });
        if (controlador.signal.aborted) return;
        setResultado(nuevo);
        if (!nuevo.desdeCache && nuevo.costeUsd) setGastoSesion((total) => total + nuevo.costeUsd!);
        setEstado('listo');
      } catch (causa) {
        if (controlador.signal.aborted) return;
        setError(causa instanceof Error ? causa.message : String(causa));
        // A failed re-analysis keeps the good one it was replacing.
        setEstado(forzar ? 'listo' : 'error');
      } finally {
        window.clearInterval(reloj);
      }
    },
    [file, modelo, proyecto, setEstado, setResultado],
  );

  // A different image cancels any analysis in flight. The report itself is
  // owned by the project (App): it may be restored, so it is not cleared here.
  // Analysis only starts when the wizard asks, so uploading never spends money.
  useEffect(() => {
    peticion.current?.abort();
    setError(null);
  }, [file]);

  useEffect(() => {
    if (iniciar > 0 && file) void ejecutar();
    // Only a new request from the wizard should start a run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iniciar]);

  const editar = (cambio: (a: Analisis) => Analisis) =>
    setResultado((actual) => (actual ? { ...actual, analisis: cambio(actual.analisis) } : actual));

  const descargarJson = () => {
    if (!resultado || !file) return;
    const blob = new Blob([JSON.stringify(resultado, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${file.name.replace(/\.[^.]+$/, '')}.analisis.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const a = resultado?.analisis;

  return (
    // Lives in the step's side panel (see Espacio): no card of its own.
    <div>
      {/* Header: status, model and actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <EstadoIcono estado={estado} />
          <div>
            <h2 className="text-sm font-semibold">Análisis de la imagen</h2>
            <p className="text-xs text-muted-foreground">
              {estado === 'sin-imagen' && 'Sube una imagen para analizarla.'}
              {estado === 'pendiente' && (configurado === false ? (esAdmin ? 'Falta configurar la clave de OpenRouter.' : 'El servicio no está disponible en este momento.') : 'Listo para analizar.')}
              {estado === 'analizando' && `Analizando la imagen… ${segundos}s`}
              {estado === 'listo' && resultado && (
                <>
                  <span className="font-medium text-success">Imagen analizada</span>
                  {resultado.modelo === 'simulado' && (
                    <span className="ms-1.5 rounded-sm bg-warning-muted px-1.5 py-px text-[10px] font-semibold text-warning">simulado</span>
                  )}
                  {esAdmin && (
                    <>
                      {' · '}
                      {resultado.desdeCache ? 'desde caché, sin coste' : `${(resultado.ms / 1000).toFixed(1)} s`}
                      {!resultado.desdeCache && resultado.costeUsd != null && ` · ${usd(resultado.costeUsd)}`}
                    </>
                  )}
                </>
              )}
              {estado === 'error' && <span className="text-danger">No se pudo analizar.</span>}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {esAdmin && <select
            value={modelo}
            onChange={(event) => {
              setModelo(event.target.value);
              guardarPreferencia('analisis:modelo-v2', event.target.value);
            }}
            className="rounded-sm border border-border bg-card px-2 py-1.5 text-xs"
            aria-label="Modelo de IA"
          >
            {modelos.map((m) => (
              <option key={m.id} value={m.id}>
                {m.nombre}
              </option>
            ))}
          </select>}
          <button
            type="button"
            disabled={!file || estado === 'analizando' || configurado === false}
            onClick={() => void ejecutar(estado === 'listo')}
            className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground"
          >
            {estado === 'analizando' ? 'Analizando…' : estado === 'listo' ? 'Volver a analizar' : estado === 'error' ? 'Reintentar' : 'Analizar imagen'}
          </button>
          {estado === 'analizando' && (
            <button
              type="button"
              onClick={() => {
                peticion.current?.abort();
                setEstado(resultado ? 'listo' : 'pendiente');
              }}
              className="rounded-md border border-border px-3 py-1.5 text-xs hover:border-foreground/30"
            >
              Cancelar
            </button>
          )}
        </div>
      </div>

      {esAdmin && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-2 text-xs text-muted-foreground">
          <span className="rounded-sm bg-muted px-1 py-px text-[10px]">admin</span>
          {gastoSesion > 0 && <span>Gasto de esta sesión: {usd(gastoSesion)}</span>}
          <span>La imagen se envía a OpenRouter solo al analizar.</span>
        </div>
      )}

      {estado === 'analizando' && (
        <div className="mx-4 mb-4 h-1 overflow-hidden rounded-sm bg-muted">
          <div className="h-full w-1/3 animate-[progreso_1.4s_ease-in-out_infinite] rounded-sm bg-primary" />
        </div>
      )}

      {configurado === false && esAdmin && (
        <p className="mx-4 mb-4 rounded-sm border border-warning/40 bg-warning-muted px-3 py-2 text-xs text-warning">
          Falta <code>OPENROUTER_API_KEY</code> en <code>web-ui/.env</code>. Añádela y reinicia el servidor.
        </p>
      )}

      {error && (
        <p className="mx-4 mb-4 rounded-sm border border-danger/40 bg-danger-muted px-3 py-2 text-xs text-danger">{error}</p>
      )}

      {a && (
        <div className="space-y-5 px-4 py-4 text-sm">
          <div>
            <Titulo>Resumen</Titulo>
            <p className="text-foreground">{a.resumen}</p>
            {a.tipo && <p className="mt-1 text-xs text-muted-foreground">Tipo: {a.tipo}</p>}
          </div>

          <div>
            <Titulo>Captura</Titulo>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="rounded-sm bg-muted px-1.5 py-0.5">{a.captura.es_foto ? <><CameraIcon className="me-1 inline size-3.5 align-[-2px]" />Foto de un logo físico</> : <><MonitorIcon className="me-1 inline size-3.5 align-[-2px]" />Archivo digital</>}</span>
              {a.captura.es_foto && (
                <>
                  <span
                    className={clsx(
                      'rounded-sm px-1.5 py-0.5',
                      a.captura.perspectiva === 'fuerte' ? 'bg-danger/15 text-danger' : a.captura.perspectiva === 'leve' ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success',
                    )}
                  >
                    Perspectiva {a.captura.perspectiva}
                  </span>
                  <span className="rounded-sm bg-muted px-1.5 py-0.5">Superficie {a.captura.superficie}</span>
                </>
              )}
              {a.captura.simetrico && <span className="rounded-sm bg-muted px-1.5 py-0.5">↔ Diseño simétrico</span>}
              <button type="button" onClick={onEnderezar} className="text-primary hover:underline">
                <CropIcon className="me-1 inline size-3.5 align-[-2px]" />Enderezar
              </button>
            </div>
            {a.calidad.nitidez === 'muy_borrosa' && (
              <p className="mt-2 text-xs text-warning">Imagen de baja calidad: el redibujo ayudará a limpiarla.</p>
            )}
          </div>

          {/* Elements: just what was found, as chips. Descriptions are for the admin. */}
          <div>
            <Titulo>
              Elementos detectados ({a.elementos.length})
              <span className="ml-2 font-normal normal-case text-faint-foreground">pasa el ratón para verlo en la imagen</span>
            </Titulo>
            <div className="flex flex-wrap gap-2">
              {a.elementos.map((el, i) => (
                <span
                  key={i}
                  onMouseEnter={() => setResaltado({ tipo: 'e', indice: i })}
                  onMouseLeave={() => setResaltado(null)}
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-background/50 py-1 pe-1 ps-2 text-xs transition hover:border-primary/60"
                >
                  {el.colores.length > 0 && (
                    <span className="flex shrink-0 -space-x-1" aria-hidden="true">
                      {el.colores.slice(0, 3).map((hex, k) => (
                        <span key={k} className="size-3 rounded-full ring-1 ring-card" style={{ background: hex }} />
                      ))}
                    </span>
                  )}
                  <input
                    value={el.nombre}
                    aria-label="Nombre del elemento"
                    size={Math.max(4, el.nombre.length)}
                    onChange={(event) =>
                      editar((x) => ({
                        ...x,
                        elementos: x.elementos.map((e, j) => (j === i ? { ...e, nombre: event.target.value } : e)),
                      }))
                    }
                    className="min-w-0 bg-transparent font-medium text-foreground outline-hidden focus:underline"
                  />
                  {esAdmin && el.es_foto_real && (
                    <span className="shrink-0 rounded-full bg-warning/15 px-1.5 text-[10px] text-warning">foto → plano</span>
                  )}
                  <button
                    type="button"
                    aria-label={`Quitar ${el.nombre}`}
                    onClick={() => editar((x) => ({ ...x, elementos: x.elementos.filter((_, j) => j !== i) }))}
                    className="flex size-5 shrink-0 items-center justify-center rounded-full text-faint-foreground hover:bg-danger/10 hover:text-danger"
                  >
                    <XIcon className="size-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() =>
                  editar((x) => ({
                    ...x,
                    elementos: [
                      ...x.elementos,
                      { nombre: 'Nuevo elemento', descripcion: '', posicion: '', caja: { x0: 0, y0: 0, x1: 0, y1: 0 }, colores: [], es_foto_real: false },
                    ],
                  }))
                }
                className="inline-flex items-center rounded-full border border-dashed border-border px-3 py-1 text-xs text-primary hover:border-primary/60"
              >
                + Añadir
              </button>
            </div>
          </div>

          {/* Texts: the letters read, their colour and their shape. */}
          <div>
            <Titulo>Textos ({a.textos.length})</Titulo>
            {a.textos.length === 0 && <p className="text-xs text-muted-foreground">No se detectó texto.</p>}
            <div className="divide-y divide-border rounded-sm border border-border">
              {a.textos.map((t, i) => (
                <div
                  key={i}
                  onMouseEnter={() => setResaltado({ tipo: 't', indice: i })}
                  onMouseLeave={() => setResaltado(null)}
                  className="px-3 py-2 transition hover:bg-accent/40"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={t.texto}
                      aria-label="Texto reconocido"
                      onChange={(event) =>
                        editar((x) => ({ ...x, textos: x.textos.map((e, j) => (j === i ? { ...e, texto: event.target.value } : e)) }))
                      }
                      className="min-w-0 flex-1 bg-transparent font-medium text-foreground outline-hidden focus:underline"
                    />
                    <input
                      type="color"
                      title="Color del texto"
                      aria-label="Color del texto"
                      value={/^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#000000'}
                      onChange={(event) =>
                        editar((x) => ({ ...x, textos: x.textos.map((e, j) => (j === i ? { ...e, color: event.target.value } : e)) }))
                      }
                      className="h-6 w-6 shrink-0 cursor-pointer rounded-sm border-0 bg-transparent p-0"
                    />
                    <select
                      value={t.forma}
                      onChange={(event) =>
                        editar((x) => ({
                          ...x,
                          textos: x.textos.map((e, j) => (j === i ? { ...e, forma: event.target.value as FormaTexto } : e)),
                        }))
                      }
                      className="shrink-0 rounded-sm border border-border bg-card px-2 py-1 text-xs"
                      aria-label="Forma del texto"
                    >
                      {(Object.keys(etiquetaForma) as FormaTexto[]).map((forma) => (
                        <option key={forma} value={forma}>
                          {etiquetaForma[forma]}
                        </option>
                      ))}
                    </select>
                  </div>
                  {esAdmin && (t.estilo || t.fuentes_parecidas.length > 0) && (
                    <p className="mt-1 text-xs text-muted-foreground">
                      <MarcaAdmin />
                      {t.estilo}
                      {t.fuentes_parecidas.length > 0 && ' · '}
                      {t.fuentes_parecidas.map((fuente, k) => (
                        <React.Fragment key={fuente}>
                          {k > 0 && ', '}
                          <a href={`https://fonts.google.com/?query=${encodeURIComponent(fuente)}`} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                            {fuente}
                          </a>
                        </React.Fragment>
                      ))}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Colours: swatches only; the name shows on hover. */}
          <div>
            <Titulo>
              Colores ({a.paleta.length})
              <span className="ml-2 font-normal normal-case text-faint-foreground">clic en un color para corregirlo</span>
            </Titulo>
            <div className="flex flex-wrap gap-2">
              {a.paleta.map((p, i) => (
                <input
                  key={i}
                  type="color"
                  title={esAdmin ? `${p.nombre} — ${p.uso} (${p.hex})` : p.nombre}
                  aria-label={`Color: ${p.nombre}`}
                  value={/^#[0-9a-f]{6}$/i.test(p.hex) ? p.hex : '#000000'}
                  onChange={(event) =>
                    editar((x) => ({ ...x, paleta: x.paleta.map((e, j) => (j === i ? { ...e, hex: event.target.value } : e)) }))
                  }
                  className="size-8 cursor-pointer rounded-md border border-border bg-transparent p-0.5"
                />
              ))}
            </div>
          </div>

          {/* Everything technical, folded away, for the administrator only. */}
          {esAdmin && (
            <details className="rounded-sm border border-dashed border-border px-3 py-2">
              <summary className="cursor-pointer text-xs font-semibold text-muted-foreground">
                <MarcaAdmin />
                Detalles técnicos
              </summary>
              <div className="mt-3 space-y-4 text-xs">
                <div>
                  <Titulo>Descripción de cada elemento</Titulo>
                  <div className="space-y-2">
                    {a.elementos.map((el, i) => (
                      <div key={i} onMouseEnter={() => setResaltado({ tipo: 'e', indice: i })} onMouseLeave={() => setResaltado(null)}>
                        <p className="font-medium text-foreground">
                          {el.nombre} <span className="font-normal text-faint-foreground">· {el.posicion || 'sin posición'}</span>
                        </p>
                        <textarea
                          value={el.descripcion}
                          rows={2}
                          onChange={(event) =>
                            editar((x) => ({
                              ...x,
                              elementos: x.elementos.map((e, j) => (j === i ? { ...e, descripcion: event.target.value } : e)),
                            }))
                          }
                          className="mt-0.5 w-full resize-y rounded-sm border border-border bg-background/50 px-2 py-1 text-muted-foreground outline-hidden focus:text-foreground"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div>
                  <Titulo>Paleta</Titulo>
                  <p className="text-muted-foreground">{a.paleta.map((p) => `${p.nombre} ${p.hex}`).join(' · ')}</p>
                  {a.paleta.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onUsarColores(a.paleta.length + a.degradados.length)}
                      className="mt-1 text-primary hover:underline"
                      title="Ajusta el control Colores del trazado al número de colores detectados (los degradados cuentan como un tono extra)"
                    >
                      Usar {a.paleta.length + a.degradados.length} colores en el vectorizado
                    </button>
                  )}
                </div>

                {a.degradados.length > 0 && (
                  <div>
                    <Titulo>Degradados → 2 tonos</Titulo>
                    <div className="space-y-1">
                      {a.degradados.map((d, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <span className="h-4 w-10 rounded-xs border border-border" style={{ background: `linear-gradient(90deg, ${d.tono_claro}, ${d.tono_oscuro})` }} />
                          <span className="text-muted-foreground">→</span>
                          <span className="h-4 w-4 rounded-xs border border-border" style={{ background: d.tono_claro }} />
                          <span className="h-4 w-4 rounded-xs border border-border" style={{ background: d.tono_oscuro }} />
                          <span className="text-foreground/90">{d.elemento}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div>
                  <Titulo>Calidad de la imagen</Titulo>
                  <p>
                    <span
                      className={clsx(
                        'rounded-sm px-1.5 py-0.5',
                        a.calidad.nitidez === 'nitida' && 'bg-success/15 text-success',
                        a.calidad.nitidez === 'algo_borrosa' && 'bg-warning/15 text-warning',
                        a.calidad.nitidez === 'muy_borrosa' && 'bg-danger/15 text-danger',
                      )}
                    >
                      {etiquetaNitidez[a.calidad.nitidez] ?? a.calidad.nitidez}
                    </span>
                    {a.calidad.problemas.length > 0 && <span className="ml-2 text-muted-foreground">{a.calidad.problemas.join(' · ')}</span>}
                  </p>
                  {a.calidad.recomendacion && (
                    <p className="mt-1 text-foreground/90">
                      <LightbulbIcon className="me-1 inline size-3.5 align-[-2px]" />
                      {a.calidad.recomendacion}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-muted-foreground">
                  <span>
                    {resultado!.modelo}
                    {resultado!.tokensEntrada != null && ` · ${resultado!.tokensEntrada} + ${resultado!.tokensSalida} tokens`}
                  </span>
                  <button type="button" onClick={descargarJson} className="text-primary hover:underline">
                    Descargar análisis (JSON)
                  </button>
                </div>
              </div>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

/** Small tag marking what only the administrator sees. */
function MarcaAdmin() {
  return <span className="me-1.5 rounded-sm bg-muted px-1 py-px text-[10px] font-normal text-muted-foreground">admin</span>;
}

function Titulo({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{children}</h3>;
}

function EstadoIcono({ estado }: { estado: EstadoAnalisis }) {
  if (estado === 'listo') {
    return (
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-success text-success-foreground" aria-label="Analizada">
        <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 10.5l3.5 3.5 7.5-8" />
        </svg>
      </span>
    );
  }
  if (estado === 'analizando') {
    return <span className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-label="Analizando" />;
  }
  if (estado === 'error') {
    return <span className="flex h-8 w-8 items-center justify-center rounded-full bg-danger/20 text-danger">!</span>;
  }
  return (
    <span className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted-foreground">
      <ScanSearchIcon className="size-4" />
    </span>
  );
}
