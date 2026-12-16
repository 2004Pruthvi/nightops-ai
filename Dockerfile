FROM node:22.18.0-bookworm-slim
WORKDIR /app
COPY --chown=node:node . .
RUN chown node:node /app
USER node
RUN npm ci
RUN npm run build
EXPOSE 4310
CMD ["node", "apps/api/dist/server.js"]
