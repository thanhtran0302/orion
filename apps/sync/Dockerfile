# Orion Sync en conteneur (bundle/compose.yaml). Node lit le TypeScript tel quel : pas d'étape de construction.
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY src ./src
COPY scripts ./scripts
# Le courrier des agents (MAIL_DIR, ticket 50) : au service seul. Le volume « mail » (compose.yaml) prend ces droits.
RUN mkdir -p /srv/orion-courrier && chown node:node /srv/orion-courrier && chmod 700 /srv/orion-courrier
USER node
CMD ["node", "src/server.ts"]
