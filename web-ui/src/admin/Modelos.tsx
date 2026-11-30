import React, { useEffect, useMemo, useState } from 'react';
import { BrainCircuitIcon, CheckCircle2Icon, ImageIcon, Loader2Icon, SearchIcon } from 'lucide-react';
import clsx from 'clsx';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

import {
  type ModeloAnalisis,
  type ModeloRedibujo,
  type ModelosElegidos,
  guardarModelosElegidos,
  listaModelos,
  precioModelo,
} from './api';

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const dolares = (n: number | null) => (n === null ? '—' : `${n < 1 ? n.toFixed(3) : n.toFixed(2)} $`);

/** Readable names for the Images API price lines. */
function conceptoPrecio(concepto: string, variante?: string) {
  const base = concepto === 'output_image' ? 'por imagen generada' : concepto === 'input_image' ? 'por imagen de referencia' : concepto;
  return variante ? `${base} (${variante === 'high_resolution' ? 'alta resolución' : variante})` : base;
}

/** Developer panel → Models: which model analyses and which one redraws. */
export default function Modelos() {
  const [datos, setDatos] = useState<{ actuales: ModelosElegidos; analisis: ModeloAnalisis[]; redibujo: ModeloRedibujo[] } | null>(null);
  const [eleccion, setEleccion] = useState<ModelosElegidos | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [guardado, setGuardado] = useState(false);

  useEffect(() => {
    listaModelos()
      .then((d) => {
        setDatos(d);
        setEleccion(d.actuales);
      })
      .catch((e) => setError(mensaje(e)));
  }, []);

  if (error && !datos) return <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>;
  if (!datos || !eleccion) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        Cargando la lista de modelos de OpenRouter…
      </p>
    );
  }

  const cambiado = eleccion.analisis !== datos.actuales.analisis || eleccion.redibujo !== datos.actuales.redibujo;

  async function guardar() {
    setGuardando(true);
    setError(null);
    setGuardado(false);
    try {
      const r = await guardarModelosElegidos(eleccion!);
      setDatos((d) => (d ? { ...d, actuales: r.actuales } : d));
      setGuardado(true);
    } catch (e) {
      setError(mensaje(e));
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="space-y-6">
      <ListaAnalisis modelos={datos.analisis} actual={datos.actuales.analisis} elegido={eleccion.analisis} onElegir={(analisis) => setEleccion({ ...eleccion, analisis })} />
      <ListaRedibujo modelos={datos.redibujo} actual={datos.actuales.redibujo} elegido={eleccion.redibujo} onElegir={(redibujo) => setEleccion({ ...eleccion, redibujo })} />

      <div className="sticky bottom-0 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card p-3 shadow-sm">
        <Button onClick={() => void guardar()} disabled={!cambiado || guardando}>
          {guardando && <Loader2Icon className="animate-spin" />}
          Guardar cambios
        </Button>
        {cambiado && (
          <Button variant="ghost" onClick={() => setEleccion(datos.actuales)}>
            Descartar
          </Button>
        )}
        <span className="text-xs text-muted-foreground">
          {guardado && !cambiado ? (
            <span className="text-success">
              <CheckCircle2Icon className="me-1 inline size-3.5 align-[-2px]" />
              Guardado. Se aplica a todos los clientes desde el siguiente análisis o redibujo.
            </span>
          ) : cambiado ? (
            'Los cambios se aplican a todos los clientes al guardar. Prueba antes con una imagen.'
          ) : (
            'Sin cambios.'
          )}
        </span>
        {error && <span className="w-full text-xs text-danger">{error}</span>}
      </div>
    </div>
  );
}

function Buscador({ valor, onCambio, placeholder }: { valor: string; onCambio: (v: string) => void; placeholder: string }) {
  return (
    <div className="relative">
      <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={valor} onChange={(e) => onCambio(e.target.value)} placeholder={placeholder} className="ps-8" />
    </div>
  );
}

/** One selectable row; the chosen one is highlighted and the saved one is tagged. */
function Fila({ elegido, enUso, onClick, children }: { elegido: boolean; enUso: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={elegido}
      onClick={onClick}
      className={clsx(
        'flex w-full items-start gap-3 border-b border-border px-3 py-2 text-start text-sm transition last:border-0 focus-ring',
        elegido ? 'bg-brand-muted' : 'hover:bg-accent/50',
      )}
    >
      <span className={clsx('mt-1 size-3.5 shrink-0 rounded-full border-2', elegido ? 'border-primary bg-primary' : 'border-border')} />
      <span className="min-w-0 flex-1">{children}</span>
      {enUso && <Badge variant="secondary">En uso</Badge>}
    </button>
  );
}

