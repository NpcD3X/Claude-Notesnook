# Claude Notesnook, Node 22 on Alpine. No dependencies, so there is no install
# step and the image stays small.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787

COPY package.json ./
COPY src ./src

USER node
EXPOSE 8787

CMD ["node", "src/adapters/node.js"]
