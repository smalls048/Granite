FROM node:24-slim

ENV NODE_ENV=production \
    GRANITE_DATA_DIR=/data \
    GRANITE_HOST=0.0.0.0 \
    GRANITE_PORT=4789

WORKDIR /app
COPY server.mjs ./server.mjs
COPY server-admin ./server-admin
COPY docker-entrypoint.sh /usr/local/bin/granite-sync-entrypoint
RUN chmod 0755 /usr/local/bin/granite-sync-entrypoint \
    && mkdir -p /data \
    && chown -R node:node /data /app

USER node
VOLUME ["/data"]
EXPOSE 4789
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.GRANITE_PORT||4789)+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
ENTRYPOINT ["granite-sync-entrypoint"]

