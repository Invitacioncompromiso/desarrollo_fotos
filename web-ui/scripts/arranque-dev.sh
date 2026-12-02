#!/bin/sh
# Arranque del modo desarrollo (Dockerfile.dev). Tus archivos están en el
# volumen: solo se clonan de GitHub la primera vez, después nunca se tocan.
set -e
DIR=/root/sistemas/desarrollo_fotos

if [ ! -d "$DIR/.git" ]; then
  echo "Primera vez: clonando $REPO_URL en $DIR"
  git clone "$REPO_URL" "$DIR"
fi

cd "$DIR/web-ui"
# Desarrollo siempre, aunque Easypanel defina NODE_ENV=production
# (con production, npm no instalaría Vite).
export NODE_ENV=development
npm install --include=dev --no-audit --no-fund

exec npm run dev -- --host 0.0.0.0 --port "${PORT:-3000}" --strictPort
