FROM node:24-bookworm-slim

RUN npm install -g pnpm@12.22.0

WORKDIR /app

COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4780 \
    OPENFIELD_DATA_DIR=/data

RUN mkdir -p /data && chown -R node:node /data

USER node
EXPOSE 4780
VOLUME ["/data"]

CMD ["node", "server/index.ts"]
