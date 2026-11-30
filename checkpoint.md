# Checkpoint: problemas por resolver

> Estado al **29/11/2026**. Fases 1 y 2 terminadas; la fase 3 está en pausa.
> Revisión con Playwright: 0 fallos pendientes en los 6 pasos, el panel y 5 tamaños de pantalla. Los 5 fallos encontrados ya están corregidos (ver el final).
> 13 commits locales sin subir a GitHub.

Leyenda: 🔴 hay que resolverlo antes de publicar · 🟠 importante · 🟡 detalle menor · ⏸ fase pendiente

---

## 🔴 Antes de publicar la web

### 1. Cualquiera puede gastar tu saldo de OpenRouter
- **Qué pasa:** las rutas de pago (`/api/analizar` y `/api/redibujar`) no piden cuenta ni tienen límite de peticiones. Quien tenga la dirección de la web podría lanzar análisis y redibujos sin parar, y los pagas tú.
- **Dónde:** `web-ui/server/app.ts`, función `prepararPeticionIA` y rutas `/analizar` y `/redibujar`.
- **Cómo comprobarlo:** sin iniciar sesión, enviar una imagen a `/api/analizar`: responde y cobra.
- **Propuesta:** se resuelve con la fase 3 (cuentas de cliente) y la 4 (créditos). Hasta entonces, como mínimo un límite por IP y por día.

### 2. Claves expuestas
- **Qué pasa:** el token de GitHub (con muchos permisos) y la clave de OpenRouter se escribieron en el chat. El token también está en texto plano en `subida_commit.md`.
- **Dónde:** `subida_commit.md` (raíz del proyecto, fuera de Git) y `web-ui/.env`.
- **Propuesta:** revocar los dos y crear otros nuevos. El token de GitHub, solo con permiso para este repositorio.

### 3. La clave de OpenRouter no tiene límite de gasto
- **Dónde:** Panel de desarrollador → Proveedor de IA → «Probar ahora» muestra «Límite de gasto: Sin límite».
- **Propuesta:** poner un límite mensual en openrouter.ai → Keys.

### ~~4. La cuenta de administrador de pruebas sigue existiendo~~ ✅ Resuelto
- Borrada, con sus sesiones y su contraseña. Las pruebas usan ahora una **cuenta temporal** que se crea al empezar y se borra al terminar (`/api/dev/cuenta-pruebas`). Esa ruta solo existe con `npx vite` y responde solo a este mismo PC; en el servidor no existe.

### ~~5. No hay arranque para producción~~ ✅ Resuelto
- `web-ui/server/produccion.ts`, `Dockerfile` y `DESPLIEGUE.md` (guía de Easypanel). Los datos pasaron de archivos JSON a **PostgreSQL**: en el servidor, el servicio Postgres de Easypanel; en este PC, PGlite en `datos/_sistema/postgres`, sin instalar nada.

### 5b. La imagen Docker no se ha construido nunca 🟠
- **Qué pasa:** en este PC no hay Docker, así que la primera construcción real será en Easypanel. Sí se probó el servidor de producción con PGlite y con el driver real de Postgres (`pg`).
- **Cómo comprobarlo:** Deploy en Easypanel y mirar los Logs (ver `DESPLIEGUE.md`).

---

## 🟠 Importantes

### 6. Vectorizar un logo complejo tarda más de un minuto
- **Qué pasa:** el logo CNV (13 colores, unos 18.000 nodos) tardó **70 s**; el de ejemplo, unos 3 s. Durante la espera solo aparece «Vectorizando…», sin progreso y sin opción de cancelar.
- **Dónde:** `web-ui/src/vectorizer.worker.ts` (motor) y el paso 6 en `web-ui/src/App.tsx`.
- **Cómo comprobarlo:** sube `2.png` (CNV), recorre los pasos hasta Vectorizar y mide el tiempo.
- **Propuesta:** medirlo en tu PC; mostrar progreso o tiempo estimado; añadir un botón «Cancelar»; probar con menos resolución de trazado.

### 7. Los proyectos solo viven en el navegador
- **Qué pasa:** se guardan en el navegador (IndexedDB). Si el cliente borra los datos o cambia de equipo, los pierde. El servidor solo guarda copias de lo pagado. Ya hay PostgreSQL en el servidor: queda por crear las tablas de proyectos en la fase 3.
- **Dónde:** `web-ui/src/proyectos.ts`.
- **Propuesta:** fase 3 (proyectos en el servidor, ligados a la cuenta del cliente).

