import React, { useEffect, useState } from 'react';
import { CheckCircle2Icon, EraserIcon, Loader2Icon, PenToolIcon, RotateCcwIcon, WandSparklesIcon } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

import { fijarValores } from '../configuracion';
import { type Valores, VALORES_DEFECTO, normalizarValores } from '../valores-defecto';
import { guardarValoresDefecto } from './api';
import { Ajuste, BarraGuardar, Deslizador, Segmentado } from './piezas';

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Trace presets, as in the Vectorizar step: choosing one sets the three sliders. */
const MODOS: { valor: Valores['trazado']['modo']; nombre: string; detalle: number; suavidad: number; tolerancia: number }[] = [
  { valor: 'auto', nombre: 'Automático', detalle: 0.6, suavidad: 0.5, tolerancia: 1.5 },
  { valor: 'logo', nombre: 'Logo', detalle: 0.65, suavidad: 0.72, tolerancia: 1.4 },
  { valor: 'poster', nombre: 'Ilustración', detalle: 0.85, suavidad: 0.45, tolerancia: 1.5 },
  { valor: 'pixel', nombre: 'Pixel art', detalle: 1, suavidad: 0, tolerancia: 0.5 },
];

const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Developer panel → Default values: what every new project starts with. */
export default function ValoresPorDefecto() {
  const [guardados, setGuardados] = useState<Valores | null>(null);
  const [borrador, setBorrador] = useState<Valores | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [guardado, setGuardado] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('api/configuracion')
      .then((r) => r.json())
      .then((d) => {
        const v = normalizarValores(d?.valores);
        setGuardados(v);
        setBorrador(v);
      })
      .catch((e) => setError(mensaje(e)));
  }, []);

  if (!borrador || !guardados) {
    return error ? (
      <Alert variant="destructive">
        <AlertDescription>{error}</AlertDescription>
      </Alert>
    ) : (
      <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
    );
  }

  const cambiado = !igual(borrador, guardados);
  const r = borrador.redibujo;
  const l = borrador.limpieza;
  const t = borrador.trazado;
  const fijar = <K extends keyof Valores>(seccion: K, cambio: Partial<Valores[K]>) => {
    setGuardado(false);
    setBorrador({ ...borrador, [seccion]: { ...borrador[seccion], ...cambio } });
  };

  async function guardar() {
    setGuardando(true);
    setError(null);
    try {
      const { valores } = await guardarValoresDefecto(borrador!);
      setGuardados(valores);
      setBorrador(valores);
      fijarValores(valores);
      setGuardado(true);
    } catch (e) {
      setError(mensaje(e));
    } finally {
      setGuardando(false);
    }
  }

  const fondoOpciones = [
    { valor: 'blanco' as const, nombre: 'Blanco' },
    { valor: 'transparente' as const, nombre: 'Transparente' },
  ];

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <WandSparklesIcon className="size-4 text-primary" />
            Redibujar
          </CardTitle>
          <CardDescription>Cómo aparece el paso Redibujar al empezar. El cliente puede cambiarlo en cada proyecto.</CardDescription>
        </CardHeader>
        <CardContent>
          <Ajuste etiqueta="Versiones" ayuda="Cuántas se generan con cada clic. Cada versión cuesta un redibujo.">
            <Segmentado etiqueta="Versiones" valor={r.versiones} opciones={[1, 2, 3, 4].map((n) => ({ valor: n, nombre: n }))} onCambio={(versiones) => fijar('redibujo', { versiones })} />
          </Ajuste>
          <Ajuste etiqueta="Resolución" ayuda="2K da el mejor trazado; 1K es más barato.">
            <Segmentado
              etiqueta="Resolución"
              valor={r.resolucion}
              opciones={(['1K', '1.5K', '2K'] as const).map((v) => ({ valor: v, nombre: v }))}
              onCambio={(resolucion) => fijar('redibujo', { resolucion })}
            />
          </Ajuste>
          <Ajuste etiqueta="Fondo">
            <Segmentado etiqueta="Fondo del redibujo" valor={r.fondo} opciones={fondoOpciones} onCambio={(fondo) => fijar('redibujo', { fondo })} />
          </Ajuste>
          <Ajuste etiqueta="Modo" ayuda="Fiel copia el diseño; Creativo deja que las indicaciones del cliente manden.">
            <Segmentado
              etiqueta="Modo de redibujo"
              valor={r.modo}
              opciones={[
                { valor: 'fiel', nombre: 'Fiel' },
                { valor: 'creativo', nombre: 'Creativo' },
              ]}
              onCambio={(modo) => fijar('redibujo', { modo })}
            />
          </Ajuste>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <EraserIcon className="size-4 text-primary" />
            Limpiar
          </CardTitle>
          <CardDescription>Los ajustes de limpieza automática con los que se abre el paso Limpiar.</CardDescription>
        </CardHeader>
        <CardContent>
          <Ajuste etiqueta="Quitar grano" ayuda="Pasadas de suavizado dentro de cada color." valor={l.grano === 0 ? 'no' : `${l.grano}×`}>
            <Deslizador etiqueta="Quitar grano" valor={l.grano} min={0} max={3} onCambio={(grano) => fijar('limpieza', { grano })} />
          </Ajuste>
          <Ajuste etiqueta="Detalle mínimo" ayuda="Las manchas más pequeñas se funden con su entorno." valor={`${l.detalleMin} px`}>
            <Deslizador etiqueta="Detalle mínimo" valor={l.detalleMin} min={0} max={2000} paso={10} onCambio={(detalleMin) => fijar('limpieza', { detalleMin })} />
          </Ajuste>
          <Ajuste etiqueta="Tolerancia del fondo" ayuda="Cuánto puede variar el fondo exterior y seguir siendo fondo." valor={`ΔE ${l.toleranciaFondo}`}>
            <Deslizador etiqueta="Tolerancia del fondo" valor={l.toleranciaFondo} min={0} max={60} onCambio={(toleranciaFondo) => fijar('limpieza', { toleranciaFondo })} />
          </Ajuste>
          <Ajuste etiqueta="Quitar halo" ayuda="Líneas finas del color del fondo pegadas al borde del logo." valor={l.halo === 0 ? 'no' : `${l.halo} px`}>
            <Deslizador etiqueta="Quitar halo" valor={l.halo} min={0} max={3} onCambio={(halo) => fijar('limpieza', { halo })} />
          </Ajuste>
          <Ajuste etiqueta="Separación entre colores" ayuda="Más alto = la paleta junta colores parecidos." valor={`ΔE ${l.separacion}`}>
            <Deslizador etiqueta="Separación entre colores" valor={l.separacion} min={4} max={30} onCambio={(separacion) => fijar('limpieza', { separacion })} />
          </Ajuste>
          <Ajuste etiqueta="Fondo">
            <Segmentado etiqueta="Fondo de la limpieza" valor={l.fondo} opciones={fondoOpciones} onCambio={(fondo) => fijar('limpieza', { fondo })} />
          </Ajuste>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <PenToolIcon className="size-4 text-primary" />
            Vectorizar
          </CardTitle>
          <CardDescription>El trazado de partida. Si el cliente viene de Limpiar, los colores se ajustan a su paleta.</CardDescription>
        </CardHeader>
        <CardContent>
          <Ajuste etiqueta="Tipo de trazado" ayuda="Elegir uno ajusta detalle, suavidad y tolerancia.">
            <Segmentado
              etiqueta="Tipo de trazado"
              valor={t.modo}
              opciones={MODOS.map((m) => ({ valor: m.valor, nombre: m.nombre }))}
              onCambio={(modo) => {
                const m = MODOS.find((x) => x.valor === modo)!;
                fijar('trazado', { modo, detalle: m.detalle, suavidad: m.suavidad, tolerancia: m.tolerancia });
              }}
            />
          </Ajuste>
          <Ajuste etiqueta="Colores" ayuda="Máximo de colores del SVG." valor={String(t.colores)}>
            <Deslizador etiqueta="Colores" valor={t.colores} min={2} max={32} onCambio={(colores) => fijar('trazado', { colores })} />
          </Ajuste>
          <Ajuste etiqueta="Detalle" ayuda="Cuánta estructura pequeña conservar." valor={t.detalle.toFixed(2)}>
            <Deslizador etiqueta="Detalle" valor={t.detalle} min={0} max={1} paso={0.05} onCambio={(detalle) => fijar('trazado', { detalle })} />
          </Ajuste>
          <Ajuste etiqueta="Suavidad" ayuda="Más alto = curvas más suaves, menos esquinas." valor={t.suavidad.toFixed(2)}>
            <Deslizador etiqueta="Suavidad" valor={t.suavidad} min={0} max={1} paso={0.05} onCambio={(suavidad) => fijar('trazado', { suavidad })} />
          </Ajuste>
          <Ajuste etiqueta="Tolerancia" ayuda="Error geométrico máximo: más alto = menos nodos." valor={t.tolerancia.toFixed(1)}>
            <Deslizador etiqueta="Tolerancia" valor={t.tolerancia} min={0.1} max={10} paso={0.1} onCambio={(tolerancia) => fijar('trazado', { tolerancia })} />
          </Ajuste>
        </CardContent>
      </Card>

      <BarraGuardar
        cambiado={cambiado}
        guardando={guardando}
        onGuardar={() => void guardar()}
        onDescartar={() => setBorrador(guardados)}
        error={error}
        extra={
          !igual(borrador, VALORES_DEFECTO) && (
            <button
              type="button"
              onClick={() => {
                setGuardado(false);
                setBorrador(VALORES_DEFECTO);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Carga los valores originales; no se aplican hasta que guardes"
            >
              <RotateCcwIcon className="size-3.5" />
              Valores de fábrica
            </button>
          )
        }
        mensaje={
          guardado && !cambiado ? (
            <span className="text-success">
              <CheckCircle2Icon className="me-1 inline size-3.5 align-[-2px]" />
              Guardado. Se aplica a los proyectos nuevos de todos los clientes.
            </span>
          ) : cambiado ? (
            'Se aplicará a los proyectos nuevos de todos los clientes.'
          ) : (
            'Sin cambios.'
          )
        }
      />
    </div>
  );
}
