FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/
COPY prisma ./prisma/
COPY pilot_pack ./pilot_pack/

RUN npm install

FROM base AS client-build
COPY client ./client
RUN npm run build --workspace=client

FROM base AS server
COPY server ./server
RUN npx prisma generate --schema=prisma/schema.prisma
RUN npm run build --workspace=server
EXPOSE 4000
CMD ["npm", "run", "start", "--workspace=server"]

FROM nginx:alpine AS client
ENV BACKEND_URL=http://dellivery-rescue-api:10000
COPY client/nginx.conf /etc/nginx/templates/default.conf.template
COPY --from=client-build /app/client/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]

FROM base AS app
COPY server ./server
COPY --from=client-build /app/client/dist ./client/dist
RUN npx prisma generate --schema=prisma/schema.prisma
RUN npm run build --workspace=server
EXPOSE 4000
CMD ["sh", "-c", "npm run db:push && npm run db:seed && npm run start --workspace=server"]
