import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2Icon, FlaskConicalIcon, HistoryIcon, ImageUpIcon, Loader2Icon, RotateCcwIcon, ScrollTextIcon } from 'lucide-react';
import clsx from 'clsx';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { prepararImagen } from '../analysis';
import {
  type IdPrompt,
  type OpcionesPrueba,
  type Prompt,
  type ResultadoPrueba,
  listaPrompts,
  probarPrompt,
  publicarPrompt,
  restaurarPrompt,
  vistaPrompt,
} from './api';

const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));
const fecha = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
const usd = (n: number | null | undefined) => (typeof n === 'number' ? `${n.toFixed(3)} $` : '');
const SELECT = 'h-8 rounded-lg border border-input bg-card px-2 text-sm focus-ring';

/**
 * Developer panel → Prompts: the instructions sent to the AI. Edits are drafts
 * until published; every publication is a version that can be restored.
 */
export default function Prompts() {
  const [prompts, setPrompts] = useState<Prompt[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actual, setActual] = useState<IdPrompt>('redibujo_fiel');
  /** Unpublished edits, per prompt, kept while switching between them. */
  const [borradores, setBorradores] = useState<Partial<Record<IdPrompt, string>>>({});

  const cargar = () =>
    listaPrompts()
      .then((r) => setPrompts(r.prompts))
      .catch((e) => setError(mensaje(e)));

  useEffect(() => {
    void cargar();
  }, []);

  if (error && !prompts) return <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>;
  if (!prompts) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        Cargando instrucciones…
      </p>
    );
  }

  const prompt = prompts.find((p) => p.id === actual)!;
  const texto = borradores[actual] ?? prompt.texto;
  const setTexto = (valor: string) => setBorradores((b) => ({ ...b, [actual]: valor }));
  const descartar = () =>
    setBorradores((b) => {
      const { [actual]: _, ...resto } = b;
      return resto;
    });

  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="Instrucción" className="grid gap-2 sm:grid-cols-4">
        {prompts.map((p) => {
          const cambiado = borradores[p.id] !== undefined && borradores[p.id] !== p.texto;
          return (
            <button
              key={p.id}
              type="button"
              role="tab"
              aria-selected={p.id === actual}
              onClick={() => setActual(p.id)}
              className={clsx(
                'rounded-lg border px-3 py-2 text-start text-sm transition focus-ring',
                p.id === actual ? 'border-primary bg-brand-muted' : 'border-border bg-card hover:bg-accent/50',
              )}
            >
              <span className="flex items-center gap-1.5 font-medium">
                {p.titulo}
                {cambiado && <span className="size-1.5 rounded-full bg-warning" title="Cambios sin publicar" />}
              </span>
              <span className="text-xs text-muted-foreground">{p.publicada ? `Versión ${p.publicada}` : 'Original'}</span>
            </button>
          );
        })}
      </div>

      <Editor
        key={actual}
        prompt={prompt}
        texto={texto}
        onTexto={setTexto}
        borradores={borradores}
        onDescartar={descartar}
        onPublicado={async () => {
          descartar();
          await cargar();
        }}
      />

      <Historial
        prompt={prompt}
        onVer={(t) => setTexto(t)}
        onRestaurado={async () => {
          descartar();
          await cargar();
        }}
      />
    </div>
  );
}

