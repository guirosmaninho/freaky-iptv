# syntax=docker/dockerfile:1
# Exact base image (tag + multi-arch index digest). Update both together.
FROM nginxinc/nginx-unprivileged:1.30.6-alpine3.24@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03

# Peers trusted to send CF-Connecting-IP / CF-IPCountry. Narrow this to the cloudflared
# connector address in production (see README.md).
ENV FREAKY_TRUSTED_PROXY_CIDRS="10.0.0.0/8,172.16.0.0/12,192.168.0.0/16"

USER root
# Files are owned by root and read-only for the unprivileged nginx user (uid 101).
COPY --chown=root:root nginx.conf /etc/nginx/conf.d/default.conf
COPY --chown=root:root nginx/freaky-static-headers.conf nginx/freaky-admin-proxy.conf /etc/nginx/snippets/
COPY --chown=root:root --chmod=0755 nginx/40-freaky-trusted-proxies.sh /docker-entrypoint.d/
COPY --chown=root:root *.html styles.css script.js motion.js robots.txt sitemap.xml /usr/share/nginx/html/
COPY --chown=root:root assets/ /usr/share/nginx/html/assets/
# Pages link CSS and JS as /file?v=<content hash>, so CDN and browser caches never pair a
# new page with an old file. The build fails if a page links one without a version.
RUN set -eu; \
  cd /usr/share/nginx/html; \
  for file in styles.css script.js motion.js; do \
    version="$(sha256sum "$file" | cut -c1-12)"; \
    sed -i "s|\"/$file\"|\"/$file?v=$version\"|g" *.html; \
  done; \
  ! grep -nE '(href|src)="/[^"?]+\.(css|js)"' *.html
RUN chmod -R a+rX,go-w /etc/nginx/snippets /etc/nginx/conf.d/default.conf /usr/share/nginx/html
USER 101

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
