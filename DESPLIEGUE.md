# Instalar el Vectorizador en Easypanel

Para tu servidor local (`192.168.1.45`). Se crean dos servicios en el proyecto **photo_app**: la base de datos **Postgres** y la **app**, que Easypanel construye desde GitHub con el `Dockerfile` de este repositorio.

> ⚠️ **Solo red local por ahora.** Las rutas de pago (analizar y redibujar) aún no piden cuenta (ver `checkpoint.md`, punto 1). No añadas un dominio público ni abras el puerto en el router hasta terminar la fase 3.

---

## 0. Antes de empezar: la clave maestra

Cifra la clave de OpenRouter que guardes desde el panel. Genérala una vez en tu PC:

```
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

**Guárdala en un sitio seguro.** Si la pierdes o la cambias, las claves guardadas en el panel dejan de funcionar y hay que volver a pegarlas.

---

## 1. Servicio Postgres

1. En **photo_app** → **+ Service** → **Postgres**.
2. Nombre: `postgres` → **Create**.
3. Abre el servicio y copia la **Internal Connection URL**. Tiene esta forma:
   `postgres://postgres:CONTRASEÑA@photo_app_postgres:5432/photo_app`

---

## 2. Servicio de la app

1. En **photo_app** → **+ Service** → **App**. Nombre: `vectorizador` → **Create**.

2. **Source**, una de estas dos opciones:
   - **GitHub**: propietario `Invitacioncompromiso`, repositorio `desarrollo_fotos`, rama `main`, ruta `/`.
   - O **Git**: URL `https://github.com/Invitacioncompromiso/desarrollo_fotos.git`, rama `main`.

3. **Build** → **Dockerfile**, archivo `Dockerfile`.

4. **Environment**: pega esto con tus valores.
   ```
   DATABASE_URL=postgres://postgres:CONTRASEÑA@photo_app_postgres:5432/photo_app
   VECTORIZADOR_CLAVE_MAESTRA=la-clave-del-paso-0
   ```
   - `OPENROUTER_API_KEY=sk-or-v1-…` es opcional, porque la clave también se puede guardar desde el panel.
   - No pongas `COOKIE_SEGURA` ni `DETRAS_DE_PROXY`: solo hacen falta con un dominio HTTPS.

5. **Mounts** → **Add Volume**: nombre `datos`, ruta de montaje `/app/datos`.
   Ahí se guardan las imágenes que los clientes ya pagaron; sin el volumen se perderían en cada actualización.

6. **Ports** (para entrar por la red local): **Published** `3000` → **Target** `3000`, protocolo TCP.
   - Si Easypanel creó un dominio por defecto en **Domains**, bórralo para que la app siga siendo solo local.

7. **Deploy**. La **primera vez tarda unos 10–15 minutos**, porque compila el motor en Rust. Las siguientes van más rápido.
   - En **Logs** debe aparecer: `[bd] PostgreSQL (DATABASE_URL)` y `Vectorizador escuchando en http://0.0.0.0:3000`.

---

## 3. Crear tu cuenta de administrador

En el servicio **vectorizador** → **Console** (bash), escribe:

```
node scripts/crear-admin.mjs
```

Pide tu correo, tu nombre y una contraseña de al menos 10 caracteres, que no se ve al escribirla.

---

## 4. Primer uso

1. Abre **http://192.168.1.45:3000**.
2. Menú de usuario → **Panel de desarrollador** → entra con la cuenta del paso 3.
3. **Proveedor de IA** → pega tu clave de OpenRouter → **Guardar y verificar**. Se guarda cifrada en Postgres.
4. **Probar ahora** para confirmar la conexión.

---

## Actualizar

Cada cambio subido a GitHub se instala con **Deploy** en el servicio **vectorizador**, o solo si activas **Auto Deploy**. La base de datos y el volumen `datos` se conservan.

## Copias de seguridad

- **Postgres**: servicio **postgres** → **Backups**. Ahí están cuentas, configuración, instrucciones y registro de gasto.
- **Imágenes**: el volumen `datos`.

## Si algo falla

| Síntoma | Causa probable |
|---|---|
| El build falla en el paso `cargo` | Sin internet en el servidor, o poca memoria (Rust necesita ~2 GB) |
| Logs: `no se pudo abrir la base de datos` | `DATABASE_URL` mal copiada, o el servicio postgres está parado |
| El panel dice «Falta VECTORIZADOR_CLAVE_MAESTRA» | No está en **Environment**; añádela y vuelve a hacer **Deploy** |
| No se puede entrar al panel tras 5 intentos | Bloqueo de 15 minutos por seguridad: espera |
