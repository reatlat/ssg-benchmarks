# Visual Specification — ssg-benchmarks

> All four SSG implementations (Eleventy, Astro, Hugo, Jekyll) must produce output conforming to this specification. The visual-diff gate requires ≥90% pixel parity across engines (hard threshold; soft target is ≥95%).
>
> When in doubt, follow the HTML structure exactly. Engine-specific configuration may need tuning to produce these outputs.

---

## Stack constants (identical across all 4 engines)

- **Tailwind CSS 3.4+** via PostCSS
- **`@tailwindcss/typography`** plugin
- **No client-side JS** in build output (no `<script>` tags except `<noscript>` placeholders if any)
- **No external assets** (no CDN fonts, no analytics, no third-party scripts)
- Single bundled stylesheet at `/css/styles.css`

### Tailwind theme

```js
theme: {
  extend: {
    fontFamily: {
      sans: ['Inter', 'system-ui', 'Segoe UI', 'Roboto', 'sans-serif'],
    },
  },
},
plugins: [require('@tailwindcss/typography')],
```

Each engine adapts `content` paths to its template extensions:
- Eleventy: `src/**/*.{njk,md,html}`
- Astro: `src/**/*.{astro,md,html}`
- Hugo: `layouts/**/*.html`, `content/**/*.md`
- Jekyll: `_layouts/**/*.html`, `_includes/**/*.html`, `_pages/**/*.md`, `_posts/**/*.md`, `*.{html,md}`

---

## Date format

All rendered dates use the format **`April 28, 2023`** — long month name, no leading zero on day, comma before year.

Per engine:
- Eleventy: custom Nunjucks filter `longDate`
- Astro: helper function in templates
- Hugo: `{{ .Date.Format "January 2, 2006" }}`
- Jekyll: `{{ post.date | date: "%B %-d, %Y" }}`

---

## Routing / permalinks

All routes are directory-style with a trailing `/`. Engines must generate `index.html` files under each directory.

- `/` — home (latest 20 posts as a card grid)
- `/posts/` — first page of all posts (paginated, 20 per page)
- `/posts/page/2/`, `/posts/page/3/`, … — additional pages
- `/posts/{slug}/` — single post (slug from frontmatter, e.g. `/posts/post-0042/`)
- `/tags/` — list of all tags
- `/tags/{tag}/` — first page of posts tagged with that tag
- `/tags/{tag}/page/2/`, … — additional pages
- `/{slug}/` — static pages (`/about/`, `/contact/`, etc.)

---

## Base layout (every page extends)

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>{title} | SSG Bench</title>
  <link rel="stylesheet" href="/css/styles.css">
</head>
<body class="bg-white text-slate-900 antialiased font-sans">
  <header class="border-b border-slate-200">
    <div class="mx-auto max-w-6xl px-4 py-4 flex items-center justify-between">
      <a href="/" class="text-xl font-bold tracking-tight">SSG Bench</a>
      <nav class="flex gap-6 text-sm">
        <a href="/" class="hover:text-slate-600">Home</a>
        <a href="/posts/" class="hover:text-slate-600">Posts</a>
        <a href="/tags/" class="hover:text-slate-600">Tags</a>
        <a href="/about/" class="hover:text-slate-600">About</a>
      </nav>
    </div>
  </header>

  <main>
    <!-- page content -->
  </main>

  <footer class="mt-16 border-t border-slate-200">
    <div class="mx-auto max-w-6xl px-4 py-6 text-sm text-slate-600">
      <p>© 2026 SSG Bench. Reproducible cross-architecture SSG benchmark.</p>
    </div>
  </footer>
</body>
</html>
```

---

## Home page (`/`) — latest 20 posts grid

```html
<main>
  <div class="mx-auto max-w-6xl px-4 py-8">
    <h1 class="text-3xl font-bold mb-2">Latest Posts</h1>
    <p class="text-slate-600 mb-8">Shared content rendered by {Engine Name}.</p>
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
      <!-- 20 cards (see Card component below) -->
    </div>
  </div>
