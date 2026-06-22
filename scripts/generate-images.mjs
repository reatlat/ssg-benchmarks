#!/usr/bin/env node
// scripts/generate-images.mjs
//
// Deterministically generate ONE procedural source image per post.
// Each engine's image pipeline (eleventy-img, Astro Image, Hugo resources,
// jekyll-picture-tag) is responsible for resizing this single source into
// responsive variants (4 widths × 2 formats = 8 outputs per image) at
// build time. That responsive transform IS the workload we benchmark.
//
//   posts/NNNN.jpg   1600x900   q85  (~30-50 KB per image)
//
// Dependency: sharp (libvips-backed image processing).
//
// Usage:
//   node scripts/generate-images.mjs --count=500 --seed=42 --output=shared/images
//
// Idempotent on the same machine + sharp version + OS/arch:
//   same --count, --seed → byte-identical output.

import sharp from 'sharp';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, cwd, exit, hrtime, stderr } from 'node:process';

// ─── Specs ──────────────────────────────────────────────────────────────

// Single source image per post. Engines resize down to responsive widths
// (typically 400/800/1200/1600) at build time — that's the benchmark.
const SOURCE_SPEC = {
  w: 1600,
  h: 900,
  quality: 85,
};

// Golden angle: maximally distinct hue per index N
const GOLDEN_ANGLE = 137.508;

// Noise opacity (alpha 0-255). 38 ≈ 15% (plan's upper bound)
const NOISE_ALPHA = 38;

// ─── PRNG (cyrb128 + sfc32 — public domain) ─────────────────────────────

function cyrb128(str) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let i = 0; i < str.length; i++) {
    const k = str.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [
    (h1 ^ h2 ^ h3 ^ h4) >>> 0,
    (h2 ^ h1) >>> 0,
    (h3 ^ h1) >>> 0,
    (h4 ^ h1) >>> 0,
  ];
}

function sfc32(a, b, c, d) {
  return function () {
    a |= 0; b |= 0; c |= 0; d |= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}

function makeRng(seedStr) {
  const [a, b, c, d] = cyrb128(String(seedStr));
  return sfc32(a, b, c, d);
}

function intInRange(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

// ─── Helpers ────────────────────────────────────────────────────────────

function pad(n, w = 4) {
  return String(n).padStart(w, '0');
}

function gradientSvg(w, h, c1, c2) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="hsl(${c1.h.toFixed(2)}, ${c1.s}%, ${c1.l}%)"/>
      <stop offset="100%" stop-color="hsl(${c2.h.toFixed(2)}, ${c2.s}%, ${c2.l}%)"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#g)"/>
</svg>`;
}

function numberSvg(w, h, n) {
  const fontSize = Math.floor(h * 0.42);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <text x="50%" y="50%"
        text-anchor="middle"
        dominant-baseline="central"
        font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif"
        font-weight="800"
        font-size="${fontSize}"
        fill="rgba(255,255,255,0.55)">${pad(n)}</text>
</svg>`;
}

function shapesSvg(rng, w, h) {
  // Scattered colored circles add high-frequency edges JPEG can't smooth away,
  // pushing file size toward realistic-photo territory.
  const count = intInRange(rng, 10, 18);
  const minR = Math.floor(h * 0.06);
  const maxR = Math.floor(h * 0.38);
  const shapes = [];
  for (let i = 0; i < count; i++) {
    const cx = intInRange(rng, -Math.floor(w * 0.1), w + Math.floor(w * 0.1));
    const cy = intInRange(rng, -Math.floor(h * 0.1), h + Math.floor(h * 0.1));
    const r = intInRange(rng, minR, maxR);
    const hue = intInRange(rng, 0, 359);
    const sat = intInRange(rng, 35, 80);
    const lit = intInRange(rng, 30, 70);
    const opacity = (intInRange(rng, 10, 30) / 100).toFixed(2);
    shapes.push(
      `<circle cx="${cx}" cy="${cy}" r="${r}" ` +
      `fill="hsl(${hue}, ${sat}%, ${lit}%)" opacity="${opacity}"/>`,
    );
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  ${shapes.join('\n  ')}
</svg>`;
}

function vignetteSvg(w, h) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <radialGradient id="v" cx="50%" cy="50%" r="65%">
      <stop offset="55%" stop-color="rgba(0,0,0,0)"/>
      <stop offset="100%" stop-color="rgba(0,0,0,0.45)"/>
    </radialGradient>
  </defs>
  <rect width="100%" height="100%" fill="url(#v)"/>
</svg>`;
}

function buildNoiseBuffer(rng, w, h, alpha) {
  // RGBA buffer, grayscale noise (R=G=B=v), constant alpha.
  // Grayscale survives 4:2:0 chroma subsampling better than color noise,
  // contributing directly to the luma channel.
  const buf = Buffer.allocUnsafe(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = Math.floor(rng() * 256);
    const j = i * 4;
    buf[j] = v;
    buf[j + 1] = v;
    buf[j + 2] = v;
    buf[j + 3] = alpha;
  }
  return buf;
}

function colorPair(n, rng) {
  const baseHue = (n * GOLDEN_ANGLE) % 360;
  return [
    {
      h: baseHue,
      s: intInRange(rng, 50, 70),
      l: intInRange(rng, 40, 60),
    },
    {
      h: (baseHue + intInRange(rng, 30, 75)) % 360,
      s: intInRange(rng, 50, 70),
      l: intInRange(rng, 40, 60),
    },
  ];
}

// ─── Per-image builder ─────────────────────────────────────────────────

async function makeImage(n, masterSeed) {
  const { w, h, quality } = SOURCE_SPEC;

  const colorRng = makeRng(`${masterSeed}:color:${n}`);
  const [c1, c2] = colorPair(n, colorRng);
  const shapeRng = makeRng(`${masterSeed}:shapes:${n}`);
  const noiseRng = makeRng(`${masterSeed}:noise:${n}`);
  const noiseBuf = buildNoiseBuffer(noiseRng, w, h, NOISE_ALPHA);

  const gradSvg = Buffer.from(gradientSvg(w, h, c1, c2));
  const shpSvg = Buffer.from(shapesSvg(shapeRng, w, h));
  const numSvg = Buffer.from(numberSvg(w, h, n));
  const vigSvg = Buffer.from(vignetteSvg(w, h));

  return sharp(gradSvg)
    .composite([
      { input: shpSvg },
      { input: noiseBuf, raw: { width: w, height: h, channels: 4 }, blend: 'overlay' },
      { input: numSvg },
      { input: vigSvg },
    ])
    .jpeg({
      quality,
      chromaSubsampling: '4:2:0',
      progressive: false,
      optimiseCoding: true,
      mozjpeg: false,
    })
    .toBuffer();
}

// ─── Filesystem helpers ────────────────────────────────────────────────

async function cleanImages(dir) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  await Promise.all(
    entries
      .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
      .map((f) => unlink(join(dir, f))),
  );
}

// ─── CLI ───────────────────────────────────────────────────────────────

function parseArgs(args) {
  const out = {
    count: 500,
    seed: '42',
    output: 'shared/images',
  };
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      printHelp();
      exit(0);
    }
    const m = arg.match(/^--([\w-]+)=(.*)$/);
    if (!m) {
      stderr.write(`error: unknown argument: ${arg}\n`);
      exit(2);
    }
    const [, key, value] = m;
    switch (key) {
      case 'count': out.count = parseInt(value, 10); break;
      case 'seed': out.seed = value; break;
      case 'output': out.output = value; break;
      default:
        stderr.write(`error: unknown flag --${key}\n`);
        exit(2);
    }
  }
  if (!Number.isInteger(out.count) || out.count <= 0) {
    stderr.write('error: --count must be a positive integer\n');
    exit(2);
  }
  return out;
}