### 8. El precio estimado del redibujo está fijo en el código (lo ve solo el admin)
- **Qué pasa:** la estimación «≈ 0.043 $» usa los precios de Seedream 5.5 escritos a mano. Si cambias el modelo en el panel, la estimación ya no es correcta.
- **Dónde:** `web-ui/src/redraw.ts:55` (`costeEstimado`).
- **Propuesta:** usar el precio real del modelo elegido, que el panel ya consulta (`/admin/modelos/precio`).

### 9. Mensaje engañoso cuando la imagen está dañada
- **Qué pasa:** con una imagen rota, el cliente lee «Comprueba tu conexión e inténtalo de nuevo», pero la conexión está bien: el problema es la imagen.
- **Dónde:** `web-ui/server/app.ts`, función `mensajeParaCliente` (los errores 400 caen en el mensaje genérico de conexión).
- **Cómo comprobarlo:** cambia la extensión de un archivo de texto a `.png` y súbelo.
- **Propuesta:** distinguir «No se pudo leer esta imagen. Prueba con otra (PNG o JPG).».

---

## 🟡 Detalles menores

### 10. Textos que aún hablan del `.env` (lo ve solo el admin)
- **Dónde:**
  - `web-ui/src/AnalysisPanel.tsx:228`: «Falta OPENROUTER_API_KEY en web-ui/.env…».
  - `web-ui/server/analyze.ts:249`: «La clave de OpenRouter no es válida (revisa web-ui/.env)».
- **Propuesta:** que digan «Panel de desarrollador → Proveedor de IA», porque la clave ya se gestiona allí.

### 11. Dos sitios para elegir el modelo de análisis (solo admin)
- **Qué pasa:** el panel «Modelos» tiene la lista real de OpenRouter, pero en el paso Analizar el selector del admin tiene una lista fija de 3 modelos Claude.
- **Dónde:** `web-ui/src/analysis.ts` (`modelos`).
- **Propuesta:** quitar ese selector o alimentarlo desde la misma lista del panel.

### 12. En el móvil el lienzo queda pequeño en Redibujar y Limpiar
- **Qué pasa:** con la tira de versiones y el panel, la imagen ocupa poca altura. Funciona, pero es justo.
- **Propuesta:** en el móvil, plegar el panel bajo un botón «Ajustes». Prioridad baja: el público son diseñadores con ordenador.

### 13. Aviso de compilación por tamaño
- **Qué pasa:** `npm run build` avisa de que un bloque de JavaScript pasa de 500 KB.
- **Propuesta:** cargar el panel de desarrollador y el Estudio solo cuando se abren (`import()` dinámico).

### 14. Aviso en la consola de desarrollo (inofensivo)
- **Qué pasa:** «Encountered a script tag while rendering React component». Lo produce la librería de temas (next-themes) con React 19. No afecta al funcionamiento.

---

## ⏸ Fases pendientes

- [ ] **Fase 3 (en pausa):** cuentas de cliente, proyectos en el servidor, «Reportar un problema». Resuelve los puntos 1 y 7.
- [ ] **Fase 4:** cobros (pasarela de pago, posiblemente desde Perú).
- [ ] **Fase 5:** publicación (hosting, arranque de producción, HTTPS). Resuelve el punto 5; al hacerla, borrar la cuenta de pruebas (punto 4).
- [ ] **Sin empezar (no pedidas aún):** herramienta de textos (fuentes, texto curvo) y tabla para sublimación.
- [ ] Subir a GitHub los 13 commits pendientes.

---

## ✅ Resuelto en la revisión con Playwright

| Fallo | Dónde estaba |
|---|---|
| La rueda del ratón no hacía zoom en Analizar, Redibujar y Vectorizar | `web-ui/src/Visor.tsx` |
| El doble clic y el arrastre del lienzo no funcionaban | `web-ui/src/Visor.tsx` |
| Limpiar no reajustaba la imagen al cambiar el tamaño de la ventana | `web-ui/src/Estudio.tsx` |
| Un «Volver a analizar» fallido bloqueaba el paso siguiente | `web-ui/src/AnalysisPanel.tsx` |
| En la tablet vertical, la cabecera tapaba el texto del paso | `web-ui/src/App.tsx` |

Pruebas automáticas (repetibles): `qa-cliente.mjs`, `qa-herramientas.mjs` y `qa-panel.mjs`, en la carpeta temporal de la sesión.
