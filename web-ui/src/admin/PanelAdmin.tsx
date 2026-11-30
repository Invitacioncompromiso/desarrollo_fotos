import React, { FormEvent, useEffect, useState } from 'react';
import clsx from 'clsx';
import {
  ActivityIcon,
  ArrowLeftIcon,
  BrainCircuitIcon,
  FileTextIcon,
  KeyRoundIcon,
  Loader2Icon,
  LockIcon,
  LogOutIcon,
  PaletteIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  TerminalIcon,
} from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { SettingsLayout, type SettingsNavItem } from '@/components/ui/settings-layout';
import { ThemeToggle } from '@/components/ui/theme-toggle';

import { type ResumenServidor, type UsuarioAdmin, entrar, resumen, salir, sesionActual } from './api';
import Modelos from './Modelos';
import Apariencia from './Apariencia';
import Prompts from './Prompts';
import Registro from './Registro';
import ValoresPorDefecto from './Valores';
import Proveedor from './Proveedor';
import { Dato } from './piezas';

const SECCIONES: (SettingsNavItem & { fase?: string; detalle?: string })[] = [
  { href: '#general', title: 'General', description: 'Cuenta y servidor', icon: <SettingsIcon /> },
  {
    href: '#proveedor',
    title: 'Proveedor de IA',
    description: 'Clave y conexión',
    icon: <KeyRoundIcon />,
    detalle: 'Clave de OpenRouter guardada cifrada, prueba de conexión, límite y consumo de la clave, saldo de la cuenta.',
  },
  {
    href: '#modelos',
    title: 'Modelos',
    description: 'Análisis y redibujo',
    icon: <BrainCircuitIcon />,
    detalle: 'Elegir el modelo del análisis y el del redibujo desde la lista real de OpenRouter, con sus precios.',
  },
  {
    href: '#prompts',
    title: 'Prompts',
    description: 'Instrucciones a la IA',
    icon: <FileTextIcon />,
    detalle: 'Editar las instrucciones (análisis, redibujo fiel, creativo, fotos…) con historial de versiones y prueba con una imagen antes de publicar.',
  },
  {
    href: '#valores',
    title: 'Valores por defecto',
    description: 'Redibujo, limpieza, trazado',
    icon: <SlidersHorizontalIcon />,
    detalle: 'Con qué empieza cada proyecto nuevo: redibujo, limpieza y trazado.',
  },
  {
    href: '#registro',
    title: 'Registro y fallos',
    description: 'Errores y gasto',
    icon: <ActivityIcon />,
    detalle: 'Gasto por día y por modelo, fallos recientes con su causa real y cambios hechos en este panel.',
  },
  {
    href: '#apariencia',
    title: 'Apariencia',
    description: 'Tema y marca',
    icon: <PaletteIcon />,
    detalle: 'Nombre, lema, logo y color de acento de la web, y el tema para quien aún no ha elegido claro u oscuro.',
  },
];

/**
 * The developer panel: sign-in for the administrator, then the settings
 * sections. Every request is checked again on the server (role "admin"), so
 * this screen is convenience, not the security boundary.
 */
