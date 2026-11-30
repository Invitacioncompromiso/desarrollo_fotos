import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { Columns2Icon, MaximizeIcon, SearchIcon, SquareSplitHorizontalIcon, XIcon, ZoomInIcon, ZoomOutIcon } from 'lucide-react';

import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Full-screen viewer for inspecting images closely.
 *
 * One transform state drives every pane, so "side by side" panes stay locked
 * together, the before/after slider zooms both layers as one, and the loupe sits
 * at the same spot on every image. Panes are always the same size and content
 * is letterboxed the same way ("contain"), so one transform means the same
 * place in each image.
 */

export interface ImagenVisor {
  titulo: string;
  /** Raster URL (blob:, data:, http) … */
  src?: string;
  /** … or SVG markup, rendered as live vector so it stays crisp at any zoom. */
  svg?: string;
}

export type ModoVisor = 'lado' | 'deslizador' | 'lupa';

interface Transform {
  s: number;
  x: number;
  y: number;
}

const IDENTIDAD: Transform = { s: 1, x: 0, y: 0 };
const ZOOM_MAX = 40;

const tamanoSvg = (svg: string) => {
  const w = Number(/\bwidth="([\d.]+)"/.exec(svg)?.[1]);
  const h = Number(/\bheight="([\d.]+)"/.exec(svg)?.[1]);
  return w > 0 && h > 0 ? { w, h } : null;
};

