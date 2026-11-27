ARG BUILD_FROM=node:22-alpine
FROM ${BUILD_FROM}

WORKDIR /app
COPY app/ /app/

# No npm dependencies: Node 22 has fetch and zlib built in.
CMD ["node", "/app/recorder.mjs"]
