ARG BUILD_FROM=ghcr.io/home-assistant/base:latest
FROM ${BUILD_FROM}

# Home Assistant's Alpine base image; Node comes from Alpine packages.
# Node 18+ is enough (built-in fetch and zlib, no npm dependencies).
RUN apk add --no-cache nodejs

# Keep the container environment (SUPERVISOR_TOKEN) for CMD under s6-overlay.
ENV S6_KEEP_ENV=1

WORKDIR /app
COPY app/ /app/

CMD ["node", "/app/recorder.mjs"]
