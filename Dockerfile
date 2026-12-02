# Playwright's image ships Node and the Chromium build the accessibility auditor needs.
FROM mcr.microsoft.com/playwright:v1.65.2-noble

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
ARG NEXT_PUBLIC_DEMO_REPO=""
ARG NEXT_PUBLIC_SOURCE_URL=""
ENV NEXT_PUBLIC_DEMO_REPO=$NEXT_PUBLIC_DEMO_REPO NEXT_PUBLIC_SOURCE_URL=$NEXT_PUBLIC_SOURCE_URL
RUN npm run build

# Repository commands run as an unprivileged user with no access to the app's secrets (see src/lib/sandbox.ts).
RUN useradd -m medic && mkdir -p /tmp/repomedic && chown -R medic /tmp/repomedic /app/.next
USER medic

ENV NODE_ENV=production PORT=3000 ROLE=all
EXPOSE 3000
CMD ["bash", "scripts/start.sh"]
