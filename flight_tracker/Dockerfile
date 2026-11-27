ARG BUILD_FROM=ghcr.io/home-assistant/base:latest
FROM ${BUILD_FROM}

# Home Assistant's Alpine base image; Node comes from Alpine packages.
# Node 18+ is enough (built-in fetch and zlib, no npm dependencies).
RUN apk add --no-cache nodejs

WORKDIR /app
COPY app/ /app/

CMD ["node", "/app/recorder.mjs"]
