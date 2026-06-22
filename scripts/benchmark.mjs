#!/usr/bin/env node
// scripts/benchmark.mjs
//
// Time cold / warm / incremental builds of a single SSG implementation, with
// peak-memory capture, output-size measurement, and JSON output suitable for
// aggregation across machines and scenarios.
//
// (Plan called this `benchmark.sh`; we use Node for cross-platform timing,
// process spawning, and JSON ergonomics. Same contract.)
//
// Usage:
//   node scripts/benchmark.mjs --engine=eleventy --posts=50 --runs=5
//   node scripts/benchmark.mjs --engine=all --posts=50 --runs=3
//
// Per run:
//   1. Cold:        clean output + caches → build (timed, peak RSS captured)
//   2. Warm:        build again, no changes → time it
//   3. Incremental: touch one post, build → time it
//
// Aggregation:
//   runs ≥ 5  → drop fastest + slowest, average remaining
//   runs <  5 → simple average
//   always report stddev, min, max, raw[]
//
// Output: results/local-{hostname}-{engine}-{posts}-{ISO timestamp}.json

import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rm, stat, writeFile, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { hostname, platform, arch, totalmem, cpus } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { argv, cwd, env, exit, hrtime, stderr, version as nodeVersion } from 'node:process';

// ─── Engine config ─────────────────────────────────────────────────────

const ENGINES = {
  eleventy: {
    dir: 'implementations/eleventy',
    output: '_site',
    caches: ['.cache'],
    buildCmd: 'npm', buildArgs: ['run', 'build'],
    contentDir: 'src/posts',
    contentPattern: /^\d+-post\.md$/,
    versionPkg: '@11ty/eleventy',
  },
  astro: {
    dir: 'implementations/astro',
    output: 'dist',
    caches: ['node_modules/.astro', '.astro'],
    buildCmd: 'npm', buildArgs: ['run', 'build'],
    contentDir: 'src/content/posts',
    contentPattern: /^\d+-post\.md$/,
    versionPkg: 'astro',
  },
  hugo: {
    dir: 'implementations/hugo',
    output: 'public',
    caches: ['resources'],
    buildCmd: 'npm', buildArgs: ['run', 'build'],
    contentDir: 'content/posts',
    contentPattern: /^\d+-post\.md$/,
    versionCmd: { cmd: 'hugo', args: ['version'] },
  },
  jekyll: {
    dir: 'implementations/jekyll',
    output: '_site',
    caches: ['.jekyll-cache', '.jekyll-metadata', 'assets/images/generated'],
    buildCmd: 'bundle', buildArgs: ['exec', 'jekyll', 'build'],
    contentDir: '_posts',
    contentPattern: /^\d{4}-\d{2}-\d{2}-post-\d+\.md$/,
    extraEnv: {
      PATH: `/opt/homebrew/opt/ruby@3.3/bin:${env.PATH}`,
      DYLD_FALLBACK_LIBRARY_PATH: '/opt/homebrew/lib',
    },
    versionGem: 'jekyll',
  },
};

const ALL_ENGINE_NAMES = Object.keys(ENGINES);

// ─── Timing wrapper ────────────────────────────────────────────────────

const TIME_BIN = '/usr/bin/time';

function isDarwin() { return platform() === 'darwin'; }

function buildTimeArgs() {
  // -l on BSD (macOS) gives a multi-line resource report
  // -v on GNU (Linux) gives verbose "Maximum resident set size (kbytes)"
  return isDarwin() ? ['-l'] : ['-v'];
}

function parsePeakRssMB(stderrOut) {
  if (isDarwin()) {
    // BSD: "<bytes>  maximum resident set size"
    const m = stderrOut.match(/(\d+)\s+maximum resident set size/);
    return m ? parseInt(m[1], 10) / (1024 * 1024) : null;
  }
  // GNU: "Maximum resident set size (kbytes): <kb>"
  const m = stderrOut.match(/Maximum resident set size \(kbytes\):\s+(\d+)/);
  return m ? parseInt(m[1], 10) / 1024 : null;
}

