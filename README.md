# ssg-benchmarks

> Honest, reproducible, cross-architecture benchmark of static site generators.

**Status: Active. Latest results for 500-post scenario (Eleventy, Astro, Hugo) under Docker `github` profile (2 CPU / 4 GB) are in `results/run-*.json`. Jekyll and multi-profile runs in progress.**

## Why this exists

Existing SSG benchmarks have three problems:

1. **Synthetic scenarios** that quietly favor specific engines (e.g. 4000 empty markdown files with no images, no styling, no pagination).
2. **Single-machine results** with no way to verify or reproduce.
3. **Inconsistent hardware** — comparing Hugo on a $5 VPS to Eleventy on a 64-core workstation tells you nothing about the engines.

This project addresses all three. Same shared content across every engine, generated deterministically from a seed. Same Docker image for everyone — runs in a Linux container with `--cpus` and `--memory` limits so an M3 Max and a Raspberry Pi see *the same compute budget*. Real-world ingredients: images, Tailwind CSS, pagination, tags, code blocks, responsive image variants. All numbers backed by JSON artifacts you can re-run yourself.

## Engines

| Engine | Runtime | Why included |
|--------|---------|--------------|
| [Eleventy](https://www.11ty.dev/) | Node.js (no bundler) | Modern JS, "do less" philosophy |
| [Astro](https://astro.build/) | Node.js + Vite | Modern JS, bundler-first approach |
| [Hugo](https://gohugo.io/) | Go (compiled) | Raw speed reference |
| [Jekyll](https://jekyllrb.com/) | Ruby | Historical baseline, GitHub Pages default |

## Scenarios

| Scenario | Posts | Purpose |
|----------|-------|---------|
| Marketing | 50 | Small site — every engine should be fast |
| Blog | 500 | Realistic medium site — where differences emerge |
| Content-heavy | 5000 | Stress test — separates scaling behavior (CI: workflow-dispatch only) |

## Methodology

Generate identical content and images from a deterministic seed (procedural — same seed → same bytes everywhere). Hard-link the same fixtures into each engine's expected layout. Each engine processes one source image into 8 responsive variants (4 widths × 2 formats: webp + jpeg). Visual parity is gated at ≥90% pixel similarity between every cross-engine pair (typical: 99%+ on layout, ~93% on Jekyll due to compression artifacts which the gate explicitly tolerates). Then time cold / warm / incremental builds, capture peak RSS, measure output size, write JSON.

Everything runs inside Docker with **fixed compute profiles** so different hardware contributes data points to the *same* comparison axis:

| Profile | CPUs | Memory | Approximates |
|---------|------|--------|--------------|
| `slim`   | 1 | 2 GB | Raspberry Pi class, low-end VPS |
| `github` | 2 | 4 GB | GitHub Actions free tier, $5 cloud VPS |
| `laptop` | 4 | 8 GB | Mainstream laptop, $20 cloud VPS |

The visual spec is at [`docs/visual-spec.md`](./docs/visual-spec.md).

## Reproducing

You need [Docker](https://www.docker.com/products/docker-desktop/) installed. That's it.

```bash
git clone https://github.com/reatlat/ssg-benchmarks.git
cd ssg-benchmarks

# First-run image build (5–10 min, one time):
docker build -t ssg-bench:latest .

# Quick sanity check (50 posts × 3 runs, ~3 min on M3 Max under 2-CPU profile):
./scripts/run-docker.sh --profile=github -- --quick

# Default benchmark (50/500 posts × 5 runs each, ~30–60 min):
./scripts/run-docker.sh --profile=github

# Stress test with 5000 posts (long; ~3–6 hours, Jekyll dominates):
./scripts/run-docker.sh --profile=github -- --full

# Same workload on more capable profile to see scaling:
./scripts/run-docker.sh --profile=laptop -- --posts=500

# Worst-case constrained env:
./scripts/run-docker.sh --profile=slim -- --posts=50
```

Anything after `--` is passed verbatim to `node scripts/run-all.mjs` (the orchestrator inside the container).

**No fixtures shipped with the repo** — the container generates 5000 posts + 5000 source images deterministically from `seed=42` before each scenario (~64s). This keeps the repo small (~10 MB) and removes any "did you remember to regenerate" concerns.

### Running without Docker (advanced)

If you want raw native performance numbers for a specific machine (no resource constraints), the scripts also work directly on the host:

```bash
npm install
(cd implementations/eleventy && npm install)
(cd implementations/astro    && npm install)
(cd implementations/hugo     && npm install)   # plus: brew install hugo
(cd implementations/jekyll   && npm install)   # plus: brew install ruby@3.3 vips && bundle install

node scripts/run-all.mjs --quick
```

Native numbers are not directly comparable across machines — the Docker profiles are.

## Project layout

```
shared/                Source of truth — generated content + images (NOT committed; regenerated from seed)
implementations/       One folder per SSG, fully isolated installs (hard-linked from shared/)
  eleventy/  astro/  hugo/  jekyll/
scripts/
  generate-content.mjs       Deterministic markdown + posts.json
  generate-images.mjs        Deterministic procedural source images (1 per post)
  sync-shared.mjs            Hard-link shared/ into each engine's layout
  visual-diff.mjs            Playwright + pixelmatch parity gate
  benchmark.mjs              Per-engine timing + memory + output measurement
  run-all.mjs                Multi-scenario × multi-engine orchestrator
  build-results-index.mjs    Generate dashboard data bundle
  run-docker.sh              Docker wrapper with --cpus/--memory profiles
Dockerfile                   Linux container w/ Node + Ruby + Hugo + libvips
.dockerignore                Excludes generated fixtures + node_modules + locks
docs/visual-spec.md          Mandatory HTML/CSS spec all 4 engines conform to
docs/index.html              GitHub Pages dashboard (Chart.js, vanilla JS)
results/                     Benchmark JSON artifacts
```

## Scripts CLI

```
./scripts/run-docker.sh --profile=github|laptop|slim -- [orchestrator args]

# Inside the container (or directly on host without Docker):
node scripts/generate-content.mjs --count=N --seed=S [--output=DIR]
node scripts/generate-images.mjs  --count=N --seed=S [--output=DIR]
node scripts/sync-shared.mjs [--engines=eleventy,astro,...] [--clean]
node scripts/visual-diff.mjs [--full] [--posts=N] [--routes=...]
node scripts/benchmark.mjs --engine=NAME --posts=N [--runs=N]
node scripts/run-all.mjs [--posts=L] [--engines=L] [--runs=N] [--full|--quick]
```

Each accepts `--help`.

## Contributing

Adding a new engine, scenario, or hardware target is welcome. The implementation contract:

1. **Visual parity** with the spec at `docs/visual-spec.md` (≥90% pixel similarity per the visual-diff gate).
2. **Identical content sources** — read from the existing `shared/` fixtures, no engine-specific data sources.
3. **Same image workload** — 4 widths × 2 formats responsive variants per source image.
4. **Deterministic builds** — `--seed=42` makes content byte-identical; engines should produce repeatable HTML byte-for-byte across runs (modulo timestamp metadata).
5. **No client JS in output** — pure HTML + CSS.
6. **Builds inside the Docker image** — add any system deps to the `Dockerfile`, register your engine in `scripts/sync-shared.mjs` and `scripts/benchmark.mjs`.

Open a PR with `implementations/<your-engine>/` populated.

## Prior art and acknowledgments

This project owes a debt to Zach Leatherman's 2022 SSG build performance comparison and the broader community of folks who have measured these tools openly. The contribution here is methodology — shared content, isolated installs, multi-arch CI, visual-diff gating — not the idea of measuring SSGs.

## License

[MIT](./LICENSE) — use the data, fork the methodology, file PRs.