function Editor({
  prompt,
  texto,
  onTexto,
  borradores,
  onDescartar,
  onPublicado,
}: {
  prompt: Prompt;
  texto: string;
  onTexto: (t: string) => void;
  borradores: Partial<Record<IdPrompt, string>>;
  onDescartar: () => void;
  onPublicado: () => Promise<void>;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [nota, setNota] = useState('');
  const [publicando, setPublicando] = useState(false);
  const [aviso, setAviso] = useState<{ ok: boolean; texto: string } | null>(null);
  const [errores, setErrores] = useState<string[]>([]);
  const cambiado = texto !== prompt.texto;
  const esRedibujo = prompt.destino === 'redibujo';

  // Options for the preview and the test, as a customer would choose them.
  const [opciones, setOpciones] = useState<OpcionesPrueba>({
    fondo: 'blanco',
    pedido: prompt.id === 'redibujo_creativo' ? 'añade una estrella dorada encima del logo' : '',
    creativo: prompt.id === 'redibujo_creativo',
    enderezada: false,
  });
  const [analisisPrueba, setAnalisisPrueba] = useState<unknown>(null);
  const [vista, setVista] = useState<{ prompt: string; ejemplo: boolean } | null>(null);

  // Live preview and syntax check, on the server (free: nothing goes to the AI).
  useEffect(() => {
    if (!esRedibujo) {
      setErrores(texto.trim() ? [] : ['La instrucción está vacía.']);
      return;
    }
    let vivo = true;
    const espera = setTimeout(() => {
      vistaPrompt({ ...opciones, borradores: { ...borradores, [prompt.id]: texto }, analisis: analisisPrueba ?? undefined })
        .then((r) => {
          if (!vivo) return;
          setVista({ prompt: r.prompt, ejemplo: r.ejemplo });
          setErrores(r.errores);
        })
        .catch((e) => vivo && setErrores([mensaje(e)]));
    }, 350);
    return () => {
      vivo = false;
      clearTimeout(espera);
    };
  }, [texto, opciones, analisisPrueba, esRedibujo, prompt.id, borradores]);

  function insertar(variable: { nombre: string; logica?: boolean }) {
    const el = area.current;
    const trozo = variable.logica ? `{{#si ${variable.nombre}}}…{{/si}}` : `{{${variable.nombre}}}`;
    const inicio = el?.selectionStart ?? texto.length;
    const fin = el?.selectionEnd ?? texto.length;
    onTexto(texto.slice(0, inicio) + trozo + texto.slice(fin));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(inicio + trozo.length, inicio + trozo.length);
    });
  }

  async function publicar() {
    setPublicando(true);
    setAviso(null);
    try {
      const r = await publicarPrompt(prompt.id, texto, nota);
      setNota('');
      await onPublicado();
      setAviso({ ok: true, texto: `Publicada como versión ${r.version}. Se usa desde el siguiente ${esRedibujo ? 'redibujo' : 'análisis'}.` });
    } catch (e) {
      setAviso({ ok: false, texto: mensaje(e) });
    } finally {
      setPublicando(false);
    }
  }

  // Which template a preview with these options actually shows.
  const usaOtra =
    esRedibujo &&
    ((prompt.id === 'redibujo_fiel' && opciones.creativo && opciones.pedido.trim()) ||
      (prompt.id === 'redibujo_creativo' && !(opciones.creativo && opciones.pedido.trim())));

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <ScrollTextIcon className="size-4 text-primary" />
            {prompt.titulo}
            <Badge variant="secondary">{prompt.publicada ? `Publicada: versión ${prompt.publicada}` : 'Publicada: original'}</Badge>
            {cambiado && <Badge variant="outline">Cambios sin publicar</Badge>}
          </CardTitle>
          <CardDescription>{prompt.descripcion}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {prompt.variables.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs text-muted-foreground">Variables (clic para insertar donde está el cursor; pasa el ratón para ver qué contienen):</p>
              <div className="flex flex-wrap gap-1.5">
                {prompt.variables.map((v) => (
                  <button
                    key={v.nombre}
                    type="button"
                    title={v.ayuda}
                    onClick={() => insertar(v)}
                    className={clsx(
                      'rounded-md border px-1.5 py-0.5 font-mono text-[11px] transition hover:border-primary hover:text-primary',
                      v.logica ? 'border-dashed border-border text-muted-foreground' : 'border-border',
                    )}
                  >
                    {v.logica ? `#si ${v.nombre}` : `{{${v.nombre}}}`}
                  </button>
                ))}
              </div>
              <p className="text-[11px] text-faint-foreground">
                <code className="font-mono">{'{{#si x}}…{{/si}}'}</code> se incluye si «x» tiene contenido o es verdadera;{' '}
                <code className="font-mono">{'{{#no x}}…{{/no}}'}</code> si no. Las líneas que quedan vacías se quitan solas.
              </p>
            </div>
          )}

          <Textarea
            ref={area}
            value={texto}
            onChange={(e) => onTexto(e.target.value)}
            spellCheck={false}
            aria-label={`Texto de la instrucción ${prompt.titulo}`}
            aria-invalid={errores.length > 0 || undefined}
            className="max-h-[32rem] min-h-64 overflow-auto font-mono text-xs leading-relaxed md:text-xs"
          />

          {errores.length > 0 && (
            <Alert variant="destructive">
              <AlertDescription>
                <ul className="list-disc space-y-0.5 ps-4">
                  {errores.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          )}

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 p-3">
            <Input
              value={nota}
              onChange={(e) => setNota(e.target.value)}
              placeholder="Nota de la versión (opcional): qué cambias y por qué"
              className="min-w-56 flex-1"
              maxLength={200}
            />
            <Button onClick={() => void publicar()} disabled={!cambiado || errores.length > 0 || publicando}>
              {publicando && <Loader2Icon className="animate-spin" />}
              Publicar
            </Button>
            {cambiado && (
              <Button variant="ghost" onClick={onDescartar}>
                Descartar cambios
              </Button>
            )}
            {texto !== prompt.porDefecto && (
              <Button variant="ghost" onClick={() => onTexto(prompt.porDefecto)} title="Carga el texto original en el editor; no se publica hasta que pulses Publicar">
                <RotateCcwIcon />
                Cargar la original
              </Button>
            )}
            {aviso && (
              <p className={clsx('w-full text-xs', aviso.ok ? 'text-success' : 'text-danger')}>
                {aviso.ok && <CheckCircle2Icon className="me-1 inline size-3.5 align-[-2px]" />}
                {aviso.texto}
              </p>
            )}
            {!aviso && cambiado && <p className="w-full text-xs text-muted-foreground">Publicar lo aplica a todos los clientes. Pruébalo antes con una imagen.</p>}
          </div>
        </CardContent>
      </Card>

      {esRedibujo && (
        <Card>
          <CardHeader>
            <CardTitle>Vista previa</CardTitle>
            <CardDescription>
              La instrucción completa que recibiría el modelo con el borrador, {vista?.ejemplo ? 'con un análisis de ejemplo (un escudo fotografiado en una camiseta)' : 'con el análisis de tu imagen de prueba'}. Gratis: no se envía nada.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <OpcionesCliente opciones={opciones} onCambio={setOpciones} />
            {usaOtra && (
              <p className="text-xs text-warning">
                Con estas opciones se usaría la instrucción «{prompt.id === 'redibujo_fiel' ? 'Redibujo creativo' : 'Redibujo fiel'}», no esta.
              </p>
            )}
            <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed">
              {vista?.prompt ?? '…'}
            </pre>
          </CardContent>
        </Card>
      )}

      <Prueba prompt={prompt} texto={texto} opciones={opciones} errores={errores} analisis={analisisPrueba} onAnalisis={setAnalisisPrueba} />
    </>
  );
}

