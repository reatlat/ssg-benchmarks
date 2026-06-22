import type { ImageMetadata } from 'astro';

// Eagerly import all post images so we can resolve them by relative path.
const imageModules = import.meta.glob<{ default: ImageMetadata }>(
  '/src/assets/images/posts/*.{jpg,jpeg,png,webp,avif}',
  { eager: true }
);

const imageMap = new Map<string, ImageMetadata>();
for (const [path, mod] of Object.entries(imageModules)) {
  const key = path.replace('/src/assets/images/', '');
  imageMap.set(key, mod.default);
}

export function getPostImage(refPath: string): ImageMetadata {
  const img = imageMap.get(refPath);
  if (!img) {
    throw new Error(
      `Post image not found: ${refPath}. Available keys: ${Array.from(imageMap.keys()).slice(0, 5).join(', ')}...`
    );
  }
  return img;
}

export function tryGetPostImage(refPath: string): ImageMetadata | undefined {
  return imageMap.get(refPath);
}
