// Favicon handling for the popup. Only local, self-contained raster data URIs are shown:
// anything else would fetch from the network just because the popup opened, or would not
// decode as an image (SVG can carry scripts, and a broken data URI shows a placeholder).

/** A favicon this large is not worth showing; base64 text inflates the size by a third. */
const MAX_FAVICON = 100_000;

/**
 * Whether a URL is a local raster data URI small enough to show without fetching anything.
 * @param {string} url
 */
export function localRaster(url) {
  return typeof url === 'string' && url.length <= MAX_FAVICON && /^data:image\/(png|jpeg|gif|webp);base64,/.test(url);
}

/**
 * Applies a `tabs.onUpdated` change to the favicon state and returns the new value.
 * Navigating away clears the old icon; an empty `favIconUrl` clears it too; anything
 * that is not a safe local raster data URI is dropped.
 * @param {string} current the favicon currently shown
 * @param {{ url?: string, favIconUrl?: string }} changes
 */
export function applyTabChange(current, changes) {
  let next = current;
  if (changes.url) next = '';
  if ('favIconUrl' in changes) next = changes.favIconUrl ?? '';
  return localRaster(next) ? next : '';
}