async function timedRun(cmd, args, cwdDir, extraEnv = {}) {
  return new Promise((res, rej) => {
    const wrappedArgs = [...buildTimeArgs(), cmd, ...args];
    const t0 = hrtime.bigint();
    const child = spawn(TIME_BIN, wrappedArgs, {
      cwd: cwdDir,
      env: { ...env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderrOut = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderrOut += d.toString(); });
    child.on('error', rej);
    child.on('close', (code) => {
      const t1 = hrtime.bigint();
      const wallMs = Number(t1 - t0) / 1e6;
      if (code !== 0) {
        rej(new Error(`build failed (exit ${code})\n${stderrOut.slice(-1500)}`));
        return;
      }
      res({ wallMs, peakMemMB: parsePeakRssMB(stderrOut), stdout, stderrOut });
    });
  });
}

async function plainRun(cmd, args, cwdDir, extraEnv = {}) {
  // Used for one-shot helpers (version probes etc.) — no timing wrapper.
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, {
      cwd: cwdDir,
      env: { ...env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '', stderrOut = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderrOut += d.toString(); });
    child.on('error', rej);
    child.on('close', (code) => res({ code, stdout, stderr: stderrOut }));
  });
}

// ─── Output measurement ────────────────────────────────────────────────

async function measureOutput(outputDir) {
  const buckets = { html: 0, css: 0, js: 0, image: 0, other: 0, count: 0, total: 0 };
  await walkAdding(outputDir, buckets);
  return {
    total_files: buckets.count,
    total_bytes: buckets.total,
    html_bytes: buckets.html,
    image_bytes: buckets.image,
    css_bytes: buckets.css,
    js_bytes: buckets.js,
    other_bytes: buckets.other,
  };
}

async function walkAdding(dir, buckets) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkAdding(full, buckets);
    } else if (entry.isFile()) {
      const s = await stat(full);
      buckets.count++;
      buckets.total += s.size;
      const ext = extname(entry.name).toLowerCase();
      if (ext === '.html') buckets.html += s.size;
      else if (ext === '.css') buckets.css += s.size;
      else if (ext === '.js' || ext === '.mjs') buckets.js += s.size;
      else if (ext === '.jpg' || ext === '.jpeg' || ext === '.webp' || ext === '.png' || ext === '.avif' || ext === '.svg' || ext === '.gif')
        buckets.image += s.size;
      else buckets.other += s.size;
    }
  }
}

// ─── Cleaning ──────────────────────────────────────────────────────────

async function cleanForCold(engineRoot, engineCfg) {
  // Clean output and listed cache dirs.
  await rm(join(engineRoot, engineCfg.output), { recursive: true, force: true });
  for (const c of engineCfg.caches || []) {
    await rm(join(engineRoot, c), { recursive: true, force: true });
  }
}

// ─── Incremental: touch one post ───────────────────────────────────────

async function touchOnePost(engineRoot, engineCfg) {
  const dir = join(engineRoot, engineCfg.contentDir);
  const entries = await readdir(dir);
  const matches = entries.filter((f) => engineCfg.contentPattern.test(f)).sort();
  if (matches.length === 0) {
    throw new Error(`no posts matching pattern in ${dir}`);
  }
  const target = join(dir, matches[0]);
  const now = new Date();
  await utimes(target, now, now);
}

// ─── Aggregation ───────────────────────────────────────────────────────

function aggregate(samples) {
  const arr = samples.slice();
  const sorted = [...arr].sort((a, b) => a - b);
  const trimmed = sorted.length >= 5 ? sorted.slice(1, -1) : sorted;
  const mean = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
  const variance = trimmed.length > 1
    ? trimmed.reduce((s, x) => s + (x - mean) ** 2, 0) / (trimmed.length - 1)
    : 0;
  return {
    mean_ms: round(mean),
    stddev_ms: round(Math.sqrt(variance)),
    min_ms: round(Math.min(...arr)),
    max_ms: round(Math.max(...arr)),
    raw: arr.map(round),
    trimmed_count: trimmed.length,
  };
}

function aggregateMem(samples) {
  const valid = samples.filter((s) => s != null);
  if (valid.length === 0) return null;
  const sorted = [...valid].sort((a, b) => a - b);
  const trimmed = sorted.length >= 5 ? sorted.slice(1, -1) : sorted;
  const mean = trimmed.reduce((a, b) => a + b, 0) / trimmed.length;
  return {
    mean_mb: round1(mean),
    min_mb: round1(Math.min(...valid)),
    max_mb: round1(Math.max(...valid)),
    raw: valid.map(round1),
  };
}

