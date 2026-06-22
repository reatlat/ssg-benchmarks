#!/usr/bin/env node
// scripts/visual-diff.mjs
//
// Validate visual parity across all 4 SSG implementations.
//
// Workflow:
//   1. (optional, --full) Re-sync content and rebuild all engines
//   2. Start a static HTTP server for each engine's build output on a unique port
//   3. Take full-page screenshots of 4 routes per engine (Playwright Chromium)
//   4. Run pixelmatch on every cross-engine pair (4C2 = 6 pairs × 4 routes = 24 diffs)
//   5. Write report.json + diff PNGs to results/visual-diff/{date}/
//   6. Exit non-zero if any pair drops below the hard threshold
//
// Thresholds:
//   - Soft (target):  ≥ 95% pixel similarity per pair
//   - Hard (fail):    ≥ 90% pixel similarity per pair
//
// Usage:
//   node scripts/visual-diff.mjs                  # use existing builds
//   node scripts/visual-diff.mjs --full           # sync + rebuild + diff
//   node scripts/visual-diff.mjs --posts=50       # used only with --full
//   node scripts/visual-diff.mjs --routes=home,post   # subset of routes

import http from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { argv, cwd, env, exit, stderr } from 'node:process';
import { chromium } from 'playwright';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

// ─── Engine config ─────────────────────────────────────────────────────

const ENGINES = [
  {
    name: 'eleventy',
    dir: 'implementations/eleventy',
    output: '_site',
    buildCmd: 'npm',
    buildArgs: ['run', 'build'],
    port: 3001,
  },
  {
    name: 'astro',
    dir: 'implementations/astro',
    output: 'dist',
    buildCmd: 'npm',
    buildArgs: ['run', 'build'],
    port: 3002,
  },
  {
    name: 'hugo',
    dir: 'implementations/hugo',
    output: 'public',
    buildCmd: 'npm',
    buildArgs: ['run', 'build'],
    port: 3003,
  },
  {
    name: 'jekyll',
    dir: 'implementations/jekyll',
    output: '_site',
    buildCmd: 'bundle',
    buildArgs: ['exec', 'jekyll', 'build'],
    port: 3004,
    extraEnv: {
      PATH: `/opt/homebrew/opt/ruby@3.3/bin:${env.PATH}`,
      DYLD_FALLBACK_LIBRARY_PATH: '/opt/homebrew/lib',
    },
  },
];

const ROUTES = [
  { name: 'home',       path: '/' },
  { name: 'post',       path: '/posts/post-0001/' },
  { name: 'pagination', path: '/posts/page/2/' },
  { name: 'tag',        path: '/tags/javascript/' },
];

const VIEWPORT = { width: 1280, height: 800 };
const SOFT_THRESHOLD = 0.95;
const HARD_THRESHOLD = 0.90;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.txt':  'text/plain; charset=utf-8',
  '.xml':  'application/xml; charset=utf-8',
};

// ─── Static server ─────────────────────────────────────────────────────

function startStaticServer(rootDir, port) {
  const server = http.createServer(async (req, res) => {
    let urlPath = decodeURIComponent(req.url.split('?')[0]);
    if (urlPath.endsWith('/')) urlPath += 'index.html';
    const fullPath = resolve(rootDir, '.' + urlPath);
    if (!fullPath.startsWith(resolve(rootDir))) {
      res.statusCode = 403;
      res.end('Forbidden');
      return;
    }
    try {
      const data = await readFile(fullPath);
      res.setHeader('Content-Type', MIME[extname(fullPath).toLowerCase()] || 'application/octet-stream');
      res.end(data);
    } catch {
      res.statusCode = 404;
      res.end('Not Found: ' + urlPath);
    }
  });
  return new Promise((res) => server.listen(port, () => res(server)));
}

// ─── Build orchestration ──────────────────────────────────────────────