export default function Visor({
  imagenes,
  modoInicial = 'lado',
  onCerrar,
  pie,
  incrustado = false,
  activo = true,
  capa,
  vacio,
}: {
  imagenes: ImagenVisor[];
  modoInicial?: ModoVisor;
  /** Full-screen viewer only; an embedded one has nothing to close. */
  onCerrar?: () => void;
  /** Extra controls under the viewer (e.g. pick a version). */
  pie?: React.ReactNode;
  /** Fills its parent (the step's canvas) instead of covering the whole screen. */
  incrustado?: boolean;
  /** Keyboard zoom only for the viewer on screen (hidden steps stay mounted). */
  activo?: boolean;
  /** Drawn over the first image, in its own coordinates (percentages), and zoomed with it. */
  capa?: React.ReactNode;
  /** Shown when there is no image yet. */
  vacio?: React.ReactNode;
}) {
  const comparable = imagenes.length >= 2;
  const [modo, setModo] = useState<ModoVisor>(comparable ? modoInicial : modoInicial === 'lupa' ? 'lupa' : 'lado');
  const [t, setT] = useState<Transform>(IDENTIDAD);
  const [corte, setCorte] = useState(50);
  const [lupa, setLupa] = useState<{ x: number; y: number } | null>(null);
  const [aumentoLupa, setAumentoLupa] = useState(3);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  /** Pane size as state too, so overlays follow a resize. */
  const [dims, setDims] = useState({ w: 1, h: 1 });

  const zona = useRef<HTMLDivElement | null>(null);
  const tamano = useRef({ w: 1, h: 1 });
  const punteros = useRef(new Map<number, { x: number; y: number }>());

  // A second image appearing (e.g. the first redraw) makes comparing possible.
  useEffect(() => {
    if (!comparable && modo === 'deslizador') setModo('lado');
    if (comparable && incrustado && modoInicial === 'deslizador' && modo === 'lado') setModo('deslizador');
    // Only when the number of images changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comparable]);

  // Panes share one size; measure the first one.
  useLayoutEffect(() => {
    const panel = zona.current?.querySelector<HTMLElement>('[data-panel]');
    if (!panel) return;
    const medir = () => {
      tamano.current = { w: panel.clientWidth || 1, h: panel.clientHeight || 1 };
      setDims(tamano.current);
    };
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(panel);
    return () => observador.disconnect();
  }, [modo, imagenes.length]);

  useEffect(() => {
    const primera = imagenes[0];
    if (primera?.svg) setNatural(tamanoSvg(primera.svg));
  }, [imagenes]);

  const limitar = useCallback((n: Transform): Transform => {
    const { w, h } = tamano.current;
    const s = Math.min(ZOOM_MAX, Math.max(1, n.s));
    return {
      s,
      x: Math.min(0, Math.max(w * (1 - s), n.x)),
      y: Math.min(0, Math.max(h * (1 - s), n.y)),
    };
  }, []);

  const zoomEn = useCallback(
    (px: number, py: number, factor: number) =>
      setT((actual) => {
        const s = Math.min(ZOOM_MAX, Math.max(1, actual.s * factor));
        const k = s / actual.s;
        return limitar({ s, x: px - (px - actual.x) * k, y: py - (py - actual.y) * k });
      }),
    [limitar],
  );

  const centro = () => ({ x: tamano.current.w / 2, y: tamano.current.h / 2 });

  /** Scale at which one image pixel is one screen pixel. */
  const escala1a1 = () => {
    if (!natural) return 1;
    const { w, h } = tamano.current;
    const contener = Math.min(w / natural.w, h / natural.h);
    return 1 / contener;
  };

  const fijarEscala = (s: number) => {
    const c = centro();
    setT((actual) => {
      const k = s / actual.s;
      return limitar({ s, x: c.x - (c.x - actual.x) * k, y: c.y - (c.y - actual.y) * k });
    });
  };

  // Wheel needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const nodo = zona.current;
    if (!nodo) return;
    const alRodar = (event: WheelEvent) => {
      const panel = (event.target as HTMLElement).closest<HTMLElement>('[data-panel]');
      if (!panel) return;
      event.preventDefault();
      if (modo === 'lupa') {
        setAumentoLupa((a) => Math.min(10, Math.max(1.5, a * (event.deltaY < 0 ? 1.15 : 1 / 1.15))));
        return;
      }
      const r = panel.getBoundingClientRect();
      zoomEn(event.clientX - r.left, event.clientY - r.top, Math.exp(-event.deltaY * 0.0015));
    };
    nodo.addEventListener('wheel', alRodar, { passive: false });
    return () => nodo.removeEventListener('wheel', alRodar);
    // An embedded viewer can start empty (no image yet, so no zone to listen
    // on): attach again once the first image arrives.
  }, [modo, zoomEn, imagenes.length > 0]);

  useEffect(() => {
    if (!activo) return;
    const alTeclear = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCerrar?.();
      // Typing in the panel (a number, a "-") must not zoom the canvas.
      const destino = event.target as HTMLElement | null;
      if (destino?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (modo === 'lupa') return;
      const c = centro();
      if (event.key === '+' || event.key === '=') zoomEn(c.x, c.y, 1.5);
      if (event.key === '-') zoomEn(c.x, c.y, 1 / 1.5);
      if (event.key === '0') setT(IDENTIDAD);
    };
    window.addEventListener('keydown', alTeclear);
    return () => window.removeEventListener('keydown', alTeclear);
  }, [modo, onCerrar, zoomEn, activo]);

  useEffect(() => {
    if (modo === 'lupa') setT(IDENTIDAD);
    else setLupa(null);
  }, [modo]);

  /** The pane being dragged: once the pointer is captured, events target the zone, not the pane. */
  const panelActivo = useRef<HTMLElement | null>(null);

  /** The pane under an event: its target, else what is under the pointer, else the one being dragged. */
  const panelDe = (event: { target: EventTarget | null; clientX: number; clientY: number }) =>
    (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-panel]') ??
    document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-panel]') ??
    panelActivo.current;

  const relativo = (event: React.PointerEvent) => {
    const panel = panelDe(event);
    if (!panel) return null;
    const r = panel.getBoundingClientRect();
    return { x: event.clientX - r.left, y: event.clientY - r.top };
  };

  const alPresionar = (event: React.PointerEvent) => {
    if ((event.target as HTMLElement).closest('[data-asa]')) return;
    const p = relativo(event);
    if (!p || modo === 'lupa') return;
    panelActivo.current = panelDe(event);
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    punteros.current.set(event.pointerId, p);
  };

  const alMover = (event: React.PointerEvent) => {
    const p = relativo(event);
    if (modo === 'lupa') {
      setLupa(p);
      return;
    }
    const mapa = punteros.current;
    const previo = mapa.get(event.pointerId);
    if (!previo || !p) return;
    if (mapa.size === 1) {
      setT((actual) => limitar({ ...actual, x: actual.x + p.x - previo.x, y: actual.y + p.y - previo.y }));
    } else if (mapa.size === 2) {
      const otro = [...mapa.entries()].find(([id]) => id !== event.pointerId)![1];
      const antes = Math.hypot(previo.x - otro.x, previo.y - otro.y);
      const ahora = Math.hypot(p.x - otro.x, p.y - otro.y);
      if (antes > 0) zoomEn((p.x + otro.x) / 2, (p.y + otro.y) / 2, ahora / antes);
    }
    mapa.set(event.pointerId, p);
  };

  const alSoltar = (event: React.PointerEvent) => {
    punteros.current.delete(event.pointerId);
  };

  const alDobleClic = (event: React.MouseEvent) => {
    if (modo === 'lupa') return;
    const panel = panelDe(event);
    if (!panel) return;
    const r = panel.getBoundingClientRect();
    if (t.s >= 8) setT(IDENTIDAD);
    else zoomEn(event.clientX - r.left, event.clientY - r.top, 2);
  };

  // Show real pixels once each image pixel is bigger than ~2 screen pixels.
  const pixelado = natural ? t.s / escala1a1() >= 2 : t.s >= 4;
  const estiloTransform: React.CSSProperties = {
    transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})`,
    transformOrigin: '0 0',
  };

  const contenido = (imagen: ImagenVisor, indice: number) =>
    imagen.svg ? (
      <div
        className="h-full w-full [&>svg]:h-full [&>svg]:w-full"
        // Our own engine's output, no scripts or external references.
        dangerouslySetInnerHTML={{ __html: imagen.svg }}
      />
    ) : (
      <img
        src={imagen.src}
        alt={imagen.titulo}
        draggable={false}
        onLoad={(event) => {
          if (indice === 0) setNatural({ w: event.currentTarget.naturalWidth, h: event.currentTarget.naturalHeight });
        }}
        className="h-full w-full select-none object-contain"
        style={{ imageRendering: pixelado ? 'pixelated' : 'auto' }}
      />
    );

  const lupaEn = (imagen: ImagenVisor, indice: number) => {
    if (!lupa) return null;
    const radio = 110;
    const { w, h } = tamano.current;
    return (
      <div
        className="pointer-events-none absolute z-10 overflow-hidden rounded-full border-2 border-primary bg-white shadow-2xl"
        style={{ width: radio * 2, height: radio * 2, left: lupa.x - radio, top: lupa.y - radio }}
      >
        <div
          style={{
            width: w,
            height: h,
            transform: `translate(${radio - lupa.x * aumentoLupa}px, ${radio - lupa.y * aumentoLupa}px) scale(${aumentoLupa})`,
            transformOrigin: '0 0',
          }}
        >
          {contenido(imagen, indice + 100)}
        </div>
      </div>
    );
  };

  const panelBase = clsx('relative h-full w-full touch-none overflow-hidden', incrustado ? 'rounded-md bg-white shadow-sm ring-1 ring-border' : 'bg-white');
  const cursor = modo === 'lupa' ? 'cursor-none' : t.s > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in';
  const porcentaje = Math.round((natural ? t.s / escala1a1() : t.s) * 100);

  // Where the first image sits inside its pane ("contain"), for the overlay.
  const rectImagen = (() => {
    if (!natural) return null;
    const s = Math.min(dims.w / natural.w, dims.h / natural.h);
    const w = natural.w * s;
    const h = natural.h * s;
    return { left: (dims.w - w) / 2, top: (dims.h - h) / 2, width: w, height: h };
  })();
  const capaEn = (indice: number) =>
    capa && indice === 0 && rectImagen ? (
      <div className="pointer-events-none absolute" style={rectImagen}>
        {capa}
      </div>
    ) : null;

  if (imagenes.length === 0) {
    return incrustado ? <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">{vacio}</div> : null;
  }

  return (
    <div
      role={incrustado ? 'region' : 'dialog'}
      aria-modal={incrustado ? undefined : true}
      aria-label="Visor de imágenes"
      className={clsx('flex flex-col text-foreground', incrustado ? 'absolute inset-0' : 'fixed inset-0 z-60 bg-background/95')}
    >
      {/* Toolbar */}
      <div className={clsx('flex flex-wrap items-center gap-2 border-b border-border text-xs', incrustado ? 'bg-card px-2 py-1.5' : 'px-3 py-2')}>
        <div className="flex items-center gap-0.5 rounded-lg border border-border p-0.5" role="group" aria-label="Modo de vista">
          {(
            [
              ['lado', 'Lado a lado', <Columns2Icon key="l" />],
              ['deslizador', comparable ? 'Antes / después' : 'Antes / después (necesita dos imágenes)', <SquareSplitHorizontalIcon key="d" />],
              ['lupa', 'Lupa', <SearchIcon key="u" />],
            ] as [ModoVisor, string, React.ReactNode][]
          ).map(([id, nombre, icono]) => (
            <BotonIcono key={id} etiqueta={nombre} activo={modo === id} disabled={id === 'deslizador' && !comparable} onClick={() => setModo(id)}>
              {icono}
            </BotonIcono>
          ))}
        </div>

        {modo !== 'lupa' ? (
          <div className="flex items-center gap-0.5">
            <BotonIcono etiqueta="Alejar" atajo="−" onClick={() => zoomEn(centro().x, centro().y, 1 / 1.5)}>
              <ZoomOutIcon />
            </BotonIcono>
            <span className="w-12 text-center font-mono text-muted-foreground" aria-label="Zoom actual">
              {porcentaje}%
            </span>
            <BotonIcono etiqueta="Acercar" atajo="+" onClick={() => zoomEn(centro().x, centro().y, 1.5)}>
              <ZoomInIcon />
            </BotonIcono>
            <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
            <BotonIcono etiqueta="Ajustar a la pantalla" atajo="0" onClick={() => setT(IDENTIDAD)}>
              <MaximizeIcon />
            </BotonIcono>
            <BotonIcono etiqueta="Tamaño real (1 píxel de la imagen = 1 de la pantalla)" onClick={() => fijarEscala(escala1a1())}>
              <span className="font-mono text-[11px] font-semibold">1:1</span>
            </BotonIcono>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <SearchIcon className="size-4 text-muted-foreground" aria-hidden="true" />
            <input
              type="range"
              min={1.5}
              max={10}
              step={0.5}
              value={aumentoLupa}
              aria-label="Aumento de la lupa"
              onChange={(event) => setAumentoLupa(Number(event.target.value))}
              className="w-28 accent-primary"
            />
            <span className="w-10 font-mono text-muted-foreground">×{aumentoLupa.toFixed(1)}</span>
          </div>
        )}

        <span className={clsx('hidden text-muted-foreground', incrustado ? '2xl:inline' : 'md:inline')}>
          {modo === 'lupa'
            ? 'Mueve el ratón sobre la imagen · rueda = más/menos aumento'
            : `Rueda o pellizco = zoom · arrastrar = mover · doble clic = acercar${onCerrar ? ' · Esc = cerrar' : ''}`}
        </span>

        {onCerrar && (
          <button type="button" onClick={onCerrar} className="ml-auto rounded-md border border-border px-3 py-1.5 hover:border-foreground/30">
            Cerrar <XIcon className="ms-1 inline size-3.5 align-[-2px]" />
          </button>
        )}
      </div>

      {/* Viewer */}
      <div
        ref={zona}
        onPointerDown={alPresionar}
        onPointerMove={alMover}
        onPointerUp={alSoltar}
        onPointerCancel={alSoltar}
        onPointerLeave={() => setLupa(null)}
        onDoubleClick={alDobleClic}
        className={clsx(
          'grid min-h-0 flex-1 gap-2',
          incrustado ? 'p-3 sm:p-4' : 'p-2',
          modo === 'deslizador' || !comparable ? 'grid-cols-1' : 'grid-rows-2 md:grid-cols-2 md:grid-rows-1',
        )}
      >
        {modo === 'deslizador' && comparable ? (
          <div data-panel className={clsx(panelBase, cursor)}>
            <div className="absolute inset-0" style={estiloTransform}>
              {contenido(imagenes[1], 1)}
            </div>
            <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - corte}% 0 0)` }}>
              <div className="absolute inset-0" style={estiloTransform}>
                {contenido(imagenes[0], 0)}
              </div>
            </div>
            <Etiqueta lado="izq">{imagenes[0].titulo}</Etiqueta>
            <Etiqueta lado="der">{imagenes[1].titulo}</Etiqueta>
            <Asa corte={corte} setCorte={setCorte} />
          </div>
        ) : (
          (comparable ? imagenes.slice(0, 2) : imagenes.slice(0, 1)).map((imagen, i) => (
            <div key={i} data-panel className={clsx(panelBase, cursor)}>
              <div className="absolute inset-0" style={modo === 'lupa' ? undefined : estiloTransform}>
                {contenido(imagen, i)}
                {capaEn(i)}
              </div>
              {modo === 'lupa' && lupaEn(imagen, i)}
              <Etiqueta lado="izq">{imagen.titulo}</Etiqueta>
            </div>
          ))
        )}
      </div>

      {pie && <div className={clsx('flex flex-wrap items-center justify-center gap-2 border-t border-border px-3 py-2', incrustado && 'bg-card')}>{pie}</div>}
    </div>
  );
}

