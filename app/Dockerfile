FROM node:22-alpine AS build
WORKDIR /srv
COPY app/package.json app/package-lock.json ./
RUN npm ci
COPY app/ .
RUN npm run build

FROM nginx:1.28-alpine
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
COPY nginx/proxy-common.conf /etc/nginx/proxy-common.conf
COPY --from=build /srv/dist /usr/share/nginx/html
