# Werft bundles the API, real-time services and web app in a single image.
# The build checks types and runs tests. The final image uses production dependencies only.

FROM node:22-bookworm-slim AS source
WORKDIR /source
COPY . .
RUN node tools/source.mjs /werft-source.tar.gz

FROM node:22-bookworm-slim AS build
WORKDIR /src
ENV CI=true
RUN corepack enable

# Install dependencies first to reuse the layer cache.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
RUN pnpm install --frozen-lockfile

COPY . .
COPY --from=source /source/apps/web/public/werft-*.txt /src/apps/web/public/
COPY --from=source /werft-source.tar.gz /src/apps/web/public/werft-source.tar.gz
ARG WERFT_VERSION=0.384.1
ENV WERFT_VERSION=${WERFT_VERSION}
RUN node tools/check-rules.mjs \
 && pnpm --filter @werft/domain --filter @werft/contracts build \
 && pnpm -r typecheck \
 && pnpm -r test \
 && pnpm --filter @werft/web build \
 && pnpm --filter @werft/server build

# Install the production subset from the same lockfile, without a second resolution.
FROM node:22-bookworm-slim AS runtime-deps
WORKDIR /runtime
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
RUN pnpm --filter @werft/server... install --prod --frozen-lockfile

FROM node:22-bookworm-slim
ARG WERFT_VERSION=0.384.1
ENV NODE_ENV=production \
    WERFT_VERSION=${WERFT_VERSION} \
    WERFT_PORT=3000 \
    WERFT_DATA_DIR=/data \
    WERFT_PUBLIC_DIR=/app/public
WORKDIR /app
# Headless LibreOffice and compatible fonts for Office previews (DOCX, XLSX, PPTX and ODF).
# Disable conversion with WERFT_OFFICE_PREVIEW=off
# Use pdftotext from poppler-utils to extract document text for AI features.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui poppler-utils tesseract-ocr tesseract-ocr-deu tesseract-ocr-eng \
    fonts-dejavu-core fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea \
 && rm -rf /var/lib/apt/lists/*
COPY --from=runtime-deps /runtime/ /app/
COPY --from=build /src/apps/server/dist /app/apps/server/dist
COPY --from=build /src/apps/server/workers/document.mjs /app/apps/server/workers/document.mjs
COPY --from=build /src/apps/server/drizzle /app/apps/server/drizzle
COPY --from=build /src/packages/contracts/dist /app/packages/contracts/dist
COPY --from=build /src/packages/domain/dist /app/packages/domain/dist
COPY --from=build /src/apps/web/dist /app/public
RUN mkdir -p /data && chown -R node:node /data
WORKDIR /app/apps/server
USER node
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/index.js"]

LABEL org.opencontainers.image.title="Werft" \
      org.opencontainers.image.description="Selbst gehostetes Projektmanagement" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
