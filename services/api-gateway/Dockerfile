FROM node:22-alpine

WORKDIR /app

# Copy package files first so `npm ci` is cached until dependencies change
COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/

# Log files go here (mounted as a named volume in docker-compose.yml)
RUN mkdir -p /app/logs && chown -R node:node /app

# Do not run as root inside the container
USER node

ENV NODE_ENV=production
EXPOSE 8000
CMD ["node", "src/server.js"]