</main>
```

Replace `{Engine Name}` with `Eleventy`, `Astro`, `Hugo`, or `Jekyll` in each implementation.

---

## Card component (used in home, /posts/, /tags/{tag}/)

```html
<article class="bg-white rounded-lg border border-slate-200 overflow-hidden hover:shadow-md transition">
  <a href="/posts/post-0042/">
    <div class="aspect-[3/2] overflow-hidden bg-slate-100">
      <!-- responsive image — engine-generated <picture>/<img> with srcset -->
      <img src="..." srcset="..."
           sizes="(min-width: 1024px) 380px, (min-width: 640px) 50vw, 100vw"
           alt="{post.title}" loading="lazy"
           class="w-full h-full object-cover">
    </div>
  </a>
  <div class="p-4">
    <h2 class="font-semibold text-lg mb-2 line-clamp-2">
      <a href="/posts/post-0042/" class="hover:text-blue-600">{post.title}</a>
    </h2>
    <p class="text-sm text-slate-600 line-clamp-3 mb-3">{post.excerpt}</p>
    <div class="flex items-center justify-between text-xs text-slate-500">
      <time datetime="{post.date}">{post.date | longDate}</time>
      <span>{post.category}</span>
    </div>
  </div>
</article>
```

The `<img>` tag may be wrapped in `<picture>` if the engine's image plugin produces that markup (eleventy-img, jekyll-picture-tag both do). Either is acceptable as long as `srcset` and `sizes` are produced.

---

## Single post page (`/posts/{slug}/`)

```html
<main>
  <article class="mx-auto max-w-3xl px-4 py-8">
    <div class="aspect-[16/9] overflow-hidden rounded-lg bg-slate-100 mb-8">
      <img src="..." srcset="..." sizes="(min-width: 768px) 768px, 100vw"
           alt="{title}" class="w-full h-full object-cover">
    </div>
    <header class="mb-8">
      <h1 class="text-4xl font-bold mb-4">{title}</h1>
      <div class="flex items-center gap-4 text-sm text-slate-600">
        <time datetime="{date}">{date | longDate}</time>
        <span>·</span>
        <span>{author}</span>
        <span>·</span>
        <span>{category}</span>
      </div>
      <ul class="flex gap-2 mt-4">
        {% for tag in tags %}
          <li><a href="/tags/{tag}/" class="text-xs px-2 py-1 bg-slate-100 rounded hover:bg-slate-200">#{tag}</a></li>
        {% endfor %}
      </ul>
    </header>
    <div class="prose prose-slate max-w-none">
      {content}
    </div>
  </article>
</main>
```

The `prose prose-slate max-w-none` wrapper is mandatory — body markdown must be styled by `@tailwindcss/typography`.

---

## Posts listing (`/posts/`, `/posts/page/N/`) — paginated, 20 per page

```html
<main>
  <div class="mx-auto max-w-6xl px-4 py-8">
    <h1 class="text-3xl font-bold mb-8">All Posts</h1>
    <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
      <!-- 20 cards -->
    </div>
    <nav class="mt-8 flex items-center justify-between">
      {% if hasPrev %}
        <a href="{prevUrl}" class="px-4 py-2 border border-slate-300 rounded">← Previous</a>
      {% else %}
        <span></span>
      {% endif %}
      <span class="text-sm text-slate-600">Page {current} of {total}</span>
      {% if hasNext %}
        <a href="{nextUrl}" class="px-4 py-2 border border-slate-300 rounded">Next →</a>
      {% else %}
        <span></span>
      {% endif %}
    </nav>
  </div>
</main>
```

Page 1 lives at `/posts/`. Pages 2+ at `/posts/page/2/`, `/posts/page/3/`, etc.

---

## Tags index (`/tags/`)

```html
<main>
  <div class="mx-auto max-w-3xl px-4 py-8">
    <h1 class="text-3xl font-bold mb-8">Tags</h1>
    <ul class="flex flex-wrap gap-2">
      {% for tag in tags %}
        <li>
          <a href="/tags/{tag.slug}/" class="px-3 py-1.5 bg-slate-100 rounded-full hover:bg-slate-200 text-sm">
            {tag.name} <span class="text-slate-500">({tag.count})</span>
          </a>
        </li>
      {% endfor %}
    </ul>
  </div>
