# Build context is client/ only (see docker-compose.yml).
# NOTE: no lockfile is copied in - the image resolves deps from package.json
# ranges at build time. The root package-lock.json governs local dev installs.
FROM node:22-slim AS build
WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
