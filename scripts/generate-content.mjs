#!/usr/bin/env node
// scripts/generate-content.mjs
//
// Deterministically generate realistic markdown blog posts and static pages
// as the shared content source for every SSG implementation in the benchmark.
//
// Zero npm dependencies — runnable on a clean Node 20+ checkout without
// `npm install`. PRNG is inlined (cyrb128 + sfc32, public domain).
//
// Usage:
//   node scripts/generate-content.mjs \
//     --count=500 \
//     --seed=42 \
//     --output=shared/content \
//     --ref-date=2026-04-26
//
// Idempotent: same --count + --seed + --ref-date → byte-identical output.

import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { argv, cwd, exit, hrtime, stderr } from 'node:process';

// ─── Constants ──────────────────────────────────────────────────────────

const TAGS = [
  'javascript', 'typescript', 'performance', 'accessibility', 'design',
  'security', 'devops', 'frontend', 'backend', 'tooling',
  'css', 'html', 'react', 'vue', 'astro',
  'eleventy', 'hugo', 'jekyll', 'ssg', 'web',
];

const CATEGORIES = [
  'engineering', 'design', 'product', 'performance',
  'security', 'tutorials', 'opinion', 'news',
];

const AUTHORS = [
  'alex-vance', 'jordan-park', 'sasha-okafor', 'mira-chen', 'theo-bennett',
];

const PAGES = [
  'about', 'contact', 'privacy', 'terms', 'faq', 'careers',
  'press', 'brand', 'support', 'services', 'team', 'changelog',
];

const CODE_LANGUAGES = ['js', 'python', 'bash', 'css'];

const WORDS = (
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor ' +
  'incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud ' +
  'exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute ' +
  'irure in reprehenderit voluptate velit esse cillum eu fugiat nulla pariatur ' +
  'excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt ' +
  'mollit anim id est laborum at vero eos accusamus iusto odio dignissimos ducimus ' +
  'blanditiis praesentium voluptatum deleniti atque corrupti quos dolores quas ' +
  'molestias excepturi occaecati cupiditate similique mollitia animi laborum ' +
  'dolorum fuga harum quidem rerum facilis distinctio nam libero tempore cum soluta ' +
  'nobis eligendi optio cumque impedit minus quod maxime placeat facere possimus ' +
  'omnis assumenda repellendus temporibus autem quibusdam officiis debitis aut ' +
  'necessitatibus saepe eveniet voluptates repudiandae recusandae itaque earum hic ' +
  'tenetur sapiente delectus reiciendis maiores alias perferendis doloribus ' +
  'asperiores repellat'
).split(/\s+/);

const TITLE_ADJ = [
  'quiet', 'strange', 'forgotten', 'practical', 'subtle', 'elegant',
  'compact', 'distant', 'efficient', 'durable', 'modest', 'unfashionable',
];
const TITLE_NOUNS = [
  'voyage', 'compromise', 'pattern', 'discipline', 'method', 'system',
  'frontier', 'apex', 'baseline', 'frame', 'thread', 'grid',
];
const TITLE_TOPICS = [
  'static sites', 'web performance', 'build tools', 'design systems',
  'accessibility', 'image processing', 'CSS architecture', 'data fetching',
  'caching', 'asset bundling', 'incremental builds', 'hot reload',
];
const TITLE_VERBS = [
  'rethinking', 'measuring', 'auditing', 'rebuilding', 'tuning',
  'profiling', 'comparing', 'documenting',
];

const H2_HEADINGS = [
  'the basics', 'context and motivation', 'how it works',
  'design tradeoffs', 'a brief history', 'practical examples',
  'in the wild', 'trying it out', 'the implementation',
  'looking at the numbers',
];
const H3_HEADINGS = [
  'a closer look', 'the edge cases', 'an alternative',
  'caveats', 'going further',
];
const PAGE_H2 = [
  'overview', 'background', 'how we work', 'getting in touch',
  'principles', 'frequently asked',
];

const LINK_LABELS = [
  'this approach', 'the underlying spec', 'a related discussion',
  'this benchmark', 'further reading', 'their methodology',
  'the original article',
];
const LINK_URLS = [
  'https://example.com/article',
  'https://example.com/spec',
  'https://example.com/post',
  '/posts/post-0001/',
  '/about/',
];