</main>
```

---

## Tag page (`/tags/{tag}/`, `/tags/{tag}/page/N/`)

Same structure as Posts listing, with title `Posts tagged #{tag}` instead of `All Posts`.

---

## Static page (`/about/`, `/contact/`, etc.)

```html
<main>
  <article class="mx-auto max-w-3xl px-4 py-8">
    <h1 class="text-4xl font-bold mb-4">{title}</h1>
    <div class="prose prose-slate max-w-none">
      {content}
    </div>
  </article>
</main>
```

---

## Image handling

All four engines configure their responsive image plugin identically:

- **Source path:** `posts/{NNNN}.jpg` resolved against the engine's images base
  - Eleventy: `src/images/posts/{NNNN}.jpg`
  - Astro: `src/assets/images/posts/{NNNN}.jpg`
  - Hugo: `assets/images/posts/{NNNN}.jpg`
  - Jekyll: `assets/images/posts/{NNNN}.jpg`
- **Generated widths:** `400, 800, 1200, 1600`
- **Generated formats:** `webp` (primary) + `jpg` (fallback)
- **Output:** processed variants in the engine's build output (each engine's natural location)

**Inline body images** (`![alt](posts/0042.jpg)` in markdown) **must also be processed** by the engine's image plugin — not left as raw `<img>` pointing to the unprocessed source. Configure per engine:
- Eleventy: markdown-it shortcode that intercepts image tokens, OR custom transform
- Astro: remark plugin or `<Image />` in `.astro` templates
- Hugo: render hooks (`layouts/_default/_markup/render-image.html`)
- Jekyll: jekyll-picture-tag with `markdown_img_tag` configured

---

## Frontmatter shape (already in fixtures)

Each post markdown file under `shared/content/posts/` has:

```yaml
---
title: "Post 0042: …"
date: 2023-05-05T10:23:00.000Z
slug: "post-0042"
tags:
  - "tooling"
  - "css"
category: "engineering"
excerpt: "…"
image: "posts/0042.jpg"
author: "mira-chen"
---
```

Each static page under `shared/content/pages/` has:

```yaml
---
title: "About"
date: 2025-…
slug: "about"
excerpt: "…"
author: "alex-vance"
---
```

A flat array of all post metadata is also at `shared/data/posts.json` (synced into each engine's data dir) — usable for engines that prefer a data-layer approach.

---

## Build output structure (target)

```
{engine}/{output dir}/
├── index.html                              # home (latest 20 posts)
├── css/
│   └── styles.css
├── posts/
│   ├── index.html                          # /posts/
│   ├── page/2/index.html                   # /posts/page/2/
│   ├── page/3/index.html
│   ├── …
│   ├── post-0001/index.html                # /posts/post-0001/
│   ├── post-0002/index.html
│   └── …
├── tags/
│   ├── index.html                          # /tags/
│   ├── javascript/index.html               # /tags/javascript/
│   ├── javascript/page/2/index.html
│   └── …
├── about/index.html
├── contact/index.html
├── …
└── images/  (or wherever engine puts processed responsive variants)
```

Engine-specific output dir: `_site/` (Eleventy), `dist/` (Astro), `public/` (Hugo), `_site/` (Jekyll).

---

## Constraints (hard rules)

1. **Same HTML class lists** as documented above. Don't substitute Tailwind classes for "equivalent" alternatives.
2. **No client-side JS in output.** No Astro client directives, no Eleventy plugins that inject JS, no Hugo `_partials` that emit `<script>`, no Jekyll JS plugins.
3. **Same `prose prose-slate max-w-none` wrapper** around body markdown content in single-post and static-page templates.
4. **Same Tailwind config:** identical theme extensions, identical plugins.
5. **Each engine produces complete, browsable output** — clicking links in the generated HTML must work between pages.
6. **No theme dependencies** (no Hugo themes, no Jekyll themes, no Astro starters). Bespoke layouts only.

---

## Out of scope for the engine implementation

- The actual visual diff (runs separately with Playwright + pixelmatch)
- The benchmark runner
- The CI matrix
- The dashboard
- Lighthouse scoring, dev server timing, HMR
