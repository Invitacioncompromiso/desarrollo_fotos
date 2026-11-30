import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangleIcon, BarChart3Icon, HistoryIcon, Loader2Icon, RefreshCwIcon, TableIcon } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

import { type Cambio, type ResumenRegistro, leerCambios, leerRegistro } from './api';
import { Segmentado } from './piezas';

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const usd = (n: number) => `${n < 1 ? n.toFixed(3) : n.toFixed(2)} $`;
const fecha = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
const diaCorto = (dia: string) => {
  const [, m, d] = dia.split('-');
  return `${Number(d)}/${Number(m)}`;
};

const TIPOS: Record<string, string> = { analisis: 'Análisis', redibujo: 'Redibujo', prueba: 'Prueba (panel)' };

/** Readable names for the error codes the server records. */
function nombreCodigo(codigo?: string) {
  if (!codigo) return 'Error';
  const nombres: Record<string, string> = {
    MODERACION: 'Moderación',
    TIMEOUT: 'Tiempo agotado',
    HTTP_401: 'Clave no válida',
    HTTP_402: 'Sin saldo',
    HTTP_403: 'Rechazado',
    HTTP_429: 'Demasiadas peticiones',
    UND_ERR_SOCKET: 'Corte de conexión',
    ECONNRESET: 'Corte de conexión',
    ENOTFOUND: 'Sin internet',
  };
  return nombres[codigo] ?? (codigo.startsWith('HTTP_5') ? `Fallo del proveedor (${codigo.slice(5)})` : codigo);
}

