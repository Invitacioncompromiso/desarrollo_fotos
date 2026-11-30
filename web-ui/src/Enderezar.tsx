import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { CropIcon } from 'lucide-react';

import type { Captura } from './analysis';
import { CabeceraPanel, CajaAjustada, Espacio, SeccionPanel } from './Espacio';
import { Cuadrilatero, enderezar, esValido, tamanoSalida } from './perspectiva';

/** Longest edge kept for the full-resolution result and the working copy. */
const MAX_LADO = 2048;
const PREVIEW_LADO = 560;

const nombresEsquina = ['Superior izquierda', 'Superior derecha', 'Inferior derecha', 'Inferior izquierda'];

export interface ResultadoEnderezado {
  url: string;
  /** Corners used, normalised 0-1000, so the step can be reopened and adjusted. */
  esquinas: Cuadrilatero;
  margen: number;
}

function aImageData(bitmap: ImageBitmap, maximo: number) {
  const escala = Math.min(1, maximo / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * escala));
  canvas.height = Math.max(1, Math.round(bitmap.height * escala));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

const escalar = (q: Cuadrilatero, fx: number, fy: number): Cuadrilatero =>
  q.map((p) => ({ x: p.x * fx, y: p.y * fy })) as Cuadrilatero;

/** What the wizard's bottom bar drives: its primary button applies the warp. */
export interface EnderezarRef {
  aplicar: () => Promise<void>;
}

interface Props {
  file: File;
  fuenteUrl: string;
  captura: Captura | null;
  /** The last applied result, to reopen with the same corners. */
  previo: ResultadoEnderezado | null;
  onAplicar: (resultado: ResultadoEnderezado) => void;
  /** Go back to using the photo as it is. */
  onQuitar: () => void;
  /** Reports whether "apply" can run, so the wizard can enable its button. */
  onEstado?: (estado: { valido: boolean; aplicando: boolean }) => void;
}