/** Icon-only toolbar button; its name (and shortcut) shows in a tooltip. */
export function BotonIcono({
  etiqueta,
  atajo,
  activo,
  disabled,
  onClick,
  children,
}: {
  etiqueta: string;
  atajo?: string;
  activo?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={etiqueta}
            aria-pressed={activo}
            // A disabled button gets no pointer events, so it is only dimmed and
            // ignores clicks: its tooltip can still say why.
            aria-disabled={disabled || undefined}
            onClick={disabled ? undefined : onClick}
            className={clsx(
              'flex size-8 items-center justify-center rounded-md transition focus-ring [&_svg]:size-4',
              activo ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              disabled && 'cursor-not-allowed opacity-35 hover:bg-transparent hover:text-muted-foreground',
            )}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {etiqueta}
        {atajo && <Kbd>{atajo}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

function Etiqueta({ lado, children }: { lado: 'izq' | 'der'; children: React.ReactNode }) {
  return (
    <span
      className={clsx(
        'pointer-events-none absolute top-2 z-20 rounded-sm bg-background/80 px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-foreground',
        lado === 'izq' ? 'left-2' : 'right-2',
      )}
    >
      {children}
    </span>
  );
}

/** Draggable divider for the before/after mode. */
function Asa({ corte, setCorte }: { corte: number; setCorte: (valor: number) => void }) {
  const mover = (event: React.PointerEvent) => {
    if (!(event.buttons & 1)) return;
    const panel = (event.currentTarget as HTMLElement).parentElement!;
    const r = panel.getBoundingClientRect();
    setCorte(Math.min(100, Math.max(0, ((event.clientX - r.left) / r.width) * 100)));
  };
  return (
    <div
      data-asa
      role="slider"
      aria-label="Divisor antes / después"
      aria-valuenow={Math.round(corte)}
      aria-valuemin={0}
      aria-valuemax={100}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') setCorte(Math.max(0, corte - 2));
        if (event.key === 'ArrowRight') setCorte(Math.min(100, corte + 2));
      }}
      onPointerDown={(event) => {
        event.stopPropagation();
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        event.stopPropagation();
        mover(event);
      }}
      className="absolute inset-y-0 z-30 flex w-6 -translate-x-1/2 cursor-ew-resize touch-none justify-center"
      style={{ left: `${corte}%` }}
    >
      <div className="h-full w-0.5 bg-primary shadow-sm" />
      <div className="absolute top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border-2 border-primary bg-background text-xs text-primary">
        ⇔
      </div>
    </div>
  );
}