function ListaAnalisis({ modelos, actual, elegido, onElegir }: { modelos: ModeloAnalisis[]; actual: string; elegido: string; onElegir: (id: string) => void }) {
  const [filtro, setFiltro] = useState('');
  const visibles = useMemo(() => {
    const f = filtro.trim().toLowerCase();
    const lista = f ? modelos.filter((m) => m.nombre.toLowerCase().includes(f) || m.id.toLowerCase().includes(f)) : modelos;
    // The saved and the chosen model always on top, so they are never lost in the list.
    return [...lista].sort((a, b) => Number(b.id === elegido || b.id === actual) - Number(a.id === elegido || a.id === actual));
  }, [modelos, filtro, elegido, actual]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BrainCircuitIcon className="size-4 text-primary" />
          Modelo de análisis
        </CardTitle>
        <CardDescription>
          Lee la imagen y describe elementos, textos y colores. {modelos.length} modelos con visión disponibles. Precio por millón de tokens
          (entrada / salida); un análisis usa unos pocos miles.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Buscador valor={filtro} onCambio={setFiltro} placeholder="Buscar: claude, gemini, gpt, qwen…" />
        <div role="radiogroup" aria-label="Modelo de análisis" className="max-h-80 overflow-auto rounded-md border border-border">
          {visibles.slice(0, 200).map((m) => (
            <Fila key={m.id} elegido={m.id === elegido} enUso={m.id === actual} onClick={() => onElegir(m.id)}>
              <span className="block font-medium">{m.nombre}</span>
              <span className="block truncate font-mono text-xs text-muted-foreground">{m.id}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {dolares(m.precioEntrada)} / {dolares(m.precioSalida)} por millón
                {m.contexto ? ` · contexto ${Math.round(m.contexto / 1000)}k` : ''}
              </span>
            </Fila>
          ))}
          {visibles.length === 0 && <p className="p-3 text-sm text-muted-foreground">Ningún modelo coincide.</p>}
        </div>
      </CardContent>
    </Card>
  );
}

function ListaRedibujo({ modelos, actual, elegido, onElegir }: { modelos: ModeloRedibujo[]; actual: string; elegido: string; onElegir: (id: string) => void }) {
  const [filtro, setFiltro] = useState('');
  const [precio, setPrecio] = useState<{ id: string; lineas: { concepto: string; usd: number; variante?: string }[] } | null>(null);
  const [cargandoPrecio, setCargandoPrecio] = useState(false);

  // Price lines come from a per-model endpoint, so they are fetched for the chosen model only.
  useEffect(() => {
    let vivo = true;
    setCargandoPrecio(true);
    precioModelo(elegido)
      .then((p) => vivo && setPrecio(p))
      .catch(() => vivo && setPrecio(null))
      .finally(() => vivo && setCargandoPrecio(false));
    return () => {
      vivo = false;
    };
  }, [elegido]);

  const visibles = useMemo(() => {
    const f = filtro.trim().toLowerCase();
    const lista = f ? modelos.filter((m) => m.nombre.toLowerCase().includes(f) || m.id.toLowerCase().includes(f)) : modelos;
    return [...lista].sort((a, b) => Number(b.id === elegido || b.id === actual) - Number(a.id === elegido || a.id === actual));
  }, [modelos, filtro, elegido, actual]);

  const elegidoInfo = modelos.find((m) => m.id === elegido);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ImageIcon className="size-4 text-primary" />
          Modelo de redibujo
        </CardTitle>
        <CardDescription>Redibuja el logo en limpio a partir de la imagen. {modelos.length} modelos de imagen que aceptan una imagen de referencia.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Buscador valor={filtro} onCambio={setFiltro} placeholder="Buscar: seedream, recraft, flux, gemini…" />
        <div role="radiogroup" aria-label="Modelo de redibujo" className="max-h-80 overflow-auto rounded-md border border-border">
          {visibles.map((m) => {
            const resoluciones = m.parametros.resolution?.values;
            const transparente = m.parametros.background?.values?.includes('transparent');
            return (
              <Fila key={m.id} elegido={m.id === elegido} enUso={m.id === actual} onClick={() => onElegir(m.id)}>
                <span className="block font-medium">{m.nombre}</span>
                <span className="block truncate font-mono text-xs text-muted-foreground">{m.id}</span>
                <span className="mt-1 flex flex-wrap gap-1">
                  {resoluciones && <Badge variant="outline">{resoluciones.join(' · ')}</Badge>}
                  {transparente && <Badge variant="outline">Fondo transparente</Badge>}
                  {m.parametros.input_references?.max !== undefined && <Badge variant="outline">Hasta {m.parametros.input_references.max} referencias</Badge>}
                </span>
              </Fila>
            );
          })}
          {visibles.length === 0 && <p className="p-3 text-sm text-muted-foreground">Ningún modelo coincide.</p>}
        </div>

        <div className="rounded-md bg-muted/50 px-3 py-2 text-sm">
          <p className="font-medium">{elegidoInfo?.nombre ?? elegido}</p>
          {cargandoPrecio ? (
            <p className="text-xs text-muted-foreground">Consultando precio…</p>
          ) : precio?.lineas.length ? (
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {precio.lineas.map((l, i) => (
                <li key={i}>
                  <span className="font-mono text-foreground">{dolares(l.usd)}</span> {conceptoPrecio(l.concepto, l.variante)}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Precio no publicado por OpenRouter para este modelo.</p>
          )}
          {elegidoInfo && !elegidoInfo.parametros.resolution && (
            <p className="mt-1 text-xs text-warning">Este modelo no permite elegir resolución: el ajuste de resolución del redibujo se ignorará.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
