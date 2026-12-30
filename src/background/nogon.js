// Requests to Nogon: with real upload progress, their own time limits, and the reason when one fails.

import { stayAwake } from './awake.js';

/** Give up when no byte could be sent for this long. */
const CONNECT = 15_000;
const STALL = 30_000;
/** Most the server may take for one page. Whether it's still alive is checked separately in between. */
const ANSWER = 300_000;
const PROBE = 8_000;
/** How much later than the failure itself its reason may arrive. On a busy computer it takes a while. */
const REASON = 1500;

/** Requests so far. */
let count = 0;

/** Nogon's own default, used until the server has told its limit. */
export const DEFAULT_LIMIT = 40 * 1024 * 1024;
/** What a Nogon took before it could tell its limit. */
export const LEGACY_LIMIT = 5 * 1024 * 1024;

/**
 * @typedef {object} Request
 * @property {string} base
 * @property {string} path
 * @property {'GET' | 'POST' | 'HEAD'} [method]
 * @property {Blob | string} [body]
 * @property {string} [type]
 * @property {Access} access
 * @property {(sent: number, total: number, stage: 'upload' | 'answer') => void} [onProgress]
 * @property {AbortSignal} [signal]
 * @property {number} [limit] ms until an answer has to be there
 */

/**
 * @param {Request} request
 * @returns {Promise<Answer>}
 */
export async function send(request) {
  const { base, path, method = 'GET', body, type, access, onProgress, signal, limit = body ? ANSWER : PROBE } = request;
  const asked = base + path;
  // What comes after the # stays in Firefox. It tells this request apart from others to the same address.
  const url = `${asked}#${++count}`;
  const release = stayAwake();
  const firefox = await follow(url, access.host);
  try {
    return await new Promise((resolve) => {
      const xhr = new XMLHttpRequest();
      /** @type {Code | ''} */
      let gaveUp = '';
      /** Whether an answer has begun, even if it never ends. */
      let heard = false;
      /** @type {ReturnType<typeof setTimeout>} */
      let timer;
      const within = (/** @type {number} */ ms, /** @type {Code} */ code) => {
        clearTimeout(timer);
        timer = setTimeout(() => { gaveUp = code; xhr.abort(); }, ms);
      };
      const cancel = () => xhr.abort();
      const done = (/** @type {Answer} */ answer) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        resolve(answer);
      };
      const uploaded = (/** @type {number} */ total) => {
        within(limit, 'slow');
        onProgress?.(total, total, 'answer');
      };

      xhr.open(method, url);
      xhr.withCredentials = true;
      try {
        for (const { name, value } of access.headers) if (name) xhr.setRequestHeader(name, value);
        if (access.token) xhr.setRequestHeader('X-Access-Token', access.token);
      } catch {
        return done({ ok: false, code: 'invalid', detail: 'header', status: 0 });
      }
      if (body) {
        xhr.setRequestHeader('Content-Type', type ?? 'application/json');
        // `loaded` counts what left Firefox. The `load` event of the upload comes with the answer, so it
        // can't tell when the server took over.
        xhr.upload.onprogress = ({ loaded, total }) => {
          if (loaded >= total) return uploaded(total);
          within(STALL, 'timeout');
          onProgress?.(loaded, total, 'upload');
        };
      }
      xhr.onreadystatechange = () => { heard ||= xhr.readyState === XMLHttpRequest.HEADERS_RECEIVED; };
      xhr.onload = () => {
        const answer = judge({
          status: xhr.status,
          text: xhr.responseText,
          type: xhr.getResponseHeader('Content-Type') ?? '',
          asked,
          url: xhr.responseURL,
          method,
        });
        done(answer.code === 'scheme' ? { ...answer, detail: base.replace(/^http:/, 'https:') } : answer);
      };
      xhr.onabort = () => done({ ok: false, code: gaveUp || 'broken', detail: gaveUp ? '' : 'cancelled', status: 0 });
      xhr.onerror = async () => {
        clearTimeout(timer);
        const reason = await firefox.reason();
        const code = codeFor(reason);
        // On its usual port, a server without HTTPS isn't there at all once Firefox insists on it.
        const insisted = firefox.upgraded() && (code === 'certificate' || code === 'broken' || (code === 'refused' && !new URL(url).port));
        done({ ok: false, code: insisted ? 'https-only' : code, detail: reason, status: 0, heard });
      };
      if (signal?.aborted) return done({ ok: false, code: 'broken', detail: 'cancelled', status: 0 });
      signal?.addEventListener('abort', cancel);
      within(body ? CONNECT : limit, 'timeout');
      xhr.send(body ?? null);
    });
  } finally {
    firefox.stop();
    release();
  }
}

