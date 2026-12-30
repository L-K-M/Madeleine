// Server addresses: what people paste, which variants are worth trying, and how a page's address
// compares with the server's.

const NOGON_PORT = '4433';

/** @param {string} host */
export const isLoopback = (host) => /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(host);

/**
 * Hosts on the local network, which macOS guards with its own permission.
 * @param {string} host
 */
export const isLocalNetwork = (host) =>
  /^(10(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|169\.254(\.\d{1,3}){2})$/.test(host) ||
  /^\[f[cde][0-9a-f]{0,2}:/i.test(host) ||
  /\.(local|lan|home|internal|home\.arpa)$/i.test(host) ||
  (!host.includes('.') && !host.startsWith('[') && !isLoopback(host));

/** Hosts in a Tailscale network, which encrypts everything itself. @param {string} host */
const isTailscale = (host) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])(\.\d{1,3}){2}$|\.ts\.net$/i.test(host);

/**
 * Base addresses worth trying for what was typed, best guess first. All end with a slash. A port that was typed is
 * taken at its word, and `https://` as well. Whoever types `http://` won't mind a secure connection.
 * @param {string} typed
 * @returns {string[]} empty when it isn't a web address
 */
export function candidates(typed) {
  const text = typed.trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1].toLowerCase();
  if (!text || /\s/.test(text) || (scheme && scheme !== 'http' && scheme !== 'https')) return [];
  let url;
  try {
    url = new URL(scheme ? text : `http://${text}`);
  } catch {
    return [];
  }
  const near = isLoopback(url.hostname) || isLocalNetwork(url.hostname) || isTailscale(url.hostname);
  // Without a scheme, `http` comes first only where Nogon usually runs without a certificate.
  const schemes = scheme === 'https' ? ['https'] : scheme || near ? ['http', 'https'] : ['https', 'http'];
  // `URL` drops a default port, so look at the text to see whether one was typed.
  const typedPort = /^(?:[a-z]+:\/\/)?(?:\[[^\]]*\]|[^/:?#]*):(\d+)/i.exec(text)?.[1];
  const ports = typedPort ? [typedPort] : near && !scheme ? [NOGON_PORT, ''] : ['', NOGON_PORT];

  // Someone may paste the address of any Nogon page, so the folders above it are tried as well.
  const folders = url.pathname.split('/').filter(Boolean);
  const paths = [];
  for (let n = Math.min(folders.length, 4); n >= 0; n--) paths.push(`/${folders.slice(0, n).map((f) => `${f}/`).join('')}`);

  const found = new Set();
  for (const port of ports) {
    for (const s of schemes) {
      for (const path of paths) found.add(new URL(`${s}://${url.hostname}${port && `:${port}`}${path}`).href);
    }
  }
  return [...found];
}

/**
 * The same rule Nogon applies to refuse its own pages: scheme, port and host decide, the path doesn't.
 * @param {string} page
 * @param {string} server
 */
export function isOnServer(page, server) {
  try {
    const a = new URL(page);
    const b = new URL(server);
    return a.protocol === b.protocol && a.port === b.port &&
      (a.hostname === b.hostname || (isLoopback(a.hostname) && isLoopback(b.hostname)));
  } catch {
    return false;
  }
}

/**
 * A page's address the way the page itself sees it, up to the place within the page. Firefox shows
 * extensions a password in an address, too.
 * @param {string} url
 */
export const pageUrl = (url) => url.replace(/#.*$/, '').replace(/^(https?:\/\/)[^/?#]*@/i, '$1');

/**
 * An address without what Nogon removes from it, so that both mean the same page by it. For web pages,
 * `pageAddress` in src/content/address.js does this.
 * @param {string} url
 */
export function storedUrl(url) {
  if (!/[?&]utm/.test(url)) return url;
  const plain = new URL(url);
  plain.search = plain.search.slice(1).split('&').filter((part) => !/^utm(_[^=]*)?(=|$)/.test(part)).join('&');
  return plain.href;
}

/** The name of a file, the way people read it. @param {string} url */
export function fileName(url) {
  const name = url.split(/[?#]/)[0].split('/').pop() ?? '';
  try {
    return decodeURIComponent(name);
  } catch {
    // A percent sign that's just that.
    return name;
  }
}

/**
 * Whether an address calls a page a PDF: by the end of its path, whatever its case and whatever else is asked for there.
 * @param {string} url
 */
export const namesPdf = (url) => /\.pdf$/i.test(new URL(url).pathname);

/** One of Nogon's addresses, the way it was entered or found. @param {Address} address */
export const shown = ({ typed, base }) => typed ?? base;

/** The host and port, the way people say an address. @param {string} address */
export function shortAddress(address) {
  try {
    const { host, pathname } = new URL(address);
    return host + pathname.replace(/\/$/, '');
  } catch {
    return address;
  }
}
