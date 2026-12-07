# Bàn Vây + GNU Go trong một container
FROM node:20-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends gnugo \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
COPY public ./public
COPY server ./server
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME /app/data
ENV PORT=8080 HOST=0.0.0.0 GNUGO_PATH=/usr/games/gnugo
EXPOSE 8080
USER node
CMD ["node", "server/server.js"]
