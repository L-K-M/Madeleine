// The favicon in the popup's header. Only a small, self-contained raster image is shown:
// anything else would load from somewhere else (a referrer policy does not stop the
// request), and SVG could carry script.

/** Types an <img> draws without script. SVG is deliberately not among them. */
const TYPES = new Set(['image/png', 'image/apng', 'image/gif', 'image/jpeg', 'image/webp', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon']);
/** Characters, so that even a data address is small enough to draw at once. */
const MAX = 100_000;

/**
 * The favicon to show, or an empty string. Only a data address of a supported raster type
 * and at most MAX characters counts.
 * @param {string | undefined} url what Firefox showed for the tab
 * @returns {string}
 */
export function iconDataOf(url) {
  if (!url || url.length > MAX) return '';
  const type = /^data:([^;,]*)/i.exec(url)?.[1].trim().toLowerCase() ?? '';
  return TYPES.has(type) ? url : '';
}

/**
 * What the popup's header shows for the page in front.
 * @param {object} given
 * @param {string} [given.icon] the tab's favicon
 * @param {string} [given.failed] the icon that failed to decode, if one did
 * @param {string} [given.key] the address the page is stored under; without one there is no page to show an icon for
 * @returns {{ src: string, hidden: boolean, title: string }} the favicon's src and hidden state, and the title's tooltip
 */
export function headerView({ icon = '', failed = '', key }) {
  const data = iconDataOf(icon);
  const show = !!data && data !== failed && !!key;
  return { src: show ? data : '', hidden: !show, title: key ?? '' };
}

/**
 * The tab's favicon after a change. A fresh one comes with its own event; an address that
 * changes without one means the old icon belonged to the page before.
 * @param {{ url?: string, favIconUrl?: string }} changes
 * @param {string} icon the one known so far
 * @returns {string}
 */
export function iconAfter({ url, favIconUrl }, icon) {
  if (favIconUrl !== undefined) return favIconUrl;
  if (url !== undefined) return '';
  return icon;
}
