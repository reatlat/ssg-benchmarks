#!/usr/bin/env node
// scripts/run-all.mjs
//
// Orchestrate the full benchmark across multiple post-count scenarios and all
// SSG implementations. For each scenario:
//   1. Regenerate content + images at the scenario's post count
//   2. Sync shared/ to every engine (--clean)
//   3. Run benchmark.mjs against each engine
//   4. Capture results into one combined run summary
//
// (Plan called this `run-all.sh`; same contract.)
//
// Usage:
//   node scripts/run-all.mjs                              # default: 50,500 posts × all engines × runs=5
//   node scripts/run-all.mjs --engines=eleventy,astro --posts=500
//   node scripts/run-all.mjs --full                       # adds 5000-post scenario
//   node scripts/run-all.mjs --quick                      # 50 posts × runs=3 (sanity)
//
// Output: results/run-{ISO timestamp}.json (combined summary) plus the
// per-engine per-scenario files written by benchmark.mjs.

import { spawn } from 'node:child_process';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { hostname, platform, arch } from 'node:os';
import { join, resolve } from 'node:path';
import { argv, cwd, env, exit, hrtime, stderr } from 'node:process';

const ALL_ENGINES = ['eleventy', 'astro', 'hugo', 'jekyll'];

// ─── CLI ───────────────────────────────────────────────────────────────

function parseArgs(args) {
  const out = {
    scenarios: [50, 500],
    engines: ALL_ENGINES,
    runs: 5,
    skipSync: false,
  };
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') { printHelp(); exit(0); }
    if (arg === '--full')  { out.scenarios = [50, 500, 5000]; continue; }
    if (arg === '--quick') { out.scenarios = [50]; out.runs = 3; continue; }
    if (arg === '--skip-sync') { out.skipSync = true; continue; }
    const m = arg.match(/^--([\w-]+)=(.*)$/);
    if (!m) { stderr.write(`error: unknown arg ${arg}\n`); exit(2); }
    const [, k, v] = m;
    switch (k) {
      case 'posts':
      case 'scenarios':
        out.scenarios = v.split(',').map((s) => parseInt(s.trim(), 10)).filter((n) => n > 0);
        break;
      case 'engines':
        out.engines = v.split(',').map((s) => s.trim()).filter(Boolean);
        for (const eng of out.engines) {
          if (!ALL_ENGINES.includes(eng)) {
            stderr.write(`error: unknown engine "${eng}", must be one of: ${ALL_ENGINES.join(', ')}\n`);
            exit(2);
          }
        }
        break;
      case 'runs':
        out.runs = parseInt(v, 10);
        break;
      default:
        stderr.write(`error: unknown flag --${k}\n`);
        exit(2);
    }
  }
  return out;
}

function printHelp() {
  stderr.write(`Usage: node scripts/run-all.mjs [options]

Options:
  --scenarios=L       Comma-separated post counts (default: 50,500)
                      Alias: --posts=L
  --engines=L         Comma-separated subset of: ${ALL_ENGINES.join(', ')}
  --runs=N            Runs per (engine, scenario) (default: 5)
  --full              Shorthand: --scenarios=50,500,5000
  --quick             Shorthand: --scenarios=50 --runs=3 (sanity-check)
  --skip-sync         Don't regenerate/sync — assume content matches first scenario
  --help, -h          Show help

Workflow per scenario:
  1. node scripts/generate-content.mjs --count=N --seed=42
  2. node scripts/generate-images.mjs  --count=N --seed=42
  3. node scripts/sync-shared.mjs --clean
  4. node scripts/benchmark.mjs --engine=X --posts=N --runs=R   (per engine)

Output:
  results/local-{host}-{engine}-{N}-{ts}.json   per-engine per-scenario
  results/run-{ts}.json                         combined summary

Rough ETA on M3 Max:
  50 posts:    ~4 min × len(engines)/4
  500 posts:   ~40 min (extrapolated, image processing scales linearly)
  5000 posts:  ~6 hours (Jekyll dominates — ruby-vips through FFI)
`);
}

// ─── Subprocess helper (inherit stdio so user sees live output) ───────

function runScript(cmd, args, opts = {}) {
  return new Promise((res, rej) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd || cwd(),
      env: { ...env, ...(opts.extraEnv || {}) },
      stdio: 'inherit',
    });
    child.on('error', rej);
    child.on('close', (code) => code === 0
      ? res()
      : rej(new Error(`${cmd} ${args.join(' ')} → exit ${code}`)));
  });
}

// ─── Result-file discovery ────────────────────────────────────────────

async function findResultFile(engineName, postCount, sinceTimestampMs) {
  const dir = join(cwd(), 'results');
  let entries;
  try { entries = await readdir(dir); } catch { return null; }
  // Filename: local-{host}[-{profile}]-{engine}-{posts}-{ts}.json
  // Match files newer than sinceTimestampMs whose name contains -{engine}-{posts}-
  const tail = `-${engineName}-${postCount}-`;
  const matches = [];
  for (const f of entries) {
    if (!f.startsWith('local-') || !f.endsWith('.json')) continue;
    if (!f.includes(tail)) continue;
    const fullPath = join(dir, f);
    const { mtimeMs } = await import('node:fs').then((m) => m.promises.stat(fullPath));
    if (mtimeMs >= sinceTimestampMs) matches.push({ fullPath, mtimeMs });
  }
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]?.fullPath || null;
}

// ─── Pretty time ─────────────────────────────────────────────────────

function fmtSec(ms) { return (ms / 1000).toFixed(2) + 's'; }
function fmtMB(mb)  { return (mb ?? 0).toFixed(0) + 'MB'; }

