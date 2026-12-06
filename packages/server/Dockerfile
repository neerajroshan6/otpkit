# Runs the published @otpkitjs/server with all stores available.
#   docker build -t otpkit-server packages/server
#   docker run -p 3000:3000 -e OTPKIT_SECRET=... -e OTPKIT_API_KEY_HASH=... \
#     -v "$PWD/otpkit.config.mjs:/app/otpkit.config.mjs:ro" otpkit-server
FROM node:20-alpine

ENV NODE_ENV=production
WORKDIR /app

ARG OTPKIT_VERSION=0.1.0
RUN npm install --omit=dev --no-audit --no-fund \
      @otpkitjs/server@${OTPKIT_VERSION} \
      @otpkitjs/store-redis@${OTPKIT_VERSION} ioredis@5.6.1 \
      @otpkitjs/store-sequelize@${OTPKIT_VERSION} sequelize@6.37.7 pg@8.16.0 pg-hstore@2.3.4 \
  && npm cache clean --force

# Mount your config (with a real SMS provider) at /app/otpkit.config.mjs; examples/ has a template.
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node", "node_modules/@otpkitjs/server/dist/cli.js", "start", "--config", "/app/otpkit.config.mjs"]
