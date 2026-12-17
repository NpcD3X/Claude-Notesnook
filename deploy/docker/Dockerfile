# Claude Notesnook, Node 22 on Alpine. No dependencies, so there is no install
# step and the image stays small.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV STORAGE_DIR=/data

COPY package.json ./
COPY src ./src

# OAuth state lives here; the node user must be able to write it.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data

USER node
EXPOSE 8787
VOLUME ["/data"]

CMD ["node", "src/adapters/node.js"]