const Enderezar = forwardRef<EnderezarRef, Props>(function Enderezar(
  { file, fuenteUrl, captura, previo, onAplicar, onQuitar, onEstado },
  ref,
) {
  const sugeridas = useMemo<Cuadrilatero>(() => {
    const e = captura?.esquinas;
    if (!e) return [{ x: 80, y: 80 }, { x: 920, y: 80 }, { x: 920, y: 920 }, { x: 80, y: 920 }];
    const q: Cuadrilatero = [e.sup_izq, e.sup_der, e.inf_der, e.inf_izq];
    return esValido(q) ? q : [{ x: 80, y: 80 }, { x: 920, y: 80 }, { x: 920, y: 920 }, { x: 80, y: 920 }];
  }, [captura]);

  // Corners live in normalised 0-1000 coordinates, like the analysis.
  const [esquinas, setEsquinas] = useState<Cuadrilatero>(previo?.esquinas ?? sugeridas);
  const [margen, setMargen] = useState(previo?.margen ?? 0.04);
  const [arrastrando, setArrastrando] = useState<number | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [aplicando, setAplicando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const zona = useRef<HTMLDivElement | null>(null);
  const preview = useRef<HTMLCanvasElement | null>(null);
  const pequena = useRef<ImageData | null>(null);
  const cuadro = useRef(0);

  useEffect(() => {
    let vivo = true;
    void createImageBitmap(file).then((bitmap) => {
      if (!vivo) return;
      setNatural({ w: bitmap.width, h: bitmap.height });
      pequena.current = aImageData(bitmap, PREVIEW_LADO * 1.5);
      bitmap.close();
      setEsquinas((q) => [...q] as Cuadrilatero); // trigger the first preview
    });
    return () => {
      vivo = false;
    };
  }, [file]);

  const valido = esValido(esquinas);

  // Live preview at low resolution, at most once per animation frame.
  useEffect(() => {
    const fuente = pequena.current;
    const canvas = preview.current;
    if (!fuente || !canvas || !valido) return;
    cancelAnimationFrame(cuadro.current);
    cuadro.current = requestAnimationFrame(() => {
      const q = escalar(esquinas, fuente.width / 1000, fuente.height / 1000);
      const { w, h } = tamanoSalida(q, PREVIEW_LADO);
      const datos = enderezar(fuente, q, w, h, margen);
      canvas.width = datos.width;
      canvas.height = datos.height;
      canvas.getContext('2d')!.putImageData(datos, 0, 0);
    });
  }, [esquinas, margen, valido]);

  const mover = (event: React.PointerEvent) => {
    if (arrastrando === null || !zona.current) return;
    const r = zona.current.getBoundingClientRect();
    const x = Math.min(1000, Math.max(0, ((event.clientX - r.left) / r.width) * 1000));
    const y = Math.min(1000, Math.max(0, ((event.clientY - r.top) / r.height) * 1000));
    setEsquinas((q) => q.map((p, i) => (i === arrastrando ? { x, y } : p)) as Cuadrilatero);
  };

  async function aplicar() {
    if (!valido) return;
    setAplicando(true);
    setError(null);
    try {
      // Let the button state paint before the heavy synchronous warp.
      await new Promise((resolve) => setTimeout(resolve, 30));
      const bitmap = await createImageBitmap(file);
      const fuente = aImageData(bitmap, MAX_LADO);
      bitmap.close();
      const q = escalar(esquinas, fuente.width / 1000, fuente.height / 1000);
      const { w, h } = tamanoSalida(q, MAX_LADO / (1 + 2 * margen));
      const datos = enderezar(fuente, q, w, h, margen);
      const canvas = document.createElement('canvas');
      canvas.width = datos.width;
      canvas.height = datos.height;
      canvas.getContext('2d')!.putImageData(datos, 0, 0);
      onAplicar({ url: canvas.toDataURL('image/png'), esquinas, margen });
    } catch (causa) {
      setError(causa instanceof Error ? causa.message : String(causa));
    } finally {
      setAplicando(false);
    }
  }

  useImperativeHandle(ref, () => ({ aplicar }));
  useEffect(() => onEstado?.({ valido, aplicando }), [valido, aplicando, onEstado]);

  const puntos = esquinas.map((p) => `${p.x / 10},${p.y / 10}`).join(' ');
  const activo = arrastrando !== null ? esquinas[arrastrando] : null;

  return (
    <div aria-label="Enderezar foto" className="h-full bg-background text-foreground">
      <Espacio
        panel={
          <>
            <CabeceraPanel icono={<CropIcon />} titulo="Enderezar foto">
              {captura?.es_foto ? (
                <>
                  Foto de móvil · perspectiva {captura.perspectiva} · superficie {captura.superficie}
                  {captura.simetrico && ' · diseño simétrico'}
                </>
              ) : (
                'Pon el logo de frente antes de redibujarlo.'
              )}
            </CabeceraPanel>

            <SeccionPanel>
              <p className="text-xs text-muted-foreground">
                Arrastra los 4 puntos a las esquinas del logo (o del cartel o papel donde está). Si el logo no tiene esquinas, enmárcalo con un
                rectángulo que, visto de frente, sea recto.
              </p>
              <div className="mt-2 flex flex-wrap gap-3 text-xs">
                <button type="button" onClick={() => setEsquinas(sugeridas)} className="text-primary hover:underline">
                  ↺ Esquinas sugeridas
                </button>
                <button
                  type="button"
                  onClick={() => setEsquinas([{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 1000 }, { x: 0, y: 1000 }])}
                  className="text-muted-foreground hover:underline"
                >
                  Toda la imagen
                </button>
              </div>
              <p className="mt-2 text-[11px] text-faint-foreground">Con el teclado: Tab a un punto y flechas (Mayús = más rápido).</p>
            </SeccionPanel>

            <SeccionPanel titulo="Resultado">
              <div className="flex min-h-40 items-center justify-center rounded-md bg-white p-2 ring-1 ring-border">
                {valido ? (
                  <canvas ref={preview} className="max-h-64 max-w-full" />
                ) : (
                  <p className="px-3 text-center text-xs text-danger">
                    Las esquinas se cruzan. Colócalas en orden: 1 arriba-izquierda, 2 arriba-derecha, 3 abajo-derecha, 4 abajo-izquierda.
                  </p>
                )}
              </div>
              <label className="mt-3 block text-xs">
                <span className="flex justify-between">
                  <span className="font-medium">Margen alrededor</span>
                  <span className="font-mono text-muted-foreground">{Math.round(margen * 100)}%</span>
                </span>
                <input type="range" min={0} max={0.25} step={0.01} value={margen} onChange={(e) => setMargen(Number(e.target.value))} className="w-full accent-primary" />
                <span className="text-muted-foreground">Amplía el resultado más allá de las esquinas para no cortar el logo.</span>
              </label>
              {captura && (captura.superficie === 'tela' || captura.superficie === 'curva') && (
                <p className="mt-3 rounded-md border border-warning/40 bg-warning-muted px-3 py-2 text-xs text-warning">
                  La superficie es {captura.superficie === 'tela' ? 'tela' : 'curva'}: enderezar corrige el ángulo, pero no las
                  {captura.superficie === 'tela' ? ' arrugas' : ' curvas'}. El redibujo se encargará del resto; genera 3–4 versiones.
                </p>
              )}
              {error && <p className="mt-3 text-xs text-danger">{error}</p>}
            </SeccionPanel>

            {previo && (
              <SeccionPanel>
                <button type="button" onClick={onQuitar} className="w-full rounded-md border border-border px-3 py-1.5 text-xs hover:border-danger hover:text-danger">
                  Quitar el enderezado (usar la foto tal cual)
                </button>
              </SeccionPanel>
            )}
          </>
        }
      >
        {/* Photo with the four draggable corners, as large as the canvas allows */}
        {natural && (
          <CajaAjustada ancho={natural.w} alto={natural.h} margen={28}>
            <div
              ref={zona}
              className="absolute inset-0 touch-none select-none"
              onPointerMove={mover}
              onPointerUp={() => setArrastrando(null)}
              onPointerCancel={() => setArrastrando(null)}
            >
              <img src={fuenteUrl} alt="Foto original" draggable={false} className="block size-full rounded-sm shadow-sm" />
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full">
                <polygon points={puntos} fill="rgba(139,92,246,0.15)" stroke={valido ? '#a78bfa' : '#f43f5e'} strokeWidth="0.4" vectorEffect="non-scaling-stroke" />
              </svg>
              {esquinas.map((p, i) => (
                <button
                  key={i}
                  type="button"
                  aria-label={`Esquina ${nombresEsquina[i]}`}
                  title={nombresEsquina[i]}
                  onPointerDown={(event) => {
                    (event.currentTarget.parentElement as HTMLElement).setPointerCapture(event.pointerId);
                    setArrastrando(i);
                  }}
                  onKeyDown={(event) => {
                    const paso = event.shiftKey ? 10 : 2;
                    const d = { ArrowLeft: [-paso, 0], ArrowRight: [paso, 0], ArrowUp: [0, -paso], ArrowDown: [0, paso] }[event.key];
                    if (!d) return;
                    event.preventDefault();
                    setEsquinas((q) => q.map((pt, j) => (j === i ? { x: pt.x + d[0], y: pt.y + d[1] } : pt)) as Cuadrilatero);
                  }}
                  className={clsx(
                    'absolute flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 cursor-move items-center justify-center rounded-full border-2 bg-background/70 text-[10px] font-bold',
                    arrastrando === i ? 'border-success text-success' : 'border-primary text-primary',
                  )}
                  style={{ left: `${p.x / 10}%`, top: `${p.y / 10}%` }}
                >
                  {i + 1}
                </button>
              ))}
              {/* Loupe while dragging: corners need pixel precision on a phone photo. */}
              {activo && (
                <div
                  className="pointer-events-none absolute z-10 h-32 w-32 overflow-hidden rounded-full border-2 border-success shadow-2xl"
                  style={{
                    left: `calc(${activo.x / 10}% ${activo.x > 700 ? '- 9rem' : '+ 1.5rem'})`,
                    top: `calc(${activo.y / 10}% ${activo.y > 700 ? '- 9rem' : '+ 1.5rem'})`,
                    backgroundImage: `url(${fuenteUrl})`,
                    backgroundRepeat: 'no-repeat',
                    backgroundSize: `${(zona.current?.clientWidth ?? 0) * 4}px ${(zona.current?.clientHeight ?? 0) * 4}px`,
                    backgroundPosition: `${64 - ((activo.x / 1000) * (zona.current?.clientWidth ?? 0) * 4)}px ${64 - ((activo.y / 1000) * (zona.current?.clientHeight ?? 0) * 4)}px`,
                  }}
                >
                  <span className="absolute left-1/2 top-0 h-full w-px bg-success/70" />
                  <span className="absolute left-0 top-1/2 h-px w-full bg-success/70" />
                </div>
              )}
            </div>
          </CajaAjustada>
        )}
      </Espacio>
    </div>
  );
});

export default Enderezar;
