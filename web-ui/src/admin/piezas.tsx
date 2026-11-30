import React from 'react';
import clsx from 'clsx';

/** One label/value row inside a card. */
export function Dato({ etiqueta, children }: { etiqueta: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-border py-2.5 text-sm last:border-0">
      <span className="text-muted-foreground">{etiqueta}</span>
      <span className="text-end">{children}</span>
    </div>
  );
}

/** A labelled setting: name and help on the left, the control on the right (stacked on a phone). */
export function Ajuste({ etiqueta, ayuda, valor, children }: { etiqueta: string; ayuda?: string; valor?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 border-b border-border py-3 last:border-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] sm:items-center sm:gap-6">
      <div>
        <p className="flex items-baseline justify-between gap-2 text-sm font-medium">
          {etiqueta}
          {valor !== undefined && <span className="font-mono text-xs font-normal text-muted-foreground sm:hidden">{valor}</span>}
        </p>
        {ayuda && <p className="text-xs text-muted-foreground">{ayuda}</p>}
      </div>
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">{children}</div>
        {valor !== undefined && <span className="hidden w-16 shrink-0 text-end font-mono text-xs text-muted-foreground sm:block">{valor}</span>}
      </div>
    </div>
  );
}

/** A few mutually exclusive options as one row of buttons. */
export function Segmentado<T extends string | number>({
  valor,
  opciones,
  onCambio,
  etiqueta,
}: {
  valor: T;
  opciones: { valor: T; nombre: React.ReactNode }[];
  onCambio: (v: T) => void;
  etiqueta: string;
}) {
  return (
    <div role="radiogroup" aria-label={etiqueta} className="inline-flex flex-wrap gap-0.5 rounded-lg border border-border p-0.5">
      {opciones.map((o) => (
        <button
          key={String(o.valor)}
          type="button"
          role="radio"
          aria-checked={o.valor === valor}
          onClick={() => onCambio(o.valor)}
          className={clsx(
            'flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition focus-ring [&_svg]:size-3.5',
            o.valor === valor ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {o.nombre}
        </button>
      ))}
    </div>
  );
}

export function Deslizador({
  valor,
  min,
  max,
  paso = 1,
  onCambio,
  etiqueta,
}: {
  valor: number;
  min: number;
  max: number;
  paso?: number;
  onCambio: (v: number) => void;
  etiqueta: string;
}) {
  return (
    <input
      type="range"
      aria-label={etiqueta}
      min={min}
      max={max}
      step={paso}
      value={valor}
      onChange={(e) => onCambio(Number(e.target.value))}
      className="w-full accent-primary"
    />
  );
}

/** Save / discard bar pinned to the bottom of a section while it has changes. */
export function BarraGuardar({
  cambiado,
  guardando,
  onGuardar,
  onDescartar,
  mensaje,
  error,
  extra,
}: {
  cambiado: boolean;
  guardando: boolean;
  onGuardar: () => void;
  onDescartar: () => void;
  mensaje: React.ReactNode;
  error?: string | null;
  extra?: React.ReactNode;
}) {
  return (
    <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3 shadow-sm">
      <button
        type="button"
        onClick={onGuardar}
        disabled={!cambiado || guardando}
        className="inline-flex h-8 items-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground transition hover:bg-primary/90 disabled:opacity-50"
      >
        {guardando ? 'Guardando…' : 'Guardar cambios'}
      </button>
      {cambiado && (
        <button type="button" onClick={onDescartar} className="h-8 rounded-md px-3 text-sm hover:bg-muted">
          Descartar
        </button>
      )}
      {extra}
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">{mensaje}</span>
      {error && <span className="w-full text-xs text-danger">{error}</span>}
    </div>
  );
}
