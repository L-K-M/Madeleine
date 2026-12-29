// Favicons shown in the popup: which data URIs are safe to display.

/** Largest favicon accepted, in bytes of the data URI. Matches MAX_ICON in slim.js. */
export const MAX_ICON = 100_000;

/** Raster image MIME types that are safe to show. SVG is excluded: it can reference
 *  external resources and run script, so it must never be assigned to an img. */
const RASTER = new Set([
  'data:image/png', 'data:image/gif', 'data:image/jpeg', 'data:image/webp',
  'data:image/bmp', 'data:image/ico', 'data:image/x-icon', 'data:image/vnd.microsoft.icon',
]);

/**
 * A favicon safe to show in the popup: a small self-contained raster data URI.
 * Anything else — a remote URL, an SVG, an unknown type, or an oversized image —
 * is rejected, so that opening the popup never makes a request to a third party.
 * @param {string} url
 * @returns {string} the data URI, or '' when it isn't safe to show
 */
export function safeIcon(url) {
  const mime = url.split(';', 1)[0].toLowerCase();
  if (!RASTER.has(mime)) return '';
  if (url.length > MAX_ICON) return '';
  return url;
}
