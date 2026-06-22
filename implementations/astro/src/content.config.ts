import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

const posts = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/posts' }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date(),
    slug: z.string(),
    tags: z.array(z.string()).default([]),
    category: z.string(),
    excerpt: z.string(),
    image: z.string(),
    author: z.string(),
  }),
});

const pages = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/pages-content' }),
  schema: z.object({
    title: z.string(),
    date: z.coerce.date().optional(),
    slug: z.string(),
    excerpt: z.string().optional(),
    author: z.string().optional(),
  }),
});

export const collections = { posts, pages };