function runCommand(cmd, args, cwdDir, extraEnv = {}) {
  return new Promise((res, rej) => {
    const proc = spawn(cmd, args, {
      cwd: cwdDir,
      env: { ...env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderrOut = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderrOut += d.toString(); });
    proc.on('error', rej);
    proc.on('close', (code) => {
      if (code === 0) res({ stdout, stderr: stderrOut });
      else rej(new Error(`${cmd} ${args.join(' ')} exited ${code}\n${stderrOut}`));
    });
  });
}

async function rebuildAll(repoRoot, postCount) {
  stderr.write(`Re-syncing content at posts=${postCount}...\n`);
  await runCommand('node', ['scripts/generate-content.mjs', `--count=${postCount}`, '--seed=42'], repoRoot);
  await runCommand('node', ['scripts/generate-images.mjs',  `--count=${postCount}`, '--seed=42'], repoRoot);
  await runCommand('node', ['scripts/sync-shared.mjs', '--clean'], repoRoot);

  stderr.write(`Building all engines...\n`);
  for (const e of ENGINES) {
    const t0 = Date.now();
    await runCommand(e.buildCmd, e.buildArgs, join(repoRoot, e.dir), e.extraEnv);
    const sec = ((Date.now() - t0) / 1000).toFixed(1);
    stderr.write(`  ${e.name}: built in ${sec}s\n`);
  }
}

// ─── Screenshots ─────────────────────────────────────────────────────

async function captureScreenshots(browser, engines, routes, outDir) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  for (const e of engines) {
    for (const r of routes) {
      const url = `http://127.0.0.1:${e.port}${r.path}`;
      await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
      // Wait for lazy images & layout settle
      await page.waitForTimeout(500);
      const buf = await page.screenshot({ fullPage: true, type: 'png' });
      const outPath = join(outDir, 'screenshots', `${e.name}-${r.name}.png`);
      await mkdir(join(outDir, 'screenshots'), { recursive: true });
      await writeFile(outPath, buf);
    }
  }
  await ctx.close();
}

// ─── Pixel diff ─────────────────────────────────────────────────────

function diffImages(pathA, pathB, diffPath) {
  const imgA = PNG.sync.read(readFileSync(pathA));
  const imgB = PNG.sync.read(readFileSync(pathB));
  const w = Math.min(imgA.width, imgB.width);
  const h = Math.min(imgA.height, imgB.height);

  // Crop both to common dimensions
  const a = cropToBuffer(imgA, w, h);
  const b = cropToBuffer(imgB, w, h);
  const diff = new PNG({ width: w, height: h });

  const mismatched = pixelmatch(a, b, diff.data, w, h, {
    // Threshold 0.3: pixels within 30% YIQ-luminance count as same.
    // Plan says "differences in font rendering, image compression are OK" — this
    // tolerance ignores intra-image compression artifacts (different libvips
    // bindings encode at slightly different bytes) while still catching real
    // layout shifts (text moved, card resized, color theme changed).
    threshold: 0.3,
    alpha: 0.4,
    diffMask: false,
    includeAA: false,
  });
  writeFileSync(diffPath, PNG.sync.write(diff));
  const total = w * h;
  return {
    width: w,
    height: h,
    mismatched,
    total,
    similarity: 1 - mismatched / total,
  };
}

function cropToBuffer(img, w, h) {
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcOffset = y * img.width * 4;
    const dstOffset = y * w * 4;
    img.data.copy(out, dstOffset, srcOffset, srcOffset + w * 4);
  }
  return out;
}

// ─── CLI ─────────────────────────────────────────────────────────────

function parseArgs(args) {
  const out = {
    full: false,
    posts: 50,
    routes: ROUTES.map((r) => r.name),
    engines: ENGINES.map((e) => e.name),
  };
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') { printHelp(); exit(0); }
    if (arg === '--full') { out.full = true; continue; }
    const m = arg.match(/^--([\w-]+)=(.*)$/);
    if (!m) { stderr.write(`error: unknown arg ${arg}\n`); exit(2); }
    const [, k, v] = m;
    switch (k) {
      case 'posts': out.posts = parseInt(v, 10); break;
      case 'routes': out.routes = v.split(',').map((s) => s.trim()).filter(Boolean); break;
      case 'engines': out.engines = v.split(',').map((s) => s.trim()).filter(Boolean); break;
      default: stderr.write(`error: unknown flag --${k}\n`); exit(2);
    }
  }
  return out;
}

function printHelp() {
  stderr.write(`Usage: node scripts/visual-diff.mjs [options]

Options:
  --full          Re-sync + rebuild all engines before diffing (default: use existing builds)
  --posts=N       Posts count for re-sync (only with --full; default: 50)
  --routes=LIST   Comma-separated subset of: ${ROUTES.map((r) => r.name).join(', ')}
  --engines=LIST  Comma-separated subset of: ${ENGINES.map((e) => e.name).join(', ')}
  --help, -h      Show help

Validates visual parity across all SSG implementations:
  - Hard threshold: ${(HARD_THRESHOLD * 100).toFixed(0)}% (exits non-zero if any pair below)
  - Soft threshold: ${(SOFT_THRESHOLD * 100).toFixed(0)}% (warning if below)

Output goes to results/visual-diff/{ISO date}/ with screenshots, diff PNGs,
and report.json.
`);
}

