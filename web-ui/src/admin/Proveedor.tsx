import React, { FormEvent, useCallback, useEffect, useState } from 'react';
import { CheckCircle2Icon, KeyRoundIcon, Loader2Icon, PlugZapIcon, WalletIcon } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

import {
  type EstadoProveedor,
  type InfoClave,
  type Saldo,
  estadoProveedor,
  guardarClaveGestion,
  guardarClaveIA,
  leerSaldo,
  probarConexion,
  quitarClaveGestion,
  quitarClaveIA,
} from './api';
import { Dato } from './piezas';

const dolares = (n: number | null) => (n === null ? '—' : `${n.toFixed(2)} $`);
const fecha = (ms: number | null) => (ms ? new Date(ms).toLocaleString() : '—');
const mensaje = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Developer panel → AI provider: the key (encrypted), a connection test and the balance. */
export default function Proveedor() {
  const [estado, setEstado] = useState<EstadoProveedor | null>(null);
  const [error, setError] = useState<string | null>(null);

  const recargar = useCallback(() => {
    estadoProveedor()
      .then(setEstado)
      .catch((e) => setError(mensaje(e)));
  }, []);
  useEffect(recargar, [recargar]);

  if (error) return <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>;
  if (!estado) return <Loader2Icon className="size-5 animate-spin text-muted-foreground" />;

  return (
    <div className="space-y-6">
      <ClaveIA estado={estado} onCambio={recargar} />
      <ProbarConexion />
      <SaldoCuenta estado={estado} onCambio={recargar} />
    </div>
  );
}

function ClaveIA({ estado, onCambio }: { estado: EstadoProveedor; onCambio: () => void }) {
  const [clave, setClave] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'error'; texto: string } | null>(null);

  async function guardar(evento: FormEvent) {
    evento.preventDefault();
    setEnviando(true);
    setAviso(null);
    try {
      const r = await guardarClaveIA(clave);
      setClave('');
      setAviso({ tipo: 'ok', texto: `Clave verificada y guardada cifrada (…${r.fin}). Ya se usa en todos los análisis y redibujos.` });
      onCambio();
    } catch (e) {
      setAviso({ tipo: 'error', texto: mensaje(e) });
    } finally {
      setEnviando(false);
    }
  }

  async function quitar() {
    const aviso = estado.hayClaveEnv
      ? '¿Quitar la clave del panel? Se volverá a usar la del archivo .env.'
      : '¿Quitar la clave? No queda ninguna otra: el análisis y el redibujo dejarán de funcionar hasta que añadas una.';
    if (!window.confirm(aviso)) return;
    await quitarClaveIA().catch((e) => setAviso({ tipo: 'error', texto: mensaje(e) }));
    onCambio();
  }

  const c = estado.clave;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRoundIcon className="size-4 text-primary" />
          Clave de OpenRouter
        </CardTitle>
        <CardDescription>La que usan el análisis y el redibujo. Se guarda cifrada y nunca se envía al navegador.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Dato etiqueta="Clave en uso">
            {c ? <span className="font-mono">sk-or-…{c.fin}</span> : <Badge variant="destructive">Ninguna</Badge>}
          </Dato>
          <Dato etiqueta="Origen">
            {!c ? '—' : c.origen === 'panel' ? <Badge>Guardada en el panel (cifrada)</Badge> : <Badge variant="secondary">Archivo .env</Badge>}
          </Dato>
          {c?.origen === 'panel' && (
            <Dato etiqueta="Última modificación">
              {fecha(c.fecha)}
              {c.por && <span className="text-muted-foreground"> · {c.por}</span>}
            </Dato>
          )}
        </div>

        <form onSubmit={(e) => void guardar(e)} className="space-y-3">
          <Field>
            <FieldLabel htmlFor="clave-ia">{c ? 'Cambiar por una clave nueva' : 'Añadir clave'}</FieldLabel>
            <Input
              id="clave-ia"
              type="password"
              autoComplete="off"
              placeholder="sk-or-v1-…"
              value={clave}
              onChange={(e) => setClave(e.target.value)}
            />
            <FieldDescription>Se comprueba con OpenRouter antes de guardarla: una clave mal copiada no llega a usarse.</FieldDescription>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={enviando || !clave.trim()}>
              {enviando && <Loader2Icon className="animate-spin" />}
              Guardar y verificar
            </Button>
            {c?.origen === 'panel' && (
              <Button type="button" variant="ghost" onClick={() => void quitar()}>
                {estado.hayClaveEnv ? 'Quitar del panel (usar la del .env)' : 'Quitar clave'}
              </Button>
            )}
          </div>
        </form>

        {aviso && (
          <Alert variant={aviso.tipo === 'error' ? 'destructive' : 'default'}>
            {aviso.tipo === 'ok' && <CheckCircle2Icon className="text-success" />}
            <AlertDescription>{aviso.texto}</AlertDescription>
          </Alert>
        )}
      </CardContent>
    </Card>
  );
}

