FROM node:20-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --from=build /app/dist ./dist
# Populated by Cloud Build from web/frontend/dist
COPY frontend-dist ./frontend-dist
ENV FRONTEND_DIST=./frontend-dist
ENV WEB_PORT=8081
EXPOSE 8081
CMD ["node", "dist/index.js"]