// ─── Main ────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(argv.slice(2));

  stderr.write(`\n┌─────────────────────────────────────────────────────────────\n`);
  stderr.write(`│ ssg-benchmarks orchestrator\n`);
  stderr.write(`│   host:      ${hostname()} (${platform()}-${arch()})\n`);
  stderr.write(`│   scenarios: ${args.scenarios.join(', ')} posts\n`);
  stderr.write(`│   engines:   ${args.engines.join(', ')}\n`);
  stderr.write(`│   runs:      ${args.runs}\n`);
  stderr.write(`└─────────────────────────────────────────────────────────────\n`);

  const orchStart = Date.now();
  const results = { scenarios: {} };

  for (const scenario of args.scenarios) {
    const sStart = Date.now();
    stderr.write(`\n══ Scenario: ${scenario} posts ══\n`);

    if (!args.skipSync) {
      stderr.write(`Regenerating content...\n`);
      await runScript('node', ['scripts/generate-content.mjs', `--count=${scenario}`, '--seed=42']);
      stderr.write(`Regenerating images... (this is the slow part for large counts)\n`);
      await runScript('node', ['scripts/generate-images.mjs', `--count=${scenario}`, '--seed=42']);
      stderr.write(`Syncing to engines (${args.engines.join(',')})...\n`);
      await runScript('node', [
        'scripts/sync-shared.mjs',
        '--clean',
        `--engines=${args.engines.join(',')}`,
      ]);
    } else {
      stderr.write(`(skipping sync — assuming content already at ${scenario} posts)\n`);
    }

    results.scenarios[scenario] = {};
    for (const eng of args.engines) {
      const since = Date.now() - 5000; // 5s back-off for clock skew
      await runScript('node', [
        'scripts/benchmark.mjs',
        `--engine=${eng}`,
        `--posts=${scenario}`,
        `--runs=${args.runs}`,
      ]);
      const file = await findResultFile(eng, scenario, since);
      if (!file) {
        stderr.write(`warn: result file for ${eng}/${scenario} not found\n`);
        continue;
      }
      const data = JSON.parse(await readFile(file, 'utf8'));
      results.scenarios[scenario][eng] = data;
    }

    const sElapsedSec = (Date.now() - sStart) / 1000;
    stderr.write(`\n  Scenario ${scenario}: completed in ${(sElapsedSec / 60).toFixed(1)} min\n`);

    // ETA for remaining scenarios — extrapolate linearly with post count
    const remaining = args.scenarios.filter((s) => s > scenario);
    if (remaining.length > 0) {
      const perPost = sElapsedSec / scenario;
      const projected = remaining.reduce((sum, n) => sum + n * perPost, 0);
      stderr.write(`  ETA for remaining ${remaining.length} scenario(s): ~${(projected / 60).toFixed(0)} min\n`);
    }
  }

  const orchEnd = Date.now();
  const ts = new Date(orchEnd).toISOString().replace(/[:.]/g, '-').slice(0, 19);
  results.metadata = {
    timestamp: new Date(orchEnd).toISOString(),
    hostname: hostname(),
    platform: `${platform()}-${arch()}`,
    scenarios: args.scenarios,
    engines: args.engines,
    runs: args.runs,
    orchestrator_duration_sec: Math.round((orchEnd - orchStart) / 1000),
  };
  await mkdir(join(cwd(), 'results'), { recursive: true });
  const summaryPath = join(cwd(), 'results', `run-${ts}.json`);
  await writeFile(summaryPath, JSON.stringify(results, null, 2) + '\n');

  // Print summary table
  stderr.write('\n┌─────────────────────────────────────────────────────────────\n');
  stderr.write('│ Summary\n');
  stderr.write('└─────────────────────────────────────────────────────────────\n\n');

  const colWidth = 12;
  stderr.write(' '.repeat(20));
  for (const eng of args.engines) stderr.write(eng.padStart(colWidth));
  stderr.write('\n');
  stderr.write('─'.repeat(20 + colWidth * args.engines.length) + '\n');

  for (const scenario of args.scenarios) {
    for (const metric of ['cold_build', 'warm_build', 'incremental_build']) {
      const label = `${scenario}p ${metric.replace('_build', '')}`;
      stderr.write(label.padEnd(20));
      for (const eng of args.engines) {
        const data = results.scenarios[scenario]?.[eng];
        if (!data) {
          stderr.write('—'.padStart(colWidth));
        } else {
          stderr.write(fmtSec(data.results[metric].mean_ms).padStart(colWidth));
        }
      }
      stderr.write('\n');
    }
    stderr.write('peak RSS'.padEnd(20));
    for (const eng of args.engines) {
      const data = results.scenarios[scenario]?.[eng];
      stderr.write((data ? fmtMB(data.results.peak_memory_mb?.mean_mb) : '—').padStart(colWidth));
    }
    stderr.write('\n');
    stderr.write('output (MB)'.padEnd(20));
    for (const eng of args.engines) {
      const data = results.scenarios[scenario]?.[eng];
      const mb = data ? (data.results.output.total_bytes / 1024 / 1024).toFixed(1) : '—';
      stderr.write(mb.padStart(colWidth));
    }
    stderr.write('\n\n');
  }

  stderr.write(`Wrote: ${summaryPath}\n`);
  stderr.write(`Total orchestrator time: ${((orchEnd - orchStart) / 60000).toFixed(1)} min\n`);
}

main().catch((err) => {
  stderr.write(`\nerror: ${err.stack || err.message || err}\n`);
  exit(1);
});