function printHelp() {
  stderr.write(`Usage: node scripts/generate-images.mjs [options]

Options:
  --count=N           Number of source images (default: 500)
  --seed=STR          Reproducibility seed (default: 42)
  --output=DIR        Output directory (default: shared/images)
  --help, -h          Show this help

For each N from 1..count, produces ONE source image:
  <output>/posts/NNNN.jpg   ${SOURCE_SPEC.w}x${SOURCE_SPEC.h}   q${SOURCE_SPEC.quality}

Each engine's image pipeline resizes this single source into responsive
variants (typically widths 400, 800, 1200, 1600 × formats jpeg+webp) at
build time. That responsive transform is the actual workload measured.

Idempotent: same --count, --seed, sharp version, OS/arch
  → byte-identical output.
`);
}

// ─── Main ──────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(argv.slice(2));
  const t0 = hrtime.bigint();

  const repoRoot = cwd();
  const outputDir = resolve(repoRoot, args.output);
  const postsDir = join(outputDir, 'posts');

  await mkdir(postsDir, { recursive: true });
  await cleanImages(postsDir);

  let done = 0;
  let lastReport = 0;
  const reportEvery = Math.max(50, Math.floor(args.count / 25));

  // Batch by N (20 in flight at a time)
  const batchSize = 20;
  for (let start = 1; start <= args.count; start += batchSize) {
    const end = Math.min(start + batchSize - 1, args.count);
    const tasks = [];
    for (let n = start; n <= end; n++) {
      tasks.push((async () => {
        const buf = await makeImage(n, args.seed);
        await writeFile(join(postsDir, `${pad(n)}.jpg`), buf);
      })());
    }
    await Promise.all(tasks);
    done += tasks.length;
    if (done - lastReport >= reportEvery || done === args.count) {
      stderr.write(
        `Generated ${done}/${args.count} images ` +
        `(${Math.round(done * 100 / args.count)}%)...\n`,
      );
      lastReport = done;
    }
  }

  const t1 = hrtime.bigint();
  const seconds = Number(t1 - t0) / 1e9;
  stderr.write(
    `\nGenerated ${args.count} source images in ${seconds.toFixed(1)} s\n`,
  );
}

main().catch((err) => {
  stderr.write(`error: ${err.stack || err.message || err}\n`);
  exit(1);
});
