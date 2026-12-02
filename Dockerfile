# Vectorizador: imagen para Easypanel (o cualquier Docker).
#
#   1. wasm  — compila el motor de vectorizado (Rust → WebAssembly)
#   2. web   — compila la web (Vite) y el servidor (esbuild)
#   3. final — solo lo necesario para ejecutar: Node + web compilada + servidor
#
# Variables de entorno: ver DESPLIEGUE.md. Datos (imágenes): volumen en /app/datos.

# ---------------------------------------------------------------- 1. motor
FROM rust:1-slim-bookworm AS wasm
FROM node:20-bookworm-slim   # (o la que tengas)
RUN apt-get update && apt-get install -y ca-certificates curl && rm -rf /var/lib/apt/lists/*
RUN apt-get update \
 && apt-get install -y --no-install-recommends pkg-config libssl-dev \
 && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown
# Debe coincidir exactamente con la versión de wasm-bindgen de Cargo.lock.
ARG WASM_BINDGEN_VERSION=0.2.106
RUN cargo install wasm-bindgen-cli --version ${WASM_BINDGEN_VERSION} --locked
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY png2svg ./png2svg
RUN cargo build -p png2svg-core --target wasm32-unknown-unknown --release --no-default-features \
 && wasm-bindgen --target web --out-dir /pkg target/wasm32-unknown-unknown/release/png2svg_core.wasm

# ---------------------------------------------------------------- 2. web y servidor
FROM node:24-bookworm-slim AS web
WORKDIR /app/web-ui
COPY web-ui/package.json web-ui/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web-ui/ ./
COPY --from=wasm /pkg ./src/pkg
RUN npm run build:only

# ---------------------------------------------------------------- 3. final
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    PORT=3000 \
    VECTORIZADOR_DATOS=/app/datos
WORKDIR /app/web-ui
COPY web-ui/package.json web-ui/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=web /app/web-ui/dist ./dist
COPY --from=web /app/web-ui/dist-server ./dist-server
COPY web-ui/scripts/crear-admin.mjs ./scripts/crear-admin.mjs
# Runs as the image's default user: Easypanel volumes can be mounted owned by
# root, and the app must be able to write the paid images there.
RUN mkdir -p /app/datos
VOLUME ["/app/datos"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/estado').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist-server/servidor.mjs"]
