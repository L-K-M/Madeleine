// Numbers and times as people read them.

/** @param {number} bytes */
export function size(bytes) {
  if (bytes < 1000) return `${Math.round(bytes)} bytes`;
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  return `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`;
}

/** "3.1 of 8.4 MB": the unit once, unless it changes. @param {number} part @param {number} whole */
export function sizeOf(part, whole) {
  const [unit, digits] = whole < 1000 ? [1, 0] : whole < 1e6 ? [1e3, 0] : [1e6, whole < 1e7 ? 1 : 0];
  return `${(Math.min(part, whole) / unit).toFixed(digits)} of ${size(whole)}`;
}

/** A length of time, rounded to what matters. @param {number} ms */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

/**
 * A date as people read it, in the browser's language. The year is only told where it
 * would otherwise be a surprise.
 * @param {number} then @param {number} [now]
 */
export function ago(then, now = Date.now()) {
  const ms = now - then;
  if (ms < 45_000) return 'just now';
  if (ms < 24 * 3_600_000) return `${duration(ms)} ago`;
  const date = new Date(then);
  const options = /** @type {Intl.DateTimeFormatOptions} */ ({ day: 'numeric', month: 'short' });
  if (date.getFullYear() !== new Date(now).getFullYear()) options.year = 'numeric';
  return `on ${date.toLocaleDateString(undefined, options)}`;
}

/** @param {number} n @param {string} one @param {string} [many] */
export const count = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
