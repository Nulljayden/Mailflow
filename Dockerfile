# ---------- build the web UI ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app/ ./
RUN npm run build && npm prune --omit=dev

# ---------- runtime: Postfix + Dovecot + Rspamd + Redis + Mailflow ----------
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN echo "postfix postfix/main_mailer_type select No configuration" | debconf-set-selections \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
      postfix libsasl2-modules \
      dovecot-core dovecot-imapd dovecot-lmtpd dovecot-sieve dovecot-managesieved \
      rspamd redis-server supervisor \
      ca-certificates openssl tzdata gettext-base curl \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 5000 vmail && useradd -u 5000 -g vmail -d /data/mail -M -s /usr/sbin/nologin vmail \
 && rm -f /etc/supervisor/conf.d/*

COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /app/package.json /opt/mailflow/package.json
COPY --from=build /app/node_modules /opt/mailflow/node_modules
COPY --from=build /app/server /opt/mailflow/server
COPY --from=build /app/web/dist /opt/mailflow/web/dist
COPY rootfs/ /

ENV TLS_MODE=acme \
    LOG_LEVEL=info
# 25 = receive mail from the internet, 465/587 = mail apps sending, 993 = mail apps reading,
# 80 = Let's Encrypt + redirect, 443 = webmail. 4190 (Sieve) is optional.
EXPOSE 25 80 443 465 587 993 4190
VOLUME ["/data"]
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s \
  CMD curl -fsk "https://127.0.0.1:${HTTPS_PORT:-443}/healthz" >/dev/null || curl -fs "http://127.0.0.1:${PROXY_HTTP_PORT:-8080}/healthz" >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/mailflow-entrypoint"]
