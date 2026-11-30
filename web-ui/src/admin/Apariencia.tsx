import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { CheckCircle2Icon, CheckIcon, ImageUpIcon, Loader2Icon, MonitorIcon, MoonIcon, PaletteIcon, RotateCcwIcon, SunIcon, Trash2Icon, TypeIcon } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';

import { aparienciaActual, aplicarMarca, fijarApariencia } from '../configuracion';
import { type Apariencia as TipoApariencia, APARIENCIA_DEFECTO, MAX_LOGO, TONOS, normalizarApariencia } from '../valores-defecto';
import { guardarApariencia } from './api';
import { Ajuste, BarraGuardar, Segmentado } from './piezas';

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const acento = (h: number) => `oklch(0.53 0.22 ${h})`;

function leerArchivo(archivo: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => resolve(String(lector.result));
    lector.onerror = () => reject(lector.error);
    lector.readAsDataURL(archivo);
  });
}

/** Developer panel → Appearance: name, tagline, logo, accent colour and default theme. */
export default function Apariencia() {
  const [guardada, setGuardada] = useState<TipoApariencia | null>(null);
  const [borrador, setBorrador] = useState<TipoApariencia | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [guardado, setGuardado] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entradaLogo = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    fetch('api/configuracion')
      .then((r) => r.json())
      .then((d) => {
        const a = normalizarApariencia(d?.apariencia);
        setGuardada(a);
        setBorrador(a);
      })
      .catch((e) => setError(mensaje(e)));
    // Leaving the section undoes an unsaved live preview.
    return () => aplicarMarca(aparienciaActual());
  }, []);

  // Live preview: the whole page takes the draft's colour and name while editing.
  useEffect(() => {
    if (borrador) aplicarMarca(borrador);
  }, [borrador]);

  if (!borrador || !guardada) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
    );
  }

  const cambiado = !igual(borrador, guardada);
  const fijar = (cambio: Partial<TipoApariencia>) => {
    setGuardado(false);
    setBorrador({ ...borrador, ...cambio });
  };

  async function elegirLogo(archivo: File | undefined) {
    if (!archivo) return;
    setError(null);
    if (!['image/png', 'image/webp', 'image/svg+xml'].includes(archivo.type)) {
      setError('El logo debe ser PNG, WebP o SVG.');
      return;
    }
    const datos = await leerArchivo(archivo);
    if (datos.length > MAX_LOGO) {
      setError(`El logo pesa demasiado (${Math.round(datos.length / 1024)} KB; máximo ${MAX_LOGO / 1024} KB). Usa uno más pequeño, de unos 256 px.`);
      return;
    }
    fijar({ logo: datos });
  }

  async function guardar() {
    setGuardando(true);
    setError(null);
    try {
      const { apariencia } = await guardarApariencia(borrador!);
      setGuardada(apariencia);
      setBorrador(apariencia);
      fijarApariencia(apariencia);
      setGuardado(true);
    } catch (e) {
      setError(mensaje(e));
    } finally {
      setGuardando(false);
    }
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <TypeIcon className="size-4 text-primary" />
            Marca
          </CardTitle>
          <CardDescription>Lo que ven los clientes en la cabecera y en la pestaña del navegador.</CardDescription>
        </CardHeader>
        <CardContent>
          <Ajuste etiqueta="Nombre" ayuda="Máximo 40 caracteres.">
            <Input value={borrador.nombre} maxLength={40} onChange={(e) => fijar({ nombre: e.target.value })} aria-label="Nombre de la web" />
          </Ajuste>
          <Ajuste etiqueta="Lema" ayuda="Frase corta bajo el nombre (opcional).">
            <Input value={borrador.lema} maxLength={80} onChange={(e) => fijar({ lema: e.target.value })} aria-label="Lema" placeholder="(sin lema)" />
          </Ajuste>
          <Ajuste etiqueta="Logo" ayuda="PNG, WebP o SVG, cuadrado, hasta 200 KB. Sin logo se usa la marca provisional con el color de acento.">
            <div className="flex items-center gap-3">
              <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-damero">
                {borrador.logo ? (
                  <img src={borrador.logo} alt="Logo" className="size-full object-contain" />
                ) : (
                  <MarcaProvisional tono={borrador.tono} />
                )}
              </span>
              <input ref={entradaLogo} type="file" accept="image/png,image/webp,image/svg+xml" className="sr-only" onChange={(e) => void elegirLogo(e.target.files?.[0])} />
              <button
                type="button"
                onClick={() => entradaLogo.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:bg-muted"
              >
                <ImageUpIcon className="size-4" />
                {borrador.logo ? 'Cambiar' : 'Subir logo'}
              </button>
              {borrador.logo && (
                <button type="button" onClick={() => fijar({ logo: null })} className="inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:text-danger">
                  <Trash2Icon className="size-4" />
                  Quitar
                </button>
              )}
            </div>
          </Ajuste>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PaletteIcon className="size-4 text-primary" />
            Color de acento
          </CardTitle>
          <CardDescription>
            Botones principales, paso actual y selección. El resto de la interfaz es gris neutro a propósito, para que los colores de los logos se vean tal
            cual. La página cambia en vivo mientras eliges.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Colores predefinidos">
            {TONOS.map((t) => (
              <button
                key={t.tono}
                type="button"
                role="radio"
                aria-checked={borrador.tono === t.tono}
                title={t.nombre}
                aria-label={t.nombre}
                onClick={() => fijar({ tono: t.tono })}
                className={clsx(
                  'flex size-9 items-center justify-center rounded-full text-white ring-offset-2 ring-offset-card transition focus-ring',
                  borrador.tono === t.tono && 'ring-2 ring-foreground',
                )}
                style={{ background: acento(t.tono) }}
              >
                {borrador.tono === t.tono && <CheckIcon className="size-4" />}
              </button>
            ))}
          </div>
          <div>
            <div className="mb-1 flex justify-between text-xs text-muted-foreground">
              <span>O cualquier tono</span>
              <span className="font-mono">{borrador.tono}°</span>
            </div>
            <input
              type="range"
              min={0}
              max={360}
              value={borrador.tono}
              aria-label="Tono del color de acento"
              onChange={(e) => fijar({ tono: Number(e.target.value) })}
              className="h-3 w-full cursor-pointer appearance-none rounded-full [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow"
              style={{
                background: `linear-gradient(90deg, ${Array.from({ length: 13 }, (_, i) => acento(i * 30)).join(', ')})`,
              }}
            />
          </div>

          {/* What the accent touches, in one glance */}
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-background/50 p-3">
            <span className="inline-flex h-8 items-center rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground">Botón principal</span>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-brand-muted px-2.5 py-1.5 text-xs font-medium text-primary">
              <PaletteIcon className="size-3.5" />
              Paso actual
            </span>
            <span className="text-sm text-primary underline-offset-2 hover:underline">Enlace</span>
            <span className="h-2 w-24 overflow-hidden rounded-full bg-muted">
              <span className="block h-full w-2/3 bg-primary" />
            </span>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <MonitorIcon className="size-4 text-primary" />
            Tema por defecto
          </CardTitle>
          <CardDescription>Para los visitantes que aún no han elegido claro u oscuro. Quien ya eligió conserva su elección.</CardDescription>
        </CardHeader>
        <CardContent>
          <Segmentado
            etiqueta="Tema por defecto"
            valor={borrador.tema}
            opciones={[
              { valor: 'system', nombre: <><MonitorIcon /> Según el equipo</> },
              { valor: 'light', nombre: <><SunIcon /> Claro</> },
              { valor: 'dark', nombre: <><MoonIcon /> Oscuro</> },
            ]}
            onCambio={(tema) => fijar({ tema })}
          />
        </CardContent>
      </Card>

      <BarraGuardar
        cambiado={cambiado}
        guardando={guardando}
        onGuardar={() => void guardar()}
        onDescartar={() => setBorrador(guardada)}
        error={error}
        extra={
          !igual(borrador, APARIENCIA_DEFECTO) && (
            <button
              type="button"
              onClick={() => fijar(APARIENCIA_DEFECTO)}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Carga la apariencia original; no se aplica hasta que guardes"
            >
              <RotateCcwIcon className="size-3.5" />
              Apariencia original
            </button>
          )
        }
        mensaje={
          guardado && !cambiado ? (
            <span className="text-success">
              <CheckCircle2Icon className="me-1 inline size-3.5 align-[-2px]" />
              Guardado. Los clientes lo verán al abrir o recargar la web.
            </span>
          ) : cambiado ? (
            'Vista previa en esta página. Guarda para aplicarlo a todos.'
          ) : (
            'Sin cambios.'
          )
        }
      />
    </div>
  );
}

/** The placeholder mark, tinted with a given hue. */
function MarcaProvisional({ tono }: { tono: number }) {
  return (
    <span className="flex size-9 items-center justify-center rounded-lg text-white" style={{ background: acento(tono) }} aria-hidden="true">
      <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M5 18 12 5l7 13" />
        <circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="5" cy="18" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="18" r="1.6" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
