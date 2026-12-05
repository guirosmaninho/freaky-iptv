FROM node:24-alpine

WORKDIR /app

COPY telemetry-server/ ./telemetry-server/
COPY admin/ ./admin/

RUN mkdir -p /data && chown -R node:node /app /data

USER node

ENV NODE_ENV=production
ENV PORT=8081
ENV TELEMETRY_DB_PATH=/data/telemetry.sqlite
ENV TELEMETRY_ADMIN_DIR=/app/admin

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8081/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "telemetry-server/index.cjs"]