function round(n) { return Math.round(n); }
function round1(n) { return Math.round(n * 10) / 10; }

// ─── Engine version probes ────────────────────────────────────────────

async function getEngineVersion(engineRoot, cfg) {
  if (cfg.versionPkg) {
    try {
      const pkgPath = join(engineRoot, 'node_modules', cfg.versionPkg, 'package.json');
      const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
      return pkg.version;
    } catch { return 'unknown'; }
  }
  if (cfg.versionCmd) {
    try {
      const r = await plainRun(cfg.versionCmd.cmd, cfg.versionCmd.args, cwd(), cfg.extraEnv || {});
      const m = r.stdout.match(/v?(\d+\.\d+\.\d+\S*)/);
      return m ? m[1] : 'unknown';
    } catch { return 'unknown'; }
  }
  if (cfg.versionGem) {
    try {
      const r = await plainRun('bundle', ['list'], engineRoot, cfg.extraEnv || {});
      const re = new RegExp(`\\s\\*\\s${cfg.versionGem}\\s\\((\\S+)\\)`);
      const m = r.stdout.match(re);
      return m ? m[1] : 'unknown';
    } catch { return 'unknown'; }
  }
  return 'unknown';
}

// ─── Metadata ──────────────────────────────────────────────────────────

async function gatherMetadata(engineName, postCount, runs) {
  const cpuModel = cpus()[0]?.model || 'unknown';
  const inDocker = env.BENCH_DOCKER === '1';
  // In Docker, prefer the host machine name passed via BENCH_HOST so result
  // files are named after the real host, not the random container ID.
  const reportedHost = inDocker && env.BENCH_HOST ? env.BENCH_HOST : hostname();
  return {
    engine: engineName,
    engine_version: await getEngineVersion(join(cwd(), ENGINES[engineName].dir), ENGINES[engineName]),
    posts: postCount,
    runs,
    hostname: reportedHost,
    container_hostname: inDocker ? hostname() : null,
    platform: `${platform()}-${arch()}`,
    cpu: cpuModel,
    memory_total_gb: Math.round(totalmem() / 1024 ** 3),
    node_version: nodeVersion,
    timestamp: new Date().toISOString(),
    docker: inDocker ? {
      profile: env.BENCH_PROFILE || 'unknown',
      cpus_limit: env.BENCH_CPUS || null,
      memory_limit: env.BENCH_MEMORY || null,
      host: env.BENCH_HOST || null,
    } : null,
  };
}

// ─── Per-engine benchmark loop ────────────────────────────────────────

async function benchmarkEngine(engineName, postCount, runs) {
  const cfg = ENGINES[engineName];
  if (!cfg) throw new Error(`unknown engine: ${engineName}`);
  const engineRoot = join(cwd(), cfg.dir);

  if (!existsSync(join(engineRoot, 'package.json')) && engineName !== 'jekyll') {
    throw new Error(`${engineName} not installed (no package.json) — run npm install in ${cfg.dir}`);
  }

  stderr.write(`\n=== ${engineName} (posts=${postCount}, runs=${runs}) ===\n`);

  const cold = [], warm = [], incr = [], coldMem = [];
  let lastOutputMeasure = null;

  for (let i = 1; i <= runs; i++) {
    stderr.write(`  run ${i}/${runs}: `);

    // Cold build
    await cleanForCold(engineRoot, cfg);
    const c = await timedRun(cfg.buildCmd, cfg.buildArgs, engineRoot, cfg.extraEnv || {});
    cold.push(c.wallMs);
    coldMem.push(c.peakMemMB);
    stderr.write(`cold ${(c.wallMs / 1000).toFixed(2)}s`);

    // Warm build (no changes)
    const w = await timedRun(cfg.buildCmd, cfg.buildArgs, engineRoot, cfg.extraEnv || {});
    warm.push(w.wallMs);
    stderr.write(`  warm ${(w.wallMs / 1000).toFixed(2)}s`);

    // Incremental: touch one post, rebuild
    await touchOnePost(engineRoot, cfg);
    const inc = await timedRun(cfg.buildCmd, cfg.buildArgs, engineRoot, cfg.extraEnv || {});
    incr.push(inc.wallMs);
    stderr.write(`  incr ${(inc.wallMs / 1000).toFixed(2)}s\n`);

    if (i === runs) {
      // Measure output once after the final cold/warm/incr pass
      lastOutputMeasure = await measureOutput(join(engineRoot, cfg.output));
    }
  }

  const metadata = await gatherMetadata(engineName, postCount, runs);

  return {
    metadata,
    results: {
      cold_build:        aggregate(cold),
      warm_build:        aggregate(warm),
      incremental_build: aggregate(incr),
      peak_memory_mb:    aggregateMem(coldMem),
      output:            lastOutputMeasure,
    },
  };
}