/** Developer panel → Log and failures: spend per day and per model, recent errors, configuration changes. */
export default function Registro() {
  const [dias, setDias] = useState(30);
  const [datos, setDatos] = useState<ResumenRegistro | null>(null);
  const [cambios, setCambios] = useState<Cambio[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);

  const cargar = () => {
    setCargando(true);
    setError(null);
    Promise.all([leerRegistro(dias), leerCambios()])
      .then(([r, c]) => {
        setDatos(r);
        setCambios(c.cambios);
      })
      .catch((e) => setError(mensaje(e)))
      .finally(() => setCargando(false));
  };

  useEffect(cargar, [dias]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!datos) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
    );
  }

  const t = datos.totales;
  const tasaError = t.llamadas ? (t.errores / t.llamadas) * 100 : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <Segmentado
          etiqueta="Periodo"
          valor={dias}
          opciones={[
            { valor: 7, nombre: '7 días' },
            { valor: 30, nombre: '30 días' },
            { valor: 90, nombre: '90 días' },
          ]}
          onCambio={setDias}
        />
        <button
          type="button"
          onClick={cargar}
          className="inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RefreshCwIcon className={clsx('size-3.5', cargando && 'animate-spin')} />
          Actualizar
        </button>
        <span className="text-xs text-muted-foreground">Cada análisis, redibujo y prueba queda anotado aquí, también los fallidos.</span>
      </div>

      {/* Headline figures */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Cifra etiqueta="Gasto hoy" valor={usd(t.hoy)} />
        <Cifra etiqueta="Últimos 7 días" valor={usd(t.semana)} />
        <Cifra etiqueta={`Últimos ${dias} días`} valor={usd(t.periodo)} detalle={`${t.llamadas} llamadas · ${t.clientes} de clientes`} />
        <Cifra
          etiqueta="Fallos"
          valor={String(t.errores)}
          detalle={t.llamadas ? `${tasaError.toFixed(tasaError < 10 ? 1 : 0)} % de las llamadas` : 'Sin llamadas'}
          alerta={tasaError >= 10}
        />
      </div>

      <GastoPorDia dias={datos.dias} />

      <Card>
        <CardHeader>
          <CardTitle>Gasto por modelo</CardTitle>
          <CardDescription>En los últimos {dias} días. Los fallos de generación no se cobran.</CardDescription>
        </CardHeader>
        <CardContent>
          {datos.porModelo.length === 0 ? (
            <p className="text-sm text-muted-foreground">Aún no hay llamadas en este periodo.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-start text-xs text-muted-foreground">
                  <th className="py-2 text-start font-medium">Modelo</th>
                  <th className="py-2 text-end font-medium">Llamadas</th>
                  <th className="py-2 text-end font-medium">Fallos</th>
                  <th className="py-2 text-end font-medium">Gasto</th>
                </tr>
              </thead>
              <tbody>
                {datos.porModelo.map((m) => (
                  <tr key={m.modelo} className="border-b border-border last:border-0">
                    <td className="py-2 font-mono text-xs">{m.modelo}</td>
                    <td className="py-2 text-end tabular-nums">{m.llamadas}</td>
                    <td className={clsx('py-2 text-end tabular-nums', m.errores && 'text-danger')}>{m.errores}</td>
                    <td className="py-2 text-end font-mono tabular-nums">{usd(m.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <AlertTriangleIcon className="size-4 text-primary" />
            Fallos recientes
          </CardTitle>
          <CardDescription>Lo que vio cada cliente fue un mensaje neutro; aquí está la causa real.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {datos.porCodigo.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {datos.porCodigo.map((c) => (
                <Badge key={c.codigo} variant="outline">
                  {nombreCodigo(c.codigo)} · {c.veces}
                </Badge>
              ))}
            </div>
          )}
          {datos.errores.length === 0 ? (
            <p className="text-sm text-muted-foreground">Ningún fallo en este periodo.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {datos.errores.map((e, i) => (
                <li key={i} className="space-y-0.5 px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className="font-medium text-foreground">{nombreCodigo(e.codigo)}</span>
                    <span className="text-muted-foreground">
                      {TIPOS[e.tipo] ?? e.tipo} · {e.quien === 'admin' ? 'administrador' : 'cliente'} · {fecha(e.t)}
                    </span>
                    {e.modelo && <span className="ms-auto font-mono text-[11px] text-faint-foreground">{e.modelo}</span>}
                  </div>
                  {e.error && <p className="line-clamp-2 text-xs text-muted-foreground">{e.error}</p>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <HistoryIcon className="size-4 text-primary" />
            Cambios en la configuración
          </CardTitle>
          <CardDescription>Quién cambió qué en este panel (claves, modelos, instrucciones, valores, apariencia).</CardDescription>
        </CardHeader>
        <CardContent>
          {!cambios?.length ? (
            <p className="text-sm text-muted-foreground">Aún no hay cambios.</p>
          ) : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {cambios.slice(0, 40).map((c, i) => (
                <li key={i} className="px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium">{c.accion}</span>
                    <span className="text-xs text-muted-foreground">
                      {fecha(c.fecha)} · {c.por}
                    </span>
                  </div>
                  {c.detalle && <p className="truncate text-xs text-muted-foreground" title={c.detalle}>{c.detalle}</p>}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Stat tile: label, value, optional detail line. */
function Cifra({ etiqueta, valor, detalle, alerta }: { etiqueta: string; valor: string; detalle?: string; alerta?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{etiqueta}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{valor}</p>
      {detalle && (
        <p className={clsx('mt-0.5 flex items-center gap-1 text-xs', alerta ? 'text-warning' : 'text-muted-foreground')}>
          {alerta && <AlertTriangleIcon className="size-3" aria-hidden="true" />}
          {detalle}
        </p>
      )}
    </div>
  );
}

/** A clean upper bound for the axis: 1, 2, 2.5 or 5 times a power of ten. */
function techo(v: number) {
  if (v <= 0) return 0.01;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((x) => x >= v)!;
}

/** Spend per day: one series, columns from a single baseline, a tooltip per day and a table view. */
function GastoPorDia({ dias }: { dias: ResumenRegistro['dias'] }) {
  const [tabla, setTabla] = useState(false);
  const [activo, setActivo] = useState<number | null>(null);
  const maximo = Math.max(...dias.map((d) => d.usd));
  const tope = techo(maximo);
  const indiceMax = dias.findIndex((d) => d.usd === maximo && maximo > 0);
  const marcas = [0, tope / 2, tope];
  // Date labels: first, middle and last day, so they never crowd.
  const etiquetasX = new Set([0, Math.floor((dias.length - 1) / 2), dias.length - 1]);

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle>Gasto por día</CardTitle>
            <CardDescription>Dólares de OpenRouter al día, en los últimos {dias.length} días.</CardDescription>
          </div>
          <button
            type="button"
            onClick={() => setTabla((v) => !v)}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            {tabla ? <BarChart3Icon className="size-3.5" /> : <TableIcon className="size-3.5" />}
            {tabla ? 'Ver gráfico' : 'Ver tabla'}
          </button>
        </div>
      </CardHeader>
      <CardContent>
        {tabla ? (
          <div className="max-h-80 overflow-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-card">
                <tr className="border-b border-border text-xs text-muted-foreground">
                  <th className="py-2 text-start font-medium">Día</th>
                  <th className="py-2 text-end font-medium">Análisis</th>
                  <th className="py-2 text-end font-medium">Redibujos</th>
                  <th className="py-2 text-end font-medium">Pruebas</th>
                  <th className="py-2 text-end font-medium">Fallos</th>
                  <th className="py-2 text-end font-medium">Gasto</th>
                </tr>
              </thead>
              <tbody>
                {[...dias].reverse().map((d) => (
                  <tr key={d.dia} className="border-b border-border last:border-0">
                    <td className="py-1.5">{d.dia}</td>
                    <td className="py-1.5 text-end tabular-nums">{d.analisis}</td>
                    <td className="py-1.5 text-end tabular-nums">{d.redibujos}</td>
                    <td className="py-1.5 text-end tabular-nums">{d.pruebas}</td>
                    <td className="py-1.5 text-end tabular-nums">{d.errores}</td>
                    <td className="py-1.5 text-end font-mono tabular-nums">{usd(d.usd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : maximo === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Aún no hay gasto en este periodo.</p>
        ) : (
          <div className="flex gap-2">
            {/* y axis */}
            <div className="relative h-48 w-14 shrink-0 text-end font-mono text-[10px] text-muted-foreground" aria-hidden="true">
              {marcas.map((m) => (
                <span key={m} className="absolute end-0 -translate-y-1/2" style={{ top: `${100 - (m / tope) * 100}%` }}>
                  {usd(m)}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <div className="relative h-48" onMouseLeave={() => setActivo(null)}>
                {/* Recessive hairline grid */}
                {marcas.map((m) => (
                  <div key={m} className="absolute inset-x-0 h-px bg-border" style={{ top: `${100 - (m / tope) * 100}%` }} aria-hidden="true" />
                ))}
                <div className="absolute inset-0 flex items-end" role="list" aria-label="Gasto por día">
                  {dias.map((d, i) => (
                    <button
                      key={d.dia}
                      type="button"
                      role="listitem"
                      aria-label={`${d.dia}: ${usd(d.usd)}, ${d.analisis} análisis, ${d.redibujos} redibujos, ${d.errores} fallos`}
                      onMouseEnter={() => setActivo(i)}
                      onFocus={() => setActivo(i)}
                      onBlur={() => setActivo(null)}
                      // The whole column is the hover target, not just the bar.
                      className={clsx('relative flex h-full flex-1 items-end justify-center focus-ring', activo === i && 'bg-muted/60')}
                    >
                      {d.usd > 0 && (
                        <span
                          className={clsx('block w-[70%] max-w-6 rounded-t-[4px] bg-primary transition-opacity', activo !== null && activo !== i && 'opacity-50')}
                          style={{ height: `max(2px, ${(d.usd / tope) * 100}%)` }}
                        />
                      )}
                      {/* The one direct label: the busiest day */}
                      {i === indiceMax && activo === null && (
                        <span className="pointer-events-none absolute whitespace-nowrap font-mono text-[10px] text-foreground" style={{ bottom: `calc(${(d.usd / tope) * 100}% + 4px)` }}>
                          {usd(d.usd)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
                {activo !== null && (
                  <div
                    className="pointer-events-none absolute top-0 z-10 w-44 rounded-md border border-border bg-popover p-2 text-xs shadow-md"
                    style={activo > dias.length / 2 ? { right: `${((dias.length - activo) / dias.length) * 100}%` } : { left: `${((activo + 1) / dias.length) * 100}%` }}
                  >
                    <p className="font-medium">{dias[activo].dia}</p>
                    <p className="mt-1 flex justify-between">
                      <span className="text-muted-foreground">Gasto</span>
                      <span className="font-mono">{usd(dias[activo].usd)}</span>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-muted-foreground">Análisis</span>
                      <span>{dias[activo].analisis}</span>
                    </p>
                    <p className="flex justify-between">
                      <span className="text-muted-foreground">Redibujos</span>
                      <span>{dias[activo].redibujos}</span>
                    </p>
                    {dias[activo].pruebas > 0 && (
                      <p className="flex justify-between">
                        <span className="text-muted-foreground">Pruebas</span>
                        <span>{dias[activo].pruebas}</span>
                      </p>
                    )}
                    {dias[activo].errores > 0 && (
                      <p className="flex justify-between">
                        <span className="text-muted-foreground">Fallos</span>
                        <span>{dias[activo].errores}</span>
                      </p>
                    )}
                  </div>
                )}
              </div>
              {/* x axis */}
              <div className="relative mt-1 h-4 font-mono text-[10px] text-muted-foreground" aria-hidden="true">
                {dias.map((d, i) =>
                  etiquetasX.has(i) ? (
                    <span
                      key={d.dia}
                      className={clsx('absolute', i === 0 ? 'start-0' : i === dias.length - 1 ? 'end-0' : '-translate-x-1/2')}
                      style={i !== 0 && i !== dias.length - 1 ? { left: `${((i + 0.5) / dias.length) * 100}%` } : undefined}
                    >
                      {diaCorto(d.dia)}
                    </span>
                  ) : null,
                )}
              </div>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