/**
 * What an answer means.
 * @param {{ status: number, text: string, type: string, asked: string, url: string, method?: string }} answer
 * @returns {Answer}
 */
export function judge({ status, text, type, asked, url, method = 'GET' }) {
  /** @type {any} */
  let json;
  if (/json/i.test(type)) try { json = JSON.parse(text); } catch {}
  const message = String(json?.error ?? json?.message ?? (/html/i.test(type) ? '' : text)).trim().slice(0, 300);
  const fail = (/** @type {Code} */ code, extra = {}) => ({ ok: false, code, detail: message, status, url, json, ...extra });

  // Most redirects turn a POST into a GET, so even "200 OK" wouldn't mean the page was stored. Only "201
  // Created" can't be anything else. Sign-in pages of a proxy look the same: a web page where Nogon would
  // answer with nothing or with JSON. And whoever wants a secure connection doesn't want to end up without one.
  const open = asked.startsWith('https:') && url.startsWith('http:');
  if (method === 'POST' && url && url !== asked && (status !== 201 || open)) return fail('not-nogon', { detail: 'redirect' });
  if (status >= 200 && status < 300) return /html/i.test(type) ? fail('not-nogon', { detail: 'page' }) : { ok: true, status, json, url };
  switch (status) {
    // Go, nginx, Apache and Tomcat say so when somebody comes to a secure port without encryption.
    case 400: return fail(/to (an )?HTTPS (server|port)|SSL-enabled|requires TLS/i.test(text) ? 'scheme' : 'invalid');
    case 401: case 403: case 407: return fail('auth', { blank: !text });
    case 406: return fail('rule');
    case 413: return fail('too-large', { limit: json?.limit_bytes, detail: json?.limit_bytes ? '' : 'proxy' });
    case 422: return fail('sensitive');
    case 408: return fail('broken');
    case 429: return fail('busy');
    case 503: return fail(/reload/i.test(message) ? 'busy' : 'gateway');
    case 502: case 504: return fail('gateway');
    case 404: case 405: return fail('not-nogon');
    default: return fail(status >= 520 && status <= 530 ? 'gateway' : status >= 500 ? 'server-error' : 'invalid');
  }
}

/**
 * Firefox's reason for a failed request, as a code.
 * @param {string} reason
 * @returns {Code}
 */
export function codeFor(reason) {
  if (/UNKNOWN_(PROXY_)?HOST/.test(reason)) return 'unknown-host';
  if (/CONNECTION_REFUSED/.test(reason)) return 'refused';
  if (/NET_TIMEOUT/.test(reason)) return 'timeout';
  // After a change of network, Firefox itself drops connections that have been silent for five seconds.
  if (/NET_RESET|NET_INTERRUPT|NET_EMPTY|PARTIAL_TRANSFER|NET_PARTIAL|ERROR_ABORT/.test(reason)) return 'broken';
  if (/ERROR_OFFLINE/.test(reason)) return 'offline';
  // Trouble with a secure connection comes as a sentence instead of a name.
  if (reason && !/^NS_/.test(reason)) return 'certificate';
  return 'network';
}

/**
 * Accompanies a request through Firefox. `XMLHttpRequest` never says why it failed, and it can't ask for another host
 * than the one in the address. `webRequest` does both, also for the extension's own requests.
 * @param {string} url one that no other request has
 * @param {string} [host]
 */
