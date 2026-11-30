import React, { useLayoutEffect, useRef, useState } from 'react';
import clsx from 'clsx';

/**
 * The editor layout every step uses, like Canva: the step's controls in a
 * panel on the left, the image filling the rest. The page itself never
 * scrolls; only the panel does, when a step has a lot to show. On a phone the
 * image goes on top and the panel below it.
 */
export function Espacio({ panel, children }: { panel: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <aside className="order-2 max-h-[48%] min-h-0 shrink-0 overflow-y-auto overscroll-contain border-t border-border bg-card md:order-1 md:max-h-none md:w-[340px] md:border-t-0 md:border-r xl:w-[370px]">
        {panel}
      </aside>
      <div className="relative order-1 min-h-0 min-w-0 flex-1 overflow-hidden bg-muted/50 md:order-2">{children}</div>
    </div>
  );
}

/** Title block at the top of a panel. */
export function CabeceraPanel({
  icono,
  titulo,
  children,
  extra,
}: {
  icono: React.ReactNode;
  titulo: string;
  children?: React.ReactNode;
  extra?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 border-b border-border px-4 py-3">
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-muted text-primary [&_svg]:size-4" aria-hidden="true">
        {icono}
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-semibold">{titulo}</h2>
        {children && <div className="text-xs text-muted-foreground">{children}</div>}
      </div>
      {extra}
    </div>
  );
}

/** A block of a panel, with an optional small title. */
export function SeccionPanel({ titulo, extra, children, className }: { titulo?: string; extra?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={clsx('border-b border-border px-4 py-3 last:border-b-0', className)}>
      {(titulo || extra) && (
        <div className="mb-2 flex items-center justify-between gap-2">
          {titulo && <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{titulo}</h3>}
          {extra}
        </div>
      )}
      {children}
    </section>
  );
}

/**
 * A box with the given proportions, as large as fits in its (positioned)
 * parent, centred. Whatever goes inside can use percentages, so overlays drawn
 * in the image's own 0-1000 coordinates line up with it.
 */
export function CajaAjustada({ ancho, alto, margen = 24, children }: { ancho: number; alto: number; margen?: number; children: React.ReactNode }) {
  const marco = useRef<HTMLDivElement | null>(null);
  const [caja, setCaja] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const nodo = marco.current;
    if (!nodo || ancho <= 0 || alto <= 0) return;
    const medir = () => {
      const w = Math.max(0, nodo.clientWidth - margen * 2);
      const h = Math.max(0, nodo.clientHeight - margen * 2);
      const s = Math.min(w / ancho, h / alto);
      setCaja({ w: ancho * s, h: alto * s });
    };
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(nodo);
    return () => observador.disconnect();
  }, [ancho, alto, margen]);

  return (
    <div ref={marco} className="absolute inset-0 flex items-center justify-center">
      <div className="relative" style={{ width: caja.w, height: caja.h }}>
        {children}
      </div>
    </div>
  );
}
