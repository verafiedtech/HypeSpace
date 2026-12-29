FROM node:22-slim
RUN npm install -g pnpm@10.28.0
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile \
 && NODE_ENV=production pnpm --filter @workspace/hypespace run build \
 && pnpm --filter @workspace/api-server run build \
 && mkdir -p public/campaign-images && chown -R node:node public
USER node
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
CMD ["node", "--enable-source-maps", "artifacts/api-server/dist/index.mjs"]
