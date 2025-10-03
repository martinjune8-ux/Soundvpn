FROM node:18-alpine

# Install wireguard tools + bash for scripts
RUN apk add --no-cache wireguard-tools bash

WORKDIR /usr/src/app
COPY package.json package-lock.json* ./
RUN npm install --production

COPY . .

# data dir
RUN mkdir -p /usr/src/app/data

EXPOSE 3000
CMD ["node", "server.js"]
