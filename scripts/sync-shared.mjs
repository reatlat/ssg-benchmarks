#!/usr/bin/env node
// scripts/sync-shared.mjs
//
// Copy shared/ fixtures into each implementation in its expected layout.
// Uses hard links (fs.link) for speed and zero disk overhead; falls back to
// copyFile if cross-device (EXDEV).
//
// Usage:
//   node scripts/sync-shared.mjs                       # all 4 engines
//   node scripts/sync-shared.mjs --engines=astro,hugo  # filter
//   node scripts/sync-shared.mjs --clean               # rm -rf targets first
//
// Layout per engine:
//
//   eleventy:
//     shared/content/posts/  → src/posts/
//     shared/content/pages/  → src/pages/
//     shared/images/         → src/images/
//     shared/data/           → src/_data/
//
//   astro:
//     shared/content/posts/  → src/content/posts/
//     shared/content/pages/  → src/pages-content/
//     shared/images/         → src/assets/images/
//     shared/data/           → src/data/
//
//   hugo:
//     shared/content/posts/  → content/posts/
//     shared/content/pages/  → content/
//     shared/images/         → assets/images/
//     shared/data/           → data/
//
//   jekyll (special):
//     shared/content/posts/  → _posts/  (renamed YYYY-MM-DD-post-NNNN.md)
//     shared/content/pages/  → _pages/
//     shared/images/         → assets/images/
//     shared/data/           → _data/

import {
  copyFile, link, mkdir, readdir, readFile, rm, stat, unlink,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, cwd, exit, hrtime, stderr } from 'node:process';

// ─── Constants ──────────────────────────────────────────────────────────

const ALL_ENGINES = ['eleventy', 'astro', 'hugo', 'jekyll'];

const ENGINE_LAYOUT = {
  eleventy: {
    posts:  'src/posts',
    pages:  'src/pages',
    images: 'src/images',
    data:   'src/_data',
  },
  astro: {
    posts:  'src/content/posts',
    pages:  'src/pages-content',
    images: 'src/assets/images',
    data:   'src/data',
  },
  hugo: {
    posts:  'content/posts',
    pages:  'content',
    images: 'assets/images',
    data:   'data',
  },
  jekyll: {
    posts:  '_posts',
    pages:  '_pages',
    images: 'assets/images',
    data:   '_data',
  },
};

const SHARED = {
  posts:  'shared/content/posts',
  pages:  'shared/content/pages',
  images: 'shared/images',
  data:   'shared/data',
};

// ─── File ops ───────────────────────────────────────────────────────────

async function linkOrCopy(src, dest) {
  // Idempotent: remove any existing dest first, then hard-link.
  try {
    await unlink(dest);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  try {
    await link(src, dest);
  } catch (err) {
    if (err.code === 'EXDEV' || err.code === 'EPERM' || err.code === 'EACCES') {
      // Cross-device or filesystem doesn't allow hard links — fall back to copy.
      await copyFile(src, dest);
    } else {
      throw err;
    }
  }
}

async function cleanByPattern(dir, regex) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  await Promise.all(
    entries
      .filter((name) => regex.test(name))
      .map((name) => unlink(join(dir, name))),
  );
}

async function countFilesRecursive(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return 0;
    throw err;
  }
  let n = 0;
  for (const entry of entries) {
    if (entry.isDirectory()) {
      n += await countFilesRecursive(join(dir, entry.name));
    } else if (entry.isFile()) {
      n++;
    }
  }
  return n;
}

// Recursively sync srcDir → destDir using hard links, batched parallelism.
// `transformName(filename)` optionally remaps top-level filenames (Jekyll).
async function syncTree(srcDir, destDir, transformName = null, batchSize = 100) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile());
  const dirs = entries.filter((e) => e.isDirectory());

  let count = 0;
  for (let i = 0; i < files.length; i += batchSize) {
    const slice = files.slice(i, i + batchSize);
    await Promise.all(slice.map(async (entry) => {
      const srcPath = join(srcDir, entry.name);
      const destName = transformName ? transformName(entry.name) : entry.name;
      await linkOrCopy(srcPath, join(destDir, destName));
    }));
    count += slice.length;
  }

  // Recurse into subdirs (no transform applied to nested files).
  for (const sub of dirs) {
    count += await syncTree(join(srcDir, sub.name), join(destDir, sub.name), null, batchSize);
  }

  return count;
}

// ─── Jekyll filename transform ─────────────────────────────────────────

function makeJekyllRenamer(dateBySlug) {
  return (filename) => {
    const m = filename.match(/^(\d{4,})-post\.md$/);
    if (!m) return filename;
    const slug = `post-${m[1]}`;
    const dateStr = dateBySlug.get(slug);
    if (!dateStr) {
      throw new Error(`sync: no date in posts.json for slug "${slug}"`);
    }
    return `${dateStr.slice(0, 10)}-${slug}.md`;
  };
}

async function loadPostIndex(repoRoot) {
  const path = join(repoRoot, SHARED.data, 'posts.json');
  const raw = await readFile(path, 'utf8');
  const arr = JSON.parse(raw);
  const map = new Map();
  for (const post of arr) map.set(post.slug, post.date);
  return map;
}

// ─── Per-engine sync ───────────────────────────────────────────────────

