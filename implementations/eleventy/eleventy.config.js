import path from "node:path";
import Image from "@11ty/eleventy-img";
import rssPlugin from "@11ty/eleventy-plugin-rss";
import markdownIt from "markdown-it";

const IMAGES_DIR = "src/images";
const OUTPUT_IMG_DIR = "_site/img";
const URL_PATH = "/img/";
const WIDTHS = [400, 800, 1200, 1600];
const FORMATS = ["webp", "jpeg"];

// Resolve a markdown image src like "posts/0042.jpg" to a file path on disk.
function resolveImageSrc(src) {
  if (/^https?:\/\//i.test(src)) return null;
  if (path.isAbsolute(src)) return src;
  return path.join(IMAGES_DIR, src);
}

// Generate a responsive <picture> element. Async — the only path used.
async function renderImage(src, alt, sizes, classes) {
  const inputPath = resolveImageSrc(src);
  if (!inputPath) {
    return `<img src="${src}" alt="${alt || ""}"${classes ? ` class="${classes}"` : ""} loading="lazy">`;
  }

  const metadata = await Image(inputPath, {
    widths: WIDTHS,
    formats: FORMATS,
    outputDir: OUTPUT_IMG_DIR,
    urlPath: URL_PATH,
  });

  const lowestSrc = metadata.jpeg[0];
  const highestJpeg = metadata.jpeg[metadata.jpeg.length - 1];
  const webpSrcset = metadata.webp.map((e) => `${e.url} ${e.width}w`).join(", ");
  const jpegSrcset = metadata.jpeg.map((e) => `${e.url} ${e.width}w`).join(", ");

  const escapedAlt = String(alt || "").replace(/"/g, "&quot;");
  return [
    `<picture>`,
    `<source type="image/webp" srcset="${webpSrcset}" sizes="${sizes}">`,
    `<source type="image/jpeg" srcset="${jpegSrcset}" sizes="${sizes}">`,
    `<img src="${highestJpeg.url}" srcset="${jpegSrcset}" sizes="${sizes}" alt="${escapedAlt}" width="${lowestSrc.width}" height="${lowestSrc.height}" loading="lazy" decoding="async"${classes ? ` class="${classes}"` : ""}>`,
    `</picture>`,
  ].join("");
}

export default function (eleventyConfig) {
  eleventyConfig.addPlugin(rssPlugin);

  // Custom markdown-it instance: rewrite image renderer to a placeholder marker
  // that an async Eleventy transform expands into a full <picture> element.
  const md = markdownIt({ html: true, linkify: true, typographer: true });

  md.renderer.rules.image = (tokens, idx) => {
    const token = tokens[idx];
    const src = token.attrGet("src") || "";
    const alt = (token.content || token.attrGet("alt") || "").replace(/"/g, "&quot;");
    // Marker is parsed by transform; src + alt are URL-encoded to survive HTML.
    return `<!--ELEVENTY_IMG src="${encodeURIComponent(src)}" alt="${encodeURIComponent(alt)}"-->`;
  };

  eleventyConfig.setLibrary("md", md);

  // Async transform: replace markers with responsive <picture> markup.
  eleventyConfig.addTransform(
    "responsiveBodyImages",
    async function (content) {
      if (!this.page.outputPath || !this.page.outputPath.endsWith(".html")) {
        return content;
      }
      const re = /<!--ELEVENTY_IMG src="([^"]*)" alt="([^"]*)"-->/g;
      const matches = [...content.matchAll(re)];
      if (matches.length === 0) return content;

      // Generate replacements in parallel.
      const replacements = await Promise.all(
        matches.map(async (m) => {
          const src = decodeURIComponent(m[1]);
          const alt = decodeURIComponent(m[2]);
          const html = await renderImage(
            src,
            alt,
            "(min-width: 768px) 768px, 100vw",
            "rounded-lg my-6 w-full h-auto"
          );
          return { match: m[0], html };
        })
      );

      let out = content;
      for (const r of replacements) {
        out = out.replace(r.match, r.html);
      }
      return out;
    }
  );

  // Async shortcode `image` for templates (hero images on cards/posts).
  eleventyConfig.addAsyncShortcode("image", async (src, alt, sizes, classes) => {
    return renderImage(
      src,
      alt,
      sizes || "(min-width: 1024px) 380px, (min-width: 640px) 50vw, 100vw",
      classes || ""
    );
  });

  eleventyConfig.addFilter("longDate", (value) => {
    const d = value instanceof Date ? value : new Date(value);
    return d.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
    });
  });

  eleventyConfig.addFilter("isoDate", (value) => {
    const d = value instanceof Date ? value : new Date(value);
    return d.toISOString();
  });

  eleventyConfig.addFilter("slug", (value) =>
    String(value)
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
  );

  eleventyConfig.addCollection("posts", (collectionApi) => {
    return collectionApi
      .getFilteredByGlob("src/posts/*.md")
      .sort((a, b) => b.date - a.date);
  });

  eleventyConfig.addCollection("pages", (collectionApi) => {
    return collectionApi.getFilteredByGlob("src/pages/*.md");
  });

  // Tag list with counts and slugs (sorted alphabetically).
  eleventyConfig.addCollection("tagList", (collectionApi) => {
    const counts = new Map();
    const slugify = (v) =>
      String(v)
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

    for (const item of collectionApi.getFilteredByGlob("src/posts/*.md")) {
      const tags = item.data.tags || [];
      for (const tag of tags) {
        if (!counts.has(tag))
          counts.set(tag, { name: tag, slug: slugify(tag), count: 0 });
        counts.get(tag).count += 1;
      }
    }
    return Array.from(counts.values()).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  });

  // Per-tag pages: flatten to one entry per (tag, pageNumber) of size 20.
  eleventyConfig.addCollection("tagPages", (collectionApi) => {
    const groups = new Map();
    const slugify = (v) =>
      String(v)
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

    for (const item of collectionApi.getFilteredByGlob("src/posts/*.md")) {
      const tags = item.data.tags || [];
      for (const tag of tags) {
        if (!groups.has(tag))
          groups.set(tag, { tag, slug: slugify(tag), posts: [] });
        groups.get(tag).posts.push(item);
      }
    }

    for (const g of groups.values()) {
      g.posts.sort((a, b) => b.date - a.date);
    }

    const pageSize = 20;
    const out = [];
    const sortedGroups = Array.from(groups.values()).sort((a, b) =>
      a.tag.localeCompare(b.tag)
    );
    for (const g of sortedGroups) {
      const totalPages = Math.max(1, Math.ceil(g.posts.length / pageSize));
      for (let i = 0; i < totalPages; i++) {
        const pagePosts = g.posts.slice(i * pageSize, (i + 1) * pageSize);
        const baseHref = `/tags/${g.slug}/`;
        const prevHref =
          i === 0 ? null : i === 1 ? baseHref : `${baseHref}page/${i}/`;
        const nextHref =
          i === totalPages - 1 ? null : `${baseHref}page/${i + 2}/`;
        out.push({
          tag: g.tag,
          tagSlug: g.slug,
          pageNumber: i,
          totalPages,
          posts: pagePosts,
          prevHref,
          nextHref,
        });
      }
    }
    return out;
  });

  eleventyConfig.addWatchTarget("src/css/");

  return {
    dir: {
      input: "src",
      output: "_site",
      includes: "_includes",
      data: "_data",
    },
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    templateFormats: ["njk", "md", "html"],
  };
}