// ─── Main ────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(argv.slice(2));
  const repoRoot = cwd();

  const engines = ENGINES.filter((e) => args.engines.includes(e.name));
  const routes  = ROUTES.filter((r) => args.routes.includes(r.name));
  if (engines.length < 2) {
    stderr.write('error: need at least 2 engines for comparison\n');
    exit(2);
  }

  if (args.full) {
    await rebuildAll(repoRoot, args.posts);
  } else {
    for (const e of engines) {
      const idxPath = join(repoRoot, e.dir, e.output, 'index.html');
      if (!existsSync(idxPath)) {
        stderr.write(`error: ${e.name} not built (missing ${idxPath}). Run with --full or build manually.\n`);
        exit(1);
      }
    }
  }

  // Set up output dir
  const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = join(repoRoot, 'results', 'visual-diff', dateStr);
  await mkdir(outDir, { recursive: true });

  // Start static servers
  stderr.write(`\nStarting static servers...\n`);
  const servers = [];
  for (const e of engines) {
    const root = join(repoRoot, e.dir, e.output);
    const srv = await startStaticServer(root, e.port);
    servers.push(srv);
    stderr.write(`  ${e.name}: http://127.0.0.1:${e.port} (root: ${e.dir}/${e.output})\n`);
  }

  let exitCode = 0;
  let browser;

  try {
    stderr.write(`\nLaunching headless Chromium...\n`);
    browser = await chromium.launch();

    stderr.write(`Capturing screenshots (${engines.length} engines × ${routes.length} routes = ${engines.length * routes.length} shots)...\n`);
    await captureScreenshots(browser, engines, routes, outDir);

    // Compute pairwise diffs
    const pairs = [];
    for (let i = 0; i < engines.length; i++) {
      for (let j = i + 1; j < engines.length; j++) {
        pairs.push([engines[i], engines[j]]);
      }
    }

    stderr.write(`\nComputing ${pairs.length} pair × ${routes.length} route = ${pairs.length * routes.length} diffs...\n\n`);

    const report = {
      timestamp: new Date().toISOString(),
      thresholds: { soft: SOFT_THRESHOLD, hard: HARD_THRESHOLD },
      viewport: VIEWPORT,
      engines: engines.map((e) => ({ name: e.name, dir: e.dir, output: e.output })),
      routes: routes.map((r) => ({ name: r.name, path: r.path })),
      pairs: [],
    };

    let worstSimilarity = 1;
    let failures = 0;

    for (const [a, b] of pairs) {
      const pairKey = `${a.name}-vs-${b.name}`;
      const pairDir = join(outDir, pairKey);
      await mkdir(pairDir, { recursive: true });

      const pairResult = { a: a.name, b: b.name, routes: {} };

      for (const r of routes) {
        const aPath = join(outDir, 'screenshots', `${a.name}-${r.name}.png`);
        const bPath = join(outDir, 'screenshots', `${b.name}-${r.name}.png`);
        const diffPath = join(pairDir, `${r.name}-diff.png`);
        const result = diffImages(aPath, bPath, diffPath);
        pairResult.routes[r.name] = result;
        worstSimilarity = Math.min(worstSimilarity, result.similarity);
        const pct = (result.similarity * 100).toFixed(2);
        const flag = result.similarity < HARD_THRESHOLD ? '  ❌ HARD-FAIL'
                    : result.similarity < SOFT_THRESHOLD ? '  ⚠ below 95%'
                    : '  ✓';
        stderr.write(
          `  ${pairKey.padEnd(22)} ${r.name.padEnd(11)} ${pct.padStart(6)}%${flag}\n`,
        );
        if (result.similarity < HARD_THRESHOLD) failures++;
      }
      report.pairs.push(pairResult);
    }

    report.worstSimilarity = worstSimilarity;
    report.failures = failures;

    await writeFile(
      join(outDir, 'report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );

    stderr.write(`\nReport: ${outDir}/report.json\n`);
    stderr.write(`Worst pair similarity: ${(worstSimilarity * 100).toFixed(2)}%\n`);

    if (failures > 0) {
      stderr.write(`\n❌ ${failures} pair(s) below hard threshold ${(HARD_THRESHOLD * 100).toFixed(0)}%. Implementations diverge — fix before benchmarking.\n`);
      exitCode = 1;
    } else if (worstSimilarity < SOFT_THRESHOLD) {
      stderr.write(`\n⚠ All pairs above hard threshold but worst is below soft target ${(SOFT_THRESHOLD * 100).toFixed(0)}%. Consider tightening parity.\n`);
    } else {
      stderr.write(`\n✓ All pairs ≥ ${(SOFT_THRESHOLD * 100).toFixed(0)}% — visual parity confirmed.\n`);
    }
  } finally {
    if (browser) await browser.close();
    for (const s of servers) {
      await new Promise((r) => s.close(r));
    }
  }

  exit(exitCode);
}

main().catch((err) => {
  stderr.write(`error: ${err.stack || err.message || err}\n`);
  exit(1);
});
