FROM node:24-trixie-slim AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --include=dev

COPY . .
RUN npm run prisma:generate \
    && npm run build \
    && npm prune --omit=dev

FROM node:24-trixie-slim

ENV NODE_ENV=production \
    HANDWRITING_PYTHON_PATH=/opt/handwrite-venv/bin/python \
    HANDWRITING_ENGINE_SCRIPT_PATH=/app/handwriting-engine/worker.py \
    HANDWRITING_TEMPLATE_FONT_PATH=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip python3-venv fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY handwriting-engine/requirements.txt ./handwriting-engine/requirements.txt
RUN python3 -m venv /opt/handwrite-venv \
    && /opt/handwrite-venv/bin/pip install --no-cache-dir -r handwriting-engine/requirements.txt

COPY --from=build --chown=node:node /app/package.json ./package.json
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/handwriting-engine ./handwriting-engine

USER node
CMD ["node", "dist/main.js"]

