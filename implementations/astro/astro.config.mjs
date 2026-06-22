import { defineConfig } from 'astro/config';
import tailwind from '@astrojs/tailwind';
import { remarkRewriteImages } from './src/lib/remark-rewrite-images.mjs';

export default defineConfig({
  output: 'static',
  trailingSlash: 'always',
  build: {
    format: 'directory',
    assets: '_astro',
  },
  integrations: [
    tailwind({
      applyBaseStyles: false,
    }),
  ],
  markdown: {
    remarkPlugins: [remarkRewriteImages],
    shikiConfig: {
      theme: 'github-light',
    },
  },
  image: {
    responsiveStyles: true,
  },
});
