# ssg-benchmarks Docker image
#
# Bakes all four engine toolchains + their npm/bundle deps so benchmark runs
# inside the container start from a known-good state. Generated fixtures
# (shared/content/posts/*.md, shared/images/posts/*.jpg) are NOT baked —
# they're regenerated on each run inside the container to match the requested
# scenario.
#
# Build:    docker build -t ssg-bench:latest .
# Run:      docker run --rm --cpus=2 --memory=4g -v "$PWD/results:/app/results" ssg-bench:latest
# Helper:   ./scripts/run-docker.sh --profile=github
#
# Multi-arch friendly via TARGETARCH (Apple Silicon → linux/arm64,
# x86_64 hosts → linux/amd64). For cross-arch fairness, pin --platform.

FROM node:20-bookworm-slim

ARG HUGO_VERSION=0.139.0

# ─── System layer ─────────────────────────────────────────────────────
# - ruby-full + ruby-dev: for Jekyll bundle install (Debian bookworm ships 3.1.x)
# - libvips + libvips-dev: for sharp (Node) and ruby-vips (Jekyll)
# - build-essential, pkg-config: native gem compilation
# - curl, ca-certificates: Hugo download
# - git: scripts probe HEAD for metadata
# - /usr/bin/time: benchmark wrapper uses it for peak RSS
RUN apt-get update && apt-get install -y --no-install-recommends \
      ruby-full \
      ruby-dev \
      libvips \
      libvips-dev \
      libvips-tools \
      build-essential \
      pkg-config \
      curl \
      ca-certificates \
      git \
      time \
    && rm -rf /var/lib/apt/lists/*

# ─── Hugo extended (matches local 0.160-class behavior) ───────────────
# Use dpkg's arch name (amd64 / arm64) which matches Hugo's release filename
# convention without depending on Docker BuildKit-injected TARGETARCH.
RUN ARCH="$(dpkg --print-architecture)" && \
    curl -fsSL "https://github.com/gohugoio/hugo/releases/download/v${HUGO_VERSION}/hugo_extended_${HUGO_VERSION}_linux-${ARCH}.tar.gz" \
      | tar -xz -C /usr/local/bin hugo \
    && hugo version

# ─── Bundler ──────────────────────────────────────────────────────────
RUN gem install --no-document bundler

# ─── App working dir ──────────────────────────────────────────────────
WORKDIR /app

# Root-level package.json first for layer caching of root deps (sharp, playwright stays optional)
COPY package*.json ./
RUN npm ci --no-audit --no-fund || npm install --no-audit --no-fund

# Per-engine npm deps in separate layers for caching
COPY implementations/eleventy/package*.json implementations/eleventy/
RUN cd implementations/eleventy && (npm ci --no-audit --no-fund || npm install --no-audit --no-fund)

COPY implementations/astro/package*.json implementations/astro/
RUN cd implementations/astro && (npm ci --no-audit --no-fund || npm install --no-audit --no-fund)

COPY implementations/hugo/package*.json implementations/hugo/
RUN cd implementations/hugo && (npm ci --no-audit --no-fund || npm install --no-audit --no-fund)

# Use only Gemfile (no host Gemfile.lock) so Docker's bundler resolves
# versions against its own Ruby (Debian 3.1) rather than failing on a lockfile
# generated against a different Ruby.
COPY implementations/jekyll/Gemfile implementations/jekyll/
RUN cd implementations/jekyll \
    && bundle config set --local path 'vendor/bundle' \
    && bundle install --jobs=4

COPY implementations/jekyll/package*.json implementations/jekyll/
RUN cd implementations/jekyll && (npm ci --no-audit --no-fund || npm install --no-audit --no-fund)

# ─── Repo content (templates, configs, scripts) ────────────────────────
# .dockerignore excludes generated fixtures and node_modules already.
COPY . .

# ─── Runtime env ──────────────────────────────────────────────────────
# Marker so benchmark.mjs records that it ran inside the container, plus a
# placeholder for resource-profile labeling that's overridden at run time.
ENV BENCH_DOCKER=1 \
    BENCH_PROFILE=unknown

# Default command: quick sanity run (override in `docker run`)
CMD ["node", "scripts/run-all.mjs", "--quick"]