// ─── CLI ───────────────────────────────────────────────────────────────

function parseArgs(args) {
  const out = { engine: null, posts: 50, runs: 5 };
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') { printHelp(); exit(0); }
    const m = arg.match(/^--([\w-]+)=(.*)$/);
    if (!m) { stderr.write(`error: unknown arg ${arg}\n`); exit(2); }
    const [, k, v] = m;
    switch (k) {
      case 'engine': out.engine = v; break;
      case 'posts':  out.posts  = parseInt(v, 10); break;
      case 'runs':   out.runs   = parseInt(v, 10); break;
      default: stderr.write(`error: unknown flag --${k}\n`); exit(2);
    }
  }
  if (!out.engine) { stderr.write('error: --engine required (or "all")\n'); exit(2); }
  return out;
}

function printHelp() {
  stderr.write(`Usage: node scripts/benchmark.mjs --engine=NAME [options]

Options:
  --engine=NAME   one of: ${ALL_ENGINE_NAMES.join(', ')}, or "all"
  --posts=N       posts count for metadata + result file naming (default: 50)
                  (this script does NOT re-sync content — caller's job)
  --runs=N        number of runs per engine (default: 5; <5 skips trim)
  --help, -h      show help

Per run: cold build (clean output + caches), warm build, incremental (touch
one post). Peak RSS captured for cold builds via /usr/bin/time wrapper.

Output: results/local-{hostname}-{engine}-{posts}-{ISO timestamp}.json
`);
}

// ─── Main ──────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(argv.slice(2));
  const engines = args.engine === 'all' ? ALL_ENGINE_NAMES : [args.engine];

  const allResults = [];
  for (const eng of engines) {
    if (!ENGINES[eng]) {
      stderr.write(`error: unknown engine "${eng}"\n`);
      exit(2);
    }
    const result = await benchmarkEngine(eng, args.posts, args.runs);
    allResults.push(result);

    // Per-engine result file. Use the metadata-reported hostname so Docker
    // runs land under the host name (e.g. DarkPhoenix), not container IDs.
    const profileSuffix = result.metadata.docker?.profile ? `-${result.metadata.docker.profile}` : '';
    const fname = `local-${result.metadata.hostname}${profileSuffix}-${eng}-${args.posts}-${result.metadata.timestamp.replace(/[:.]/g, '-')}.json`;
    const outPath = join(cwd(), 'results', fname);
    await mkdir(join(cwd(), 'results'), { recursive: true });
    await writeFile(outPath, JSON.stringify(result, null, 2) + '\n');
    stderr.write(`  → ${outPath}\n`);
  }

  // Summary table
  stderr.write('\n=== Summary ===\n');
  stderr.write('engine     cold mean   warm mean   incr mean   peak RSS    output\n');
  for (const r of allResults) {
    const c = r.results.cold_build, w = r.results.warm_build, i = r.results.incremental_build;
    const m = r.results.peak_memory_mb, o = r.results.output;
    stderr.write(
      `${r.metadata.engine.padEnd(10)} ` +
      `${(c.mean_ms / 1000).toFixed(2).padStart(8)}s   ` +
      `${(w.mean_ms / 1000).toFixed(2).padStart(8)}s   ` +
      `${(i.mean_ms / 1000).toFixed(2).padStart(8)}s   ` +
      `${(m?.mean_mb ?? 0).toFixed(0).padStart(7)}MB   ` +
      `${(o.total_bytes / 1024 / 1024).toFixed(1).padStart(6)}MB ` +
      `(${o.total_files} files)\n`,
    );
  }
}

main().catch((err) => {
  stderr.write(`error: ${err.stack || err.message || err}\n`);
  exit(1);
});