const CODE_SAMPLES = {
  js: [
    '// fetch and parse posts',
    "import { readFile } from 'node:fs/promises';",
    '',
    'export async function loadPosts(path) {',
    "  const raw = await readFile(path, 'utf8');",
    '  return JSON.parse(raw);',
    '}',
  ],
  python: [
    '# parse a markdown file',
    'from pathlib import Path',
    'import frontmatter',
    '',
    'def load(path: Path):',
    '    return frontmatter.load(path)',
  ],
  bash: [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    'for f in posts/*.md; do',
    '  echo "processing $f"',
    'done',
  ],
  css: [
    '.prose {',
    '  max-width: 65ch;',
    '  line-height: 1.6;',
    '  color: #1a1a1a;',
    '}',
  ],
};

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

// ─── RNG helpers ────────────────────────────────────────────────────────

function intInRange(rng, min, max) {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function sample(rng, arr, n) {
  const copy = arr.slice();
  const out = [];
  const want = Math.min(n, copy.length);
  for (let i = 0; i < want; i++) {
    const idx = Math.floor(rng() * copy.length);
    out.push(copy[idx]);
    copy.splice(idx, 1);
  }
  return out;
}

// ─── Text helpers ───────────────────────────────────────────────────────

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function pad(n, w = 4) {
  return String(n).padStart(w, '0');
}

function sentence(rng, minWords = 12, maxWords = 24) {
  const len = intInRange(rng, minWords, maxWords);
  const words = [];
  for (let i = 0; i < len; i++) words.push(pick(rng, WORDS));
  let s = words.join(' ');
  s = capitalize(s);
  const r = rng();
  s += r < 0.85 ? '.' : r < 0.95 ? '?' : '!';
  return s;
}

function paragraph(rng, minSent = 5, maxSent = 10) {
  const len = intInRange(rng, minSent, maxSent);
  const out = [];
  for (let i = 0; i < len; i++) out.push(sentence(rng));
  return out.join(' ');
}

function paragraphWithLink(rng, minSent = 5, maxSent = 10) {
  const para = paragraph(rng, minSent, maxSent);
  const sentences = para.split(/(?<=[.!?])\s+/);
  const idx = intInRange(rng, 0, sentences.length - 1);
  const label = pick(rng, LINK_LABELS);
  const url = pick(rng, LINK_URLS);
  sentences[idx] = sentences[idx].replace(/[.!?]$/, ` — see [${label}](${url}).`);
  return sentences.join(' ');
}

// ─── Title / excerpt ────────────────────────────────────────────────────

function generateTitle(rng, n) {
  const templates = [
    () => `The ${pick(rng, TITLE_ADJ)} ${pick(rng, TITLE_NOUNS)} of ${pick(rng, TITLE_TOPICS)}`,
    () => `${capitalize(pick(rng, TITLE_VERBS))} ${pick(rng, TITLE_TOPICS)}`,
    () => `${intInRange(rng, 3, 12)} things I learned about ${pick(rng, TITLE_TOPICS)}`,
    () => `Why ${pick(rng, TITLE_TOPICS)} matters in ${intInRange(rng, 2024, 2026)}`,
    () => `Notes on ${pick(rng, TITLE_TOPICS)}`,
  ];
  return `Post ${pad(n)}: ${pick(rng, templates)()}`;
}

function generateExcerpt(rng) {
  return sentence(rng, 10, 18) + ' ' + sentence(rng, 8, 14);
}

// ─── Body element generators ────────────────────────────────────────────

function generateList(rng) {
  const ordered = rng() < 0.4;
  const len = intInRange(rng, 4, 6);
  const out = [];
  for (let i = 0; i < len; i++) {
    const prefix = ordered ? `${i + 1}.` : '-';
    out.push(`${prefix} ${capitalize(sentence(rng, 6, 14))}`);
  }
  return out.join('\n');
}

function generateCodeBlock(rng) {
  const lang = pick(rng, CODE_LANGUAGES);
  return ['```' + lang, ...CODE_SAMPLES[lang], '```'].join('\n');
}

function generateTable(rng) {
  const headers = sample(
    rng,
    ['metric', 'engine', 'value', 'baseline', 'delta', 'units', 'notes', 'category', 'date'],
    3,
  );
  const rows = intInRange(rng, 4, 5);
  const lines = [];
  lines.push('| ' + headers.join(' | ') + ' |');
  lines.push('| ' + headers.map(() => '---').join(' | ') + ' |');
  for (let r = 0; r < rows; r++) {
    const cells = headers.map(() => {
      const t = rng();
      if (t < 0.4) return String(intInRange(rng, 1, 9999));
      if (t < 0.7) return pick(rng, WORDS);
      return pick(rng, ['fast', 'slow', 'baseline', 'optimized', 'pending', 'verified', 'partial']);
    });
    lines.push('| ' + cells.join(' | ') + ' |');
  }
  return lines.join('\n');
}

function generateBody(rng, n) {
  const lines = [];
  const [h2a, h2b] = sample(rng, H2_HEADINGS, 2);

  // Opening paragraphs
  lines.push(paragraph(rng, 5, 8));
  lines.push('');
  lines.push(paragraphWithLink(rng, 6, 10));
  lines.push('');

  // H2 #1 + body + blockquote + list
  lines.push(`## ${capitalize(h2a)}`);
  lines.push('');
  lines.push(paragraph(rng, 6, 11));
  lines.push('');
  lines.push(`> ${sentence(rng, 16, 32)}`);
  lines.push('');
  lines.push(generateList(rng));
  lines.push('');

  // H2 #2 + body + code
  lines.push(`## ${capitalize(h2b)}`);
  lines.push('');
  lines.push(paragraph(rng, 5, 9));
  lines.push('');
  lines.push(generateCodeBlock(rng));
  lines.push('');

  // Optional H3
  if (rng() < 0.6) {
    lines.push(`### ${capitalize(pick(rng, H3_HEADINGS))}`);
    lines.push('');
  }

  // Table + body
  lines.push(generateTable(rng));
  lines.push('');
  lines.push(paragraph(rng, 5, 8));
  lines.push('');

  // Inline image — same source as hero, engine will resize for inline display
  const altWord = pick(rng, ['inline figure', 'supporting visualization', 'a diagram', 'screenshot', 'reference photograph']);
  lines.push(`![${capitalize(altWord)}](posts/${pad(n)}.jpg)`);
  lines.push('');

  // Closing paragraph with link
  lines.push(paragraphWithLink(rng, 4, 7));
  lines.push('');

  return lines.join('\n');
}

// ─── Date distribution ──────────────────────────────────────────────────

const THREE_YEARS_MS = 3 * 365.25 * 24 * 60 * 60 * 1000;

function distributeDate(n, count, refDate, rng) {
  const refMs = new Date(refDate + 'T12:00:00.000Z').getTime();
  const startMs = refMs - THREE_YEARS_MS;
  const stepMs = THREE_YEARS_MS / Math.max(count, 1);
  const baseMs = startMs + (n - 1) * stepMs;
  const jitterMs = (rng() - 0.5) * stepMs * 0.5;
  return new Date(baseMs + jitterMs).toISOString();
}

// ─── Frontmatter emitters ──────────────────────────────────────────────

function postFrontmatter(meta) {
  const lines = [
    '---',
    `title: ${JSON.stringify(meta.title)}`,
    `date: ${meta.date}`,
    `slug: ${JSON.stringify(meta.slug)}`,
    'tags:',
    ...meta.tags.map((t) => `  - ${JSON.stringify(t)}`),
    `category: ${JSON.stringify(meta.category)}`,
    `excerpt: ${JSON.stringify(meta.excerpt)}`,
    `image: ${JSON.stringify(meta.image)}`,
    `author: ${JSON.stringify(meta.author)}`,
    '---',
    '',
    '',
  ];
  return lines.join('\n');
}

function pageFrontmatter(meta) {
  return [
    '---',
    `title: ${JSON.stringify(meta.title)}`,
    `date: ${meta.date}`,
    `slug: ${JSON.stringify(meta.slug)}`,
    `excerpt: ${JSON.stringify(meta.excerpt)}`,
    `author: ${JSON.stringify(meta.author)}`,
    '---',
    '',
    '',
  ].join('\n');
}

// ─── Post / page builders ──────────────────────────────────────────────

function buildPost(n, count, refDate, masterSeed) {
  const rng = makeRng(`${masterSeed}:post:${n}`);
  const meta = {
    title: generateTitle(rng, n),
    date: distributeDate(n, count, refDate, rng),
    slug: `post-${pad(n)}`,
    tags: sample(rng, TAGS, intInRange(rng, 2, 4)),
    category: pick(rng, CATEGORIES),
    excerpt: generateExcerpt(rng),
    image: `posts/${pad(n)}.jpg`,
    author: pick(rng, AUTHORS),
  };
  const body = generateBody(rng, n);
  return {
    filename: `${pad(n)}-post.md`,
    content: postFrontmatter(meta) + body + '\n',
    meta,
  };
}

function buildPage(slug, refDate, masterSeed) {
  const rng = makeRng(`${masterSeed}:page:${slug}`);
  const refMs = new Date(refDate + 'T12:00:00.000Z').getTime();
  const date = new Date(refMs - intInRange(rng, 30, 365) * 86400000).toISOString();
  const titleCase = slug
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  const meta = {
    title: titleCase,
    date,
    slug,
    excerpt: generateExcerpt(rng),
    author: pick(rng, AUTHORS),
  };

  const lines = [];
  const paraCount = intInRange(rng, 5, 8);
  for (let i = 0; i < paraCount; i++) {
    if (i > 0 && rng() < 0.35) {
      lines.push(`## ${capitalize(pick(rng, PAGE_H2))}`);
      lines.push('');
    }
    lines.push(paragraph(rng, 5, 9));
    lines.push('');
  }

  return {
    filename: `${slug}.md`,
    content: pageFrontmatter(meta) + lines.join('\n') + '\n',
    meta,
  };
}

// ─── Filesystem helpers ────────────────────────────────────────────────

async function cleanMarkdown(dir) {
  let entries;
  try {
    entries = await readdir(dir);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  await Promise.all(
    entries
      .filter((f) => f.endsWith('.md'))
      .map((f) => unlink(join(dir, f))),
  );
}

// ─── CLI ───────────────────────────────────────────────────────────────

function parseArgs(args) {
  const out = {
    count: 500,
    seed: '42',
    output: 'shared/content',
    refDate: '2026-04-26',
    dataOutput: null,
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
      case 'ref-date': out.refDate = value; break;
      case 'data-output': out.dataOutput = value; break;
      default:
        stderr.write(`error: unknown flag --${key}\n`);
        exit(2);
    }
  }
  if (!Number.isInteger(out.count) || out.count <= 0) {
    stderr.write('error: --count must be a positive integer\n');
    exit(2);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.refDate)) {
    stderr.write('error: --ref-date must be YYYY-MM-DD\n');
    exit(2);
  }
  return out;
}

