# syntax=docker/dockerfile:1
# Exact base image (tag + multi-arch index digest). Update both together.
FROM node:24.24.0-alpine3.25@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f

WORKDIR /app

# Application code stays root-owned and read-only for the runtime user; only /data
# (the SQLite volume) is writable.
COPY --chown=root:root telemetry-server/ ./telemetry-server/
COPY --chown=root:root admin/ ./admin/
# The admin dashboard shares the public site's logo instead of keeping a duplicate file.
COPY --chown=root:root assets/cat.png ./admin/cat.png

RUN mkdir -p /data && chown node:node /data && chmod 0750 /data \
  && chmod -R a-w /app

USER node

ENV NODE_ENV=production \
    PORT=8081 \
    TELEMETRY_DB_PATH=/data/telemetry.sqlite \
    TELEMETRY_SNAPSHOT_DIR=/data/snapshots \
    TELEMETRY_ADMIN_DIR=/app/admin

EXPOSE 8081

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8081/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "telemetry-server/index.cjs"]
