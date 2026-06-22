#!/usr/bin/env node
// scripts/build-results-index.mjs
//
// Produce results/index.json — a single bundle the dashboard at docs/index.html
// can fetch in one request. Embeds both orchestrator runs (run-*.json) and CI
// runs (ci-*.json) into one combined index.
//
// Usage:
//   node scripts/build-results-index.mjs

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cwd, exit, stderr } from 'node:process';

async function main() {
  const dir = join(cwd(), 'results');
  let entries;
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') {
      stderr.write('No results/ dir yet — nothing to index.\n');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'index.json'), JSON.stringify({ runs: [], ci: [] }, null, 2));
      return;
    }
    throw err;
  }

  const runs = [];
  const ci = [];
  for (const f of entries) {
    if (!f.endsWith('.json') || f === 'index.json') continue;
    const path = join(dir, f);
    try {
      const data = JSON.parse(await readFile(path, 'utf8'));
      if (f.startsWith('run-')) runs.push(data);
      else if (f.startsWith('ci-')) ci.push(data);
      // local-* files are absorbed into run-* by the orchestrator, skip
    } catch (err) {
      stderr.write(`warn: failed to parse ${f}: ${err.message}\n`);
    }
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const ts = (x) => x.metadata?.timestamp || x.metadata?.run_id || '';
  runs.sort((a, b) => ts(b).localeCompare(ts(a)));
  ci.sort((a, b) => ts(b).localeCompare(ts(a)));

  const out = { generated_at: new Date().toISOString(), runs, ci };
  await writeFile(join(dir, 'index.json'), JSON.stringify(out, null, 2) + '\n');
  stderr.write(`Wrote results/index.json (${runs.length} orchestrator + ${ci.length} CI runs)\n`);
}

main().catch((err) => {
  stderr.write(`error: ${err.stack || err.message || err}\n`);
  exit(1);
});