function printHelp() {
  stderr.write(`Usage: node scripts/generate-content.mjs [options]

Options:
  --count=N           Number of posts to generate (default: 500)
  --seed=STR          Reproducibility seed (default: 42)
  --output=DIR        Content output directory (default: shared/content)
  --data-output=DIR   Index JSON output directory (default: <output>/../data)
  --ref-date=YYYY-MM-DD  Reference date for date distribution (default: 2026-04-26)
  --help, -h          Show this help

Idempotent: same --count, --seed, --ref-date → byte-identical output.
`);
}

// ─── Main ──────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(argv.slice(2));
  const t0 = hrtime.bigint();

  const repoRoot = cwd();
  const contentDir = resolve(repoRoot, args.output);
  const postsDir = join(contentDir, 'posts');
  const pagesDir = join(contentDir, 'pages');
  const dataDir = args.dataOutput
    ? resolve(repoRoot, args.dataOutput)
    : resolve(contentDir, '..', 'data');

  await mkdir(postsDir, { recursive: true });
  await mkdir(pagesDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });

  await cleanMarkdown(postsDir);
  await cleanMarkdown(pagesDir);

  // Posts (batched parallel writes)
  const postIndex = new Array(args.count);
  const batchSize = 100;
  let written = 0;

  for (let start = 1; start <= args.count; start += batchSize) {
    const end = Math.min(start + batchSize - 1, args.count);
    const tasks = [];
    for (let n = start; n <= end; n++) {
      tasks.push((async () => {
        const post = buildPost(n, args.count, args.refDate, args.seed);
        await writeFile(join(postsDir, post.filename), post.content);
        postIndex[n - 1] = post.meta;
      })());
    }
    await Promise.all(tasks);
    written = end;
    stderr.write(`Generated ${written}/${args.count} posts...\n`);
  }

  // Pages (sequential — only ~12)
  for (const slug of PAGES) {
    const page = buildPage(slug, args.refDate, args.seed);
    await writeFile(join(pagesDir, page.filename), page.content);
  }

  // Index JSON — flat array, friendly for engine data layers
  const indexJson = JSON.stringify(postIndex, null, 2) + '\n';
  await writeFile(join(dataDir, 'posts.json'), indexJson);

  const t1 = hrtime.bigint();
  const ms = Number(t1 - t0) / 1e6;
  stderr.write(
    `\nGenerated ${args.count} posts (${PAGES.length} pages, ` +
    `${args.count + PAGES.length} total) in ${ms.toFixed(0)} ms\n`,
  );
}

main().catch((err) => {
  stderr.write(`error: ${err.stack || err.message || err}\n`);
  exit(1);
});