async function follow(url, host) {
  /** Where the request is. Redirects move it on. */
  let current = url;
  let upgraded = false;
  let seen = '';
  /** @type {((reason: string) => void) | undefined} */
  let waiting;
  const failed = (/** @type {{ url: string, error: string }} */ { url: at, error }) => {
    if (at !== current) return;
    seen = error;
    waiting?.(error);
  };
  const redirected = (/** @type {{ url: string, redirectUrl: string, statusCode: number }} */ { url: from, redirectUrl, statusCode }) => {
    if (from !== current) return;
    current = redirectUrl;
    // Without an answer from a server it was Firefox itself.
    if (!statusCode && redirectUrl.startsWith('https:')) upgraded = true;
  };
  const named = (/** @type {{ url: string, requestHeaders?: browser.webRequest.HttpHeaders }} */ { url: at, requestHeaders = [] }) =>
    at === url ? { requestHeaders: [...requestHeaders.filter(({ name }) => name.toLowerCase() !== 'host'), { name: 'Host', value: host }] } : {};
  const ours = { urls: ['http://*/*', 'https://*/*'], tabId: -1 };
  let listening = false;
  try {
    browser.webRequest.onErrorOccurred.addListener(failed, ours);
    browser.webRequest.onBeforeRedirect.addListener(redirected, ours);
    if (host) browser.webRequest.onBeforeSendHeaders.addListener(named, ours, ['blocking', 'requestHeaders']);
    listening = true;
    // The listeners live in another process. A round trip makes sure that they're there before the request.
    await browser.runtime.getPlatformInfo();
  } catch {}
  return {
    /** @returns {Promise<string>} */
    reason: () => seen || !listening ? Promise.resolve(seen) : new Promise((resolve) => {
      waiting = resolve;
      setTimeout(() => resolve(''), REASON);
    }),
    /** Whether Firefox asked for https although http was wanted: in HTTPS-Only Mode, or because the host once demanded it. */
    upgraded: () => upgraded,
    stop: () => {
      browser.webRequest.onErrorOccurred.removeListener(failed);
      browser.webRequest.onBeforeRedirect.removeListener(redirected);
      browser.webRequest.onBeforeSendHeaders.removeListener(named);
    },
  };
}

/** The address up to Nogon's own paths. @param {string} url @param {string} path */
export const baseOf = (url, path) => url.split(/[?#]/)[0].slice(0, -path.length || undefined);

/**
 * Asks an address whether it's Nogon and whether pages can be saved there.
 * @param {string} base
 * @param {Access} access
 * @param {AbortSignal} [signal]
 * @returns {Promise<Answer & { base: string, info?: Omit<ServerInfo, 'rules' | 'rulesAt'> }>}
 */
export async function probe(base, access, signal) {
  const answer = await send({ base, path: 'api/config', access, signal });
  const config = answer.json;
  // Nogon answers this question to anyone who asks for the host in its configuration. Everyone else is turned away
  // without a word. Whoever has more to say than that stands in front of it.
  if (answer.code === 'auth') return { ...answer, code: answer.status === 403 && answer.blank ? 'wrong-host' : 'proxy', base };
  if (!answer.ok) return { ...answer, base };
  if (!config || typeof config !== 'object' || !('authMode' in config)) return { ...answer, ok: false, code: 'not-nogon', detail: 'page', base };
  // The address after redirects is the one that works for sending, too.
  const found = answer.url?.split(/[?#]/)[0].endsWith('/api/config') ? baseOf(answer.url, 'api/config') : base;
  // Whoever wants a secure connection doesn't want to end up without one.
  if (base.startsWith('https:') && found.startsWith('http:')) return { ...answer, ok: false, code: 'scheme', detail: found, base };
  const info = {
    version: String(config.version ?? ''),
    authMode: String(config.authMode),
    baseUrl: String(config.baseUrl ?? ''),
    limit: Number(config.maxBatchBodyBytes) || LEGACY_LIMIT,
    history: config.historyEnabled !== false,
  };
  if (config.authenticated === false) return { ...answer, ok: false, code: 'auth', base: found, info };
  if (config.canWrite === false) return { ...answer, ok: false, code: 'read-only', base: found, info };
  return { ...answer, base: found, info };
}

/**
 * The request that delivers an item. Its content was stored as JSON, so the rest is put in front of it.
 * @param {Item} item
 * @param {Uint8Array<ArrayBuffer>} content
 */
export function parcel(item, content) {
  const page = {
    url: item.url,
    title: item.title,
    ...(item.label && { label: item.label }),
    added: Math.floor(item.added / 1000),
    ...(item.manual && { metadata: { ignore_skip_rules: true } }),
  };
  const [path, rest] = item.kind === 'pdf' ? ['api/add_pdf', { document: page }]
    : item.kind === 'search' ? ['api/history', { url: item.url, title: item.title }]
      : ['api/add', page];
  const head = `${JSON.stringify(rest).slice(0, -1)},`;
  return { path, body: new Blob([head, content.subarray(1)]) };
}