export default function PanelAdmin({ onVolver, onSesion }: { onVolver: () => void; onSesion: (usuario: UsuarioAdmin | null) => void }) {
  const [cargando, setCargando] = useState(true);
  const [usuario, setUsuario] = useState<UsuarioAdmin | null>(null);
  const [hayAdmin, setHayAdmin] = useState(true);
  const [seccion, setSeccion] = useState('#general');

  useEffect(() => {
    sesionActual()
      .then((s) => {
        setUsuario(s.usuario);
        setHayAdmin(s.hayAdmin);
        onSesion(s.usuario);
      })
      .catch(() => setUsuario(null))
      .finally(() => setCargando(false));
  }, [onSesion]);

  async function cerrarSesion() {
    await salir().catch(() => undefined);
    setUsuario(null);
    onSesion(null);
  }

  const actual = SECCIONES.find((s) => s.href === seccion) ?? SECCIONES[0];

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-border bg-card px-2 sm:px-3">
        <Button variant="ghost" size="sm" onClick={onVolver} aria-label="Volver a la aplicación">
          <ArrowLeftIcon />
          <span className="hidden sm:inline">Volver a la aplicación</span>
        </Button>
        <div className="mx-1 h-6 w-px bg-border" aria-hidden="true" />
        <span className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <TerminalIcon className="size-4 shrink-0 text-primary" />
          <span className="truncate">Panel de desarrollador</span>
        </span>
        <div className="ms-auto flex items-center gap-1">
          <ThemeToggle variant="dropdown" />
          {usuario && (
            <Button variant="ghost" size="sm" onClick={() => void cerrarSesion()}>
              <LogOutIcon />
              <span className="hidden sm:inline">Cerrar sesión</span>
            </Button>
          )}
        </div>
      </header>

      {cargando ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          <Loader2Icon className="size-5 animate-spin" />
        </div>
      ) : !usuario ? (
        <main className="min-h-0 flex-1 overflow-auto">
          <Acceso
            hayAdmin={hayAdmin}
            onEntrar={(u) => {
              setUsuario(u);
              onSesion(u);
            }}
          />
        </main>
      ) : (
        // Same shape as the app: the section list stays put on the left, and
        // only the section itself scrolls.
        <div className="flex min-h-0 flex-1">
          <aside className="hidden w-64 shrink-0 flex-col overflow-y-auto overscroll-contain border-e border-border bg-card md:flex">
            <div className="border-b border-border px-4 py-3">
              <h2 className="text-sm font-semibold">Ajustes del sistema</h2>
              <p className="text-xs text-muted-foreground">Lo que hay detrás de la web.</p>
            </div>
            <nav aria-label="Ajustes" className="flex flex-col gap-0.5 p-2">
              {SECCIONES.map((s) => {
                const activa = s.href === seccion;
                return (
                  <button
                    key={s.href}
                    type="button"
                    aria-current={activa ? 'page' : undefined}
                    onClick={() => setSeccion(s.href)}
                    className={clsx(
                      'relative flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-start transition focus-ring [&_svg]:mt-0.5 [&_svg]:size-4 [&_svg]:shrink-0',
                      activa ? 'bg-brand-muted text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    {activa && <span className="absolute inset-y-2 -start-2 w-1 rounded-full bg-primary" aria-hidden="true" />}
                    {s.icon}
                    <span className="min-w-0 flex-1">
                      <span className={clsx('flex items-center gap-1.5 text-sm', activa ? 'font-medium' : 'text-foreground/90')}>
                        {s.title}
                        {s.fase && <span className="rounded-sm bg-muted px-1 text-[10px] font-normal text-muted-foreground">{s.fase}</span>}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">{s.description}</span>
                    </span>
                  </button>
                );
              })}
            </nav>
          </aside>

          <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-4xl px-4 py-6 sm:px-8">
              <SettingsLayout
                title={actual.title}
                description={actual.detalle ?? actual.description}
                nav={SECCIONES}
                activeHref={seccion}
                onNavigate={setSeccion}
                sectionsInSidebar
              >
                {seccion === '#general' ? (
                  <General usuario={usuario} />
                ) : seccion === '#proveedor' ? (
                  <Proveedor />
                ) : seccion === '#modelos' ? (
                  <Modelos />
                ) : seccion === '#prompts' ? (
                  <Prompts />
                ) : seccion === '#valores' ? (
                  <ValoresPorDefecto />
                ) : seccion === '#registro' ? (
                  <Registro />
                ) : seccion === '#apariencia' ? (
                  <Apariencia />
                ) : (
                  <Proximamente seccion={actual} />
                )}
              </SettingsLayout>
            </div>
          </main>
        </div>
      )}
    </div>
  );
}