function OpcionesCliente({ opciones, onCambio }: { opciones: OpcionesPrueba; onCambio: (o: OpcionesPrueba) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3 text-xs">
      <label className="space-y-1">
        <span className="block text-muted-foreground">Modo</span>
        <select className={SELECT} value={opciones.creativo ? 'creativo' : 'fiel'} onChange={(e) => onCambio({ ...opciones, creativo: e.target.value === 'creativo' })}>
          <option value="fiel">Fiel</option>
          <option value="creativo">Creativo</option>
        </select>
      </label>
      <label className="space-y-1">
        <span className="block text-muted-foreground">Fondo</span>
        <select className={SELECT} value={opciones.fondo} onChange={(e) => onCambio({ ...opciones, fondo: e.target.value as OpcionesPrueba['fondo'] })}>
          <option value="blanco">Blanco</option>
          <option value="transparente">Transparente</option>
        </select>
      </label>
      <label className="min-w-56 flex-1 space-y-1">
        <span className="block text-muted-foreground">{opciones.creativo ? 'Cambios que pide el cliente' : 'Indicaciones extra del cliente'}</span>
        <Input value={opciones.pedido} onChange={(e) => onCambio({ ...opciones, pedido: e.target.value })} placeholder="(vacío)" className="h-8" />
      </label>
      <label className="flex h-8 items-center gap-1.5">
        <input type="checkbox" checked={opciones.enderezada} onChange={(e) => onCambio({ ...opciones, enderezada: e.target.checked })} />
        Foto enderezada
      </label>
    </div>
  );
}

