import { visit } from 'unist-util-visit';

/**
 * Rewrites markdown image URLs of the form `posts/0042.jpg`
 * to a relative path that Astro's built-in markdown image
 * pipeline can resolve and process: `../../assets/images/posts/0042.jpg`
 *
 * This applies only to non-absolute, non-protocol URLs so external
 * images (http://, https://) and root-absolute images are untouched.
 */
export function remarkRewriteImages() {
  return (tree) => {
    visit(tree, 'image', (node) => {
      if (!node.url) return;
      const url = node.url;
      if (
        url.startsWith('http://') ||
        url.startsWith('https://') ||
        url.startsWith('//') ||
        url.startsWith('/') ||
        url.startsWith('data:') ||
        url.startsWith('../') ||
        url.startsWith('./')
      ) {
        return;
      }
      node.url = `../../assets/images/${url}`;
    });
  };
}
