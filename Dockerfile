FROM node:24-alpine AS builder
WORKDIR /src
COPY package.json package-lock.json ./
# Use only the locked assets. JASSUB's optional online font lookup is disabled.
RUN npm ci --ignore-scripts
COPY tsconfig.json vite.config.ts index.html ./
COPY public ./public
COPY scripts ./scripts
COPY src ./src
RUN npm run typecheck && npm run build

FROM nginxinc/nginx-unprivileged:1.27-alpine
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
ENV SUYORI_CORE_UPSTREAM=core:8080
ENV SUYORI_MEDIA_RELAY_UPSTREAM=media-relay:8082
ENV SUYORI_WORKER_UPSTREAM=worker-ffmpeg:8081
COPY transfer-proxy.conf playback-proxy.conf /etc/nginx/
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=builder /src/dist /usr/share/nginx/html
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