async function syncEngine(engine, repoRoot, opts) {
  const layout = ENGINE_LAYOUT[engine];
  const engineRoot = join(repoRoot, 'implementations', engine);

  const targets = {
    posts:  join(engineRoot, layout.posts),
    pages:  join(engineRoot, layout.pages),
    images: join(engineRoot, layout.images),
    data:   join(engineRoot, layout.data),
  };

  if (opts.clean) {
    // Dedup: pages target may equal/contain posts target (Hugo).
    const seen = new Set();
    for (const [kind, t] of Object.entries(targets)) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (kind === 'data') {
        // Don't nuke the whole data dir — engines may keep plugin config there
        // (e.g., Jekyll's _data/picture.yml for jekyll_picture_tag). Only remove
        // the .json files we sync from shared/data/.
        await cleanByPattern(t, /\.json$/);
      } else {
        await rm(t, { recursive: true, force: true });
      }
    }
  }

  const t0 = hrtime.bigint();

  const postsXform = engine === 'jekyll' ? makeJekyllRenamer(opts.dateBySlug) : null;
  const postsCount  = await syncTree(join(repoRoot, SHARED.posts),  targets.posts,  postsXform);
  const pagesCount  = await syncTree(join(repoRoot, SHARED.pages),  targets.pages);
  const imagesCount = await syncTree(join(repoRoot, SHARED.images), targets.images);
  const dataCount   = await syncTree(join(repoRoot, SHARED.data),   targets.data);

  const t1 = hrtime.bigint();
  const seconds = Number(t1 - t0) / 1e9;

  // Validate: source vs destination counts must match.
  const expected = {
    posts:  await countFilesRecursive(join(repoRoot, SHARED.posts)),
    pages:  await countFilesRecursive(join(repoRoot, SHARED.pages)),
    images: await countFilesRecursive(join(repoRoot, SHARED.images)),
    data:   await countFilesRecursive(join(repoRoot, SHARED.data)),
  };
  const actual = {
    posts:  await countFilesRecursive(targets.posts),
    pages:  await countFilesRecursive(targets.pages),
    images: await countFilesRecursive(targets.images),
    data:   await countFilesRecursive(targets.data),
  };

  // Hugo special case: pages dir = content/, which also contains posts/.
  // So actual.pages will include posts files. Adjust expectation.
  if (engine === 'hugo') {
    actual.pages -= actual.posts;
  }

  for (const kind of Object.keys(expected)) {
    // For data dir, allow engine-specific extras (e.g., Jekyll's picture.yml).
    // We just need at least the expected count present.
    if (kind === 'data') {
      if (actual[kind] < expected[kind]) {
        throw new Error(
          `sync ${engine}/${kind}: expected at least ${expected[kind]} files, got ${actual[kind]}`,
        );
      }
    } else if (actual[kind] !== expected[kind]) {
      throw new Error(
        `sync ${engine}/${kind}: expected ${expected[kind]} files, got ${actual[kind]}`,
      );
    }
  }

  return {
    engine, seconds,
    counts: { posts: postsCount, pages: pagesCount, images: imagesCount, data: dataCount },
  };
}

// ─── CLI ───────────────────────────────────────────────────────────────

function parseArgs(args) {
  const out = { engines: ALL_ENGINES, clean: false };
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') { printHelp(); exit(0); }
    if (arg === '--clean') { out.clean = true; continue; }
    const m = arg.match(/^--([\w-]+)=(.*)$/);
    if (!m) {
      stderr.write(`error: unknown argument: ${arg}\n`);
      exit(2);
    }
    const [, key, value] = m;
    switch (key) {
      case 'engines': {
        const list = value.split(',').map((s) => s.trim()).filter(Boolean);
        for (const e of list) {
          if (!ALL_ENGINES.includes(e)) {
            stderr.write(`error: unknown engine "${e}", must be one of: ${ALL_ENGINES.join(', ')}\n`);
            exit(2);
          }
        }
        out.engines = list;
        break;
      }
      default:
        stderr.write(`error: unknown flag --${key}\n`);
        exit(2);
    }
  }
  return out;
}

function printHelp() {
  stderr.write(`Usage: node scripts/sync-shared.mjs [options]

Options:
  --engines=LIST   Comma-separated subset of: ${ALL_ENGINES.join(', ')}
                   (default: all four)
  --clean          rm -rf the synced subdirs in each engine before syncing
  --help, -h       Show this help

Hard-links shared/ fixtures into implementations/<engine>/ in the layout each
engine expects. Hard links share inodes — syncing 5000 images across 4 engines
costs no extra disk space. Falls back to copyFile across filesystems.

Idempotent without --clean: re-running produces the same result.
`);
}

// ─── Main ──────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(argv.slice(2));
  const repoRoot = cwd();

  // Pre-flight: shared/ must exist and be populated.
  for (const path of Object.values(SHARED)) {
    try {
      await stat(join(repoRoot, path));
    } catch (err) {
      if (err.code === 'ENOENT') {
        stderr.write(`error: missing ${path} — run generate-content.mjs and generate-images.mjs first\n`);
        exit(1);
      }
      throw err;
    }
  }

  const dateBySlug = await loadPostIndex(repoRoot);

  const t0 = hrtime.bigint();
  const results = [];
  for (const engine of args.engines) {
    stderr.write(`Syncing ${engine}...\n`);
    const result = await syncEngine(engine, repoRoot, { clean: args.clean, dateBySlug });
    results.push(result);
    const c = result.counts;
    stderr.write(
      `  ${engine}: ${c.posts} posts, ${c.pages} pages, ${c.images} images, ` +
      `${c.data} data file(s) in ${result.seconds.toFixed(2)}s\n`,
    );
  }
  const t1 = hrtime.bigint();
  const total = Number(t1 - t0) / 1e9;
  stderr.write(`\nDone in ${total.toFixed(1)}s\n`);
}

main().catch((err) => {
  stderr.write(`error: ${err.stack || err.message || err}\n`);
  exit(1);
});