function Acceso({ hayAdmin, onEntrar }: { hayAdmin: boolean; onEntrar: (u: UsuarioAdmin) => void }) {
  const [email, setEmail] = useState('');
  const [contrasena, setContrasena] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function enviar(evento: FormEvent) {
    evento.preventDefault();
    setEnviando(true);
    setError(null);
    try {
      onEntrar((await entrar(email, contrasena)).usuario);
    } catch (causa) {
      setError(causa instanceof Error ? causa.message : String(causa));
      setContrasena('');
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm space-y-4">
        <div className="flex flex-col items-center text-center">
          <span className="mb-3 flex size-11 items-center justify-center rounded-full bg-brand-muted text-primary">
            <LockIcon className="size-5" />
          </span>
          <h1 className="text-lg font-semibold">Acceso de administrador</h1>
          <p className="mt-1 text-sm text-muted-foreground">Solo para quien gestiona la web.</p>
        </div>

        {!hayAdmin && (
          <Alert>
            <TerminalIcon />
            <AlertTitle>Aún no hay cuenta de administrador</AlertTitle>
            <AlertDescription>
              Créala en una terminal, dentro de la carpeta <code>web-ui</code>:
              <code className="mt-1 block rounded-sm bg-muted px-2 py-1 font-mono text-xs text-foreground">node scripts/crear-admin.mjs</code>
            </AlertDescription>
          </Alert>
        )}

        <Card>
          <CardContent>
            <form onSubmit={(e) => void enviar(e)}>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="admin-email">Correo</FieldLabel>
                  <Input
                    id="admin-email"
                    type="email"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="admin-contrasena">Contraseña</FieldLabel>
                  <Input
                    id="admin-contrasena"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={contrasena}
                    onChange={(e) => setContrasena(e.target.value)}
                  />
                </Field>
                {error && (
                  <Alert variant="destructive">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}
                <Button type="submit" disabled={enviando || !email || !contrasena} className="w-full">
                  {enviando && <Loader2Icon className="animate-spin" />}
                  Entrar
                </Button>
              </FieldGroup>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function General({ usuario }: { usuario: UsuarioAdmin }) {
  const [datos, setDatos] = useState<ResumenServidor | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    resumen()
      .then(setDatos)
      .catch((causa) => setError(causa instanceof Error ? causa.message : String(causa)));
  }, []);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Tu cuenta</CardTitle>
          <CardDescription>La cuenta con la que has entrado al panel.</CardDescription>
        </CardHeader>
        <CardContent>
          <Dato etiqueta="Nombre">{usuario.nombre}</Dato>
          <Dato etiqueta="Correo">{usuario.email}</Dato>
          <Dato etiqueta="Rol">
            <Badge>Administrador</Badge>
          </Dato>
          <p className="mt-3 text-xs text-muted-foreground">
            Para cambiar la contraseña: <code className="font-mono">node scripts/crear-admin.mjs</code> con el mismo correo (en este PC, con la web cerrada; en el servidor, desde la consola de Easypanel).
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Servidor</CardTitle>
          <CardDescription>Estado actual. Todo funciona en local, sin base de datos.</CardDescription>
        </CardHeader>
        <CardContent>
          {error && <p className="text-sm text-danger">{error}</p>}
          {!datos && !error && <Loader2Icon className="size-4 animate-spin text-muted-foreground" />}
          {datos && (
            <>
              <Dato etiqueta="Clave de OpenRouter">
                {datos.claveOpenRouter ? (
                  <span className="font-mono">
                    sk-or-{datos.claveOpenRouter}
                    <span className="ms-1.5 text-xs text-muted-foreground">({datos.origenClave === 'panel' ? 'del panel' : 'del .env'})</span>
                  </span>
                ) : (
                  <Badge variant="destructive">Sin clave: añádela en Proveedor de IA</Badge>
                )}
              </Dato>
              <Dato etiqueta="Modelo de análisis">
                <span className="font-mono text-xs">{datos.modeloAnalisis}</span>
              </Dato>
              <Dato etiqueta="Modelo de redibujo">
                <span className="font-mono text-xs">{datos.modeloRedibujo}</span>
              </Dato>
              <Dato etiqueta="Node.js">{datos.node}</Dato>
              <Dato etiqueta="Servidor activo desde">{new Date(datos.activoDesde).toLocaleString()}</Dato>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Proximamente({ seccion }: { seccion: (typeof SECCIONES)[number] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {seccion.title}
          {seccion.fase && <Badge variant="secondary">Fase {seccion.fase}</Badge>}
        </CardTitle>
        <CardDescription>{seccion.description}</CardDescription>
      </CardHeader>
      <CardContent>
        <p className="text-sm text-muted-foreground">{seccion.detalle}</p>
      </CardContent>
    </Card>
  );
}
