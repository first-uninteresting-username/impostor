FROM oven/bun:1.4.5-alpine AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY src ./src
COPY web ./web
RUN bun build --target=bun --production --outdir=dist src/server.ts

FROM oven/bun:1.4.5-alpine
WORKDIR /app
COPY --from=build /app/dist ./
RUN mkdir /data && chown bun:bun /data
USER bun
ENV NODE_ENV=production PORT=3000 DB_PATH=/data/impostor.db
EXPOSE 3000
CMD ["bun", "server.js"]