function Prueba({
  prompt,
  texto,
  opciones,
  errores,
  analisis,
  onAnalisis,
}: {
  prompt: Prompt;
  texto: string;
  opciones: OpcionesPrueba;
  errores: string[];
  analisis: unknown;
  onAnalisis: (a: unknown) => void;
}) {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [comparar, setComparar] = useState(true);
  const [resolucion, setResolucion] = useState('1K');
  const [probando, setProbando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ resultados: ResultadoPrueba[]; costeAnalisis?: number | null } | null>(null);
  const imagen = useRef<{ archivo: File; datos: string } | null>(null);
  const vistaPrevia = useMemo(() => (archivo ? URL.createObjectURL(archivo) : null), [archivo]);
  useEffect(() => () => void (vistaPrevia && URL.revokeObjectURL(vistaPrevia)), [vistaPrevia]);
  const esRedibujo = prompt.destino === 'redibujo';
  const veces = comparar ? 2 : 1;

  async function probar() {
    if (!archivo) return;
    setProbando(true);
    setError(null);
    setResultado(null);
    try {
      if (imagen.current?.archivo !== archivo) imagen.current = { archivo, datos: await prepararImagen(archivo) };
      const r = await probarPrompt({
        ...opciones,
        id: prompt.id,
        texto,
        imagen: imagen.current.datos,
        analisis: analisis ?? undefined,
        comparar,
        resolucion,
      });
      if (r.analisis) onAnalisis(r.analisis);
      setResultado(r);
    } catch (e) {
      setError(mensaje(e));
    } finally {
      setProbando(false);
    }
  }

  const coste = resultado
    ? resultado.resultados.reduce((s, r) => s + (r.costeUsd ?? 0), 0) + (resultado.costeAnalisis ?? 0)
    : 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FlaskConicalIcon className="size-4 text-primary" />
          Probar con una imagen
        </CardTitle>
        <CardDescription>
          Ejecuta el borrador de verdad (se cobra), sin publicarlo.{' '}
          {esRedibujo
            ? `Cuesta ${veces === 2 ? 'dos redibujos' : 'un redibujo'}; la primera vez con cada imagen, también un análisis.`
            : `Cuesta ${veces === 2 ? 'dos análisis' : 'un análisis'}.`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 hover:border-primary">
            {vistaPrevia ? <img src={vistaPrevia} alt="" className="size-10 rounded-sm bg-damero object-contain" /> : <ImageUpIcon className="size-4 text-muted-foreground" />}
            <span>{archivo ? archivo.name : 'Elegir imagen…'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setArchivo(f);
                // A new image needs its own analysis.
                onAnalisis(null);
                setResultado(null);
              }}
            />
          </label>
          {esRedibujo && (
            <label className="space-y-1">
              <span className="block text-muted-foreground">Resolución</span>
              <select className={SELECT} value={resolucion} onChange={(e) => setResolucion(e.target.value)}>
                <option value="1K">1K (más barato, suficiente para comparar)</option>
                <option value="2K">2K (como el cliente)</option>
              </select>
            </label>
          )}
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={comparar} onChange={(e) => setComparar(e.target.checked)} />
            Comparar con la publicada
          </label>
          <Button onClick={() => void probar()} disabled={!archivo || probando || errores.length > 0}>
            {probando && <Loader2Icon className="animate-spin" />}
            {probando ? 'Probando… (30-60 s)' : 'Probar'}
          </Button>
        </div>
        {esRedibujo && <p className="text-[11px] text-faint-foreground">Usa las opciones de la vista previa (modo, fondo, indicaciones, foto enderezada).</p>}
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}

        {resultado && (
          <>
            <div className={clsx('grid gap-3', resultado.resultados.length > 1 && 'sm:grid-cols-2')}>
              {resultado.resultados.map((r) => (
                <div key={r.etiqueta} className="overflow-hidden rounded-lg border border-border">
                  <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-xs">
                    <span className="font-medium">{r.etiqueta === 'Borrador' ? 'Borrador (tu texto)' : 'Publicada (la actual)'}</span>
                    {r.ms !== undefined && (
                      <span className="text-muted-foreground">
                        {(r.ms / 1000).toFixed(0)} s {usd(r.costeUsd) && `· ${usd(r.costeUsd)}`}
                      </span>
                    )}
                  </div>
                  {r.error ? (
                    <p className="p-3 text-xs text-danger">{r.error}</p>
                  ) : r.imagen ? (
                    <>
                      <a href={r.imagen} target="_blank" rel="noreferrer" title="Abrir a tamaño completo">
                        <img src={r.imagen} alt={r.etiqueta} className="aspect-square w-full bg-damero object-contain p-2" />
                      </a>
                      <details className="border-t border-border px-3 py-2 text-xs">
                        <summary className="cursor-pointer text-muted-foreground">Instrucción enviada</summary>
                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono text-[11px]">{r.prompt}</pre>
                      </details>
                    </>
                  ) : (
                    <pre className="max-h-96 overflow-auto whitespace-pre-wrap p-3 font-mono text-[11px]">{JSON.stringify(r.analisis, null, 2)}</pre>
                  )}
                </div>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Coste de la prueba: {usd(coste) || '—'}
              {resultado.costeAnalisis ? ` (incluye el análisis de la imagen, ${usd(resultado.costeAnalisis)}; las siguientes pruebas con esta imagen lo reutilizan)` : ''}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Historial({ prompt, onVer, onRestaurado }: { prompt: Prompt; onVer: (texto: string) => void; onRestaurado: () => Promise<void> }) {
  const [ocupado, setOcupado] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function restaurar(version: number) {
    setOcupado(version);
    setError(null);
    try {
      await restaurarPrompt(prompt.id, version);
      await onRestaurado();
    } catch (e) {
      setError(mensaje(e));
    } finally {
      setOcupado(null);
    }
  }

  const filas = [...prompt.versiones.map((v) => ({ ...v, original: false })), { n: 0, texto: prompt.porDefecto, fecha: 0, por: '', nota: 'Texto original de la aplicación', original: true }];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <HistoryIcon className="size-4 text-primary" />
          Historial
        </CardTitle>
        <CardDescription>Cada publicación queda guardada. «Ver» la carga en el editor; «Volver a publicar» la pone en uso al momento.</CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-2 text-xs text-danger">{error}</p>}
        <ul className="divide-y divide-border rounded-md border border-border">
          {filas.map((v) => (
            <li key={v.n} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <span className="w-24 shrink-0 font-medium">{v.original ? 'Original' : `Versión ${v.n}`}</span>
              <span className="min-w-0 flex-1 text-xs text-muted-foreground">
                {!v.original && `${fecha(v.fecha)} · ${v.por}`}
                {v.nota && <span className="block truncate text-foreground/80">{v.nota}</span>}
              </span>
              {v.n === prompt.publicada ? (
                <Badge>En uso</Badge>
              ) : (
                <span className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => onVer(v.texto)}>
                    Ver
                  </Button>
                  <Button size="sm" variant="outline" disabled={ocupado !== null} onClick={() => void restaurar(v.n)}>
                    {ocupado === v.n && <Loader2Icon className="animate-spin" />}
                    Volver a publicar
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