function ProbarConexion() {
  const [info, setInfo] = useState<InfoClave | null>(null);
  const [probando, setProbando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function probar() {
    setProbando(true);
    setError(null);
    try {
      setInfo(await probarConexion());
    } catch (e) {
      setInfo(null);
      setError(mensaje(e));
    } finally {
      setProbando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <PlugZapIcon className="size-4 text-primary" />
          Probar conexión
        </CardTitle>
        <CardDescription>Comprueba que la clave en uso funciona y muestra su límite de gasto y consumo. No cuesta nada.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Button variant="outline" onClick={() => void probar()} disabled={probando}>
          {probando && <Loader2Icon className="animate-spin" />}
          Probar ahora
        </Button>
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        {info && (
          <div>
            <Dato etiqueta="Resultado">
              <span className="text-success">Conectado · {info.ms} ms</span>
            </Dato>
            <Dato etiqueta="Nombre de la clave">{info.etiqueta ?? '—'}</Dato>
            <Dato etiqueta="Límite de gasto">{info.limite === null ? 'Sin límite' : dolares(info.limite)}</Dato>
            <Dato etiqueta="Consumido con esta clave">{dolares(info.usado)}</Dato>
            {info.limite !== null && <Dato etiqueta="Le queda">{dolares(info.restante)}</Dato>}
            <Dato etiqueta="Tipo">{info.gratuita ? 'Gratuita (con límites)' : 'De pago'}</Dato>
            {info.limite === null && (
              <p className="mt-2 text-xs text-warning">
                Recomendado: pon un límite de gasto a esta clave en openrouter.ai → Keys, para que un error nunca dispare la factura.
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function SaldoCuenta({ estado, onCambio }: { estado: EstadoProveedor; onCambio: () => void }) {
  const [clave, setClave] = useState('');
  const [saldo, setSaldo] = useState<Saldo | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function accion(fn: () => Promise<unknown>) {
    setCargando(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(mensaje(e));
    } finally {
      setCargando(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <WalletIcon className="size-4 text-primary" />
          Saldo de la cuenta <Badge variant="secondary">Opcional</Badge>
        </CardTitle>
        <CardDescription>
          Para ver el saldo de OpenRouter hace falta una «management key» (se crea en openrouter.ai → Settings → Management keys). Solo
          se usa para leer el saldo.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {estado.gestion ? (
          <>
            <Dato etiqueta="Clave de gestión">
              <span className="font-mono">sk-or-…{estado.gestion.fin}</span>
            </Dato>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={cargando} onClick={() => void accion(async () => setSaldo(await leerSaldo()))}>
                {cargando && <Loader2Icon className="animate-spin" />}
                Ver saldo
              </Button>
              <Button
                variant="ghost"
                disabled={cargando}
                onClick={() =>
                  void accion(async () => {
                    await quitarClaveGestion();
                    setSaldo(null);
                    onCambio();
                  })
                }
              >
                Quitar clave de gestión
              </Button>
            </div>
            {saldo && (
              <div>
                <Dato etiqueta="Créditos comprados">{dolares(saldo.total)}</Dato>
                <Dato etiqueta="Consumido">{dolares(saldo.usado)}</Dato>
                <Dato etiqueta="Saldo disponible">
                  <span className={saldo.saldo < 2 ? 'font-semibold text-danger' : 'font-semibold'}>{dolares(saldo.saldo)}</span>
                </Dato>
              </div>
            )}
          </>
        ) : (
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void accion(async () => {
                const r = await guardarClaveGestion(clave);
                setClave('');
                setSaldo(r.detalle);
                onCambio();
              });
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              placeholder="sk-or-v1-… (management key)"
              value={clave}
              onChange={(e) => setClave(e.target.value)}
              className="max-w-sm"
            />
            <Button type="submit" variant="outline" disabled={cargando || !clave.trim()}>
              {cargando && <Loader2Icon className="animate-spin" />}
              Guardar y ver saldo
            </Button>
          </form>
        )}
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
      </CardContent>
    </Card>
  );
}
