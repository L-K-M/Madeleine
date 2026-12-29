// What becomes of a page: whether it's saved at all, whether it changed, and in which form it's queued.

import { fileName, pageUrl, storedUrl } from '../lib/address.js';
import { siteName, isSkipped } from '../lib/rules.js';
import { dueAt } from '../lib/versions.js';
import { stayAwake } from './awake.js';
import { DEFAULT_LIMIT } from './nogon.js';
import { isNogon } from './server.js';
import { fingerprint, pack, shrink, slim } from './slim.js';
import { saveOutcome, saveTab, state } from './state.js';

/** @typedef {import('./queue.js').Queue} Queue */

const PDF_TIMEOUT = 5 * 60_000;
/** How long a page that's being left waits for its icon once it's cleaned up, in ms. Firefox nearly always takes less. */
const PARTING = 30;

const limit = () => (state.server?.limit || DEFAULT_LIMIT) * 0.98;

/**
 * Why a page isn't saved by itself, or an empty string.
 * @param {string} url
 * @param {number} status what the website answered
 * @returns {TabState['skip']}
 */
export function whyNot(url, status = 200) {
  if (!state.settings.addresses.length) return 'no-server';
  if (isNogon(url)) return 'nogon';
  if (status >= 400) return 'error-page';
  if (isSkipped(url, state.server?.rules)) return 'rule';
  return state.settings.auto ? '' : 'off';
}

/**
 * A page was opened, or a page that loads others by itself moved on. One of a kind that nothing is read from, such as an
 * image on its own, says so here once; nothing more comes from it.
 * @param {{ url: string, key: string, title: string, status: number, other?: string }} page `other` is the content type of such a document
 * @param {number | undefined} tabId
 */
export async function opened({ url, key, title, status, other }, tabId) {
  const skip = whyNot(key, status);
  await saveTab(tabId, { url: pageUrl(url), key, title, kind: other ? 'other' : 'page', skip: other ? 'kind' : skip, status, ...(other && { type: other }) });
  return { save: !other && !skip, delay: state.settings.delay };
}

/**
 * The content of a page arrived.
 * @param {Queue} queue
 * @param {{ url: string, key: string, title: string, status: number, html: string, icon?: string, asked: boolean, watched?: number, leaving?: boolean }} page
 *   `watched` is how long it was on screen, in ms, if it was left before it knew how long is long enough. `leaving` says
 *   that this may be the last of it. Firefox may be quitting then, and soon it won't answer any more. So nothing on the
 *   way to the disk may depend on that.
 * @param {number | undefined} tabId
 * @returns {Promise<{ kept: boolean, icon?: string }>} whether it's safe here, or didn't need to be, and its icon,
 * which the page brings along next time
 */
export async function taken(queue, { url, key, title, status, html, icon: earlier, asked, watched = Infinity, leaving }, tabId) {
  // Only what the page may speak for: its address can name another one on the same server at most.
  if (!/^https?:/.test(key) || new URL(key).hostname !== new URL(url).hostname || new URL(key).port !== new URL(url).port) return { kept: false };
  const skip = whyNot(key, status);
  if (!asked && (skip || watched < state.settings.delay * 1000)) {
    await opened({ url, key, title, status }, tabId);
    return { kept: false };
  }
  const now = Date.now();
  // The answer can be on its way while the page is cleaned up.
  const lookup = leaving && earlier ? undefined : iconOf(url, tabId);
  const { html: slimmed, text } = slimmer(html);
  void saveTab(tabId, { url: pageUrl(url), key, title, kind: 'page', skip: skip || (text ? '' : 'empty'), status });
  if (!text && !asked) return { kept: false };

  const version = { hash: await fingerprint(`${title}\n${text}`), length: text.length };
  const icon = await (leaving ? Promise.race([lookup, new Promise((resolve) => setTimeout(resolve, PARTING))]) : lookup) ?? earlier;
  const next = await due(queue, key, 'page', version, asked, now);
  if (next === null) return { kept: true, icon };
  let content = pack({ html: slimmed, icon });
  /** @type {0 | 1 | 2} */
  let level = 0;
  while (content.byteLength > limit() && level < 2) {
    level = level ? 2 : 1;
    content = shrink(content, level) ?? content;
  }
  await queue.add(item({ kind: 'page', url: key, title, manual: asked, ...version, level, at: now }, content, next), content);
  return { kept: true, icon };
}

/** @param {string} html */
function slimmer(html) {
  try {
    return slim(html);
  } catch (error) {
    // Sending too much is better than losing the page.
    reportError(error);
    return { html, text: html };
  }
}

/**
 * The icon of a page, unless its tab is closed by now or shows the next one.
 * @param {string} url
 * @param {number | undefined} tabId
 */
async function iconOf(url, tabId) {
  const tab = tabId === undefined ? null : await browser.tabs.get(tabId).catch(() => null);
  return tab && pageUrl(tab.url ?? '') === pageUrl(url) ? tab.favIconUrl : undefined;
}

/**
 * When this version may be sent.
 * @param {Queue} queue
 * @param {string} key
 * @param {'page' | 'pdf'} kind
 * @param {{ hash: string, length: number }} version
 * @param {boolean} asked
 * @param {number} now
 * @returns {Promise<number | null>} null if it's saved or on its way already
 */
async function due(queue, key, kind, version, asked, now) {
  const queued = queue.find(key, kind);
  if (queued?.hash === version.hash) {
    if (asked) await queue.promote(queued);
    return null;
  }
  if (asked) return 0;
  const last = queue.onItsWay(key, kind) ?? state.saved[key];
  // What's waiting has to be replaced, even if the page is back to what Nogon has.
  const waiting = queued && !queue.sending.has(queued.id);
  const next = dueAt(waiting && last ? { ...last, hash: '' } : last, version, now);
  // Unlike a page, a PDF doesn't keep changing.
  return kind === 'pdf' && next ? 0 : next;
}

/**
 * @param {Pick<Item, 'kind' | 'url' | 'title' | 'manual' | 'hash' | 'length' | 'level' | 'at'>} known
 * @param {Uint8Array} content
 * @param {number} [next] when it may be sent
 * @returns {Item}
 */
const item = (known, content, next = 0) => ({
  ...known, id: crypto.randomUUID(), added: known.at,
  size: content.byteLength, stored: 0, tries: 0, next, failed: false,
});

/**
 * A PDF is on screen. Firefox's viewer keeps it to itself, so it's read once more, usually from the cache.
 * @param {Queue} queue
 * @param {browser.tabs.Tab} tab
 * @param {boolean} asked
 */
export async function takePdf(queue, tab, asked) {
  const id = /** @type {number} */ (tab.id);
  const url = pageUrl(tab.url ?? '');
  const key = storedUrl(url);
  const title = tab.title || fileName(url) || siteName(url);
  /** @type {TabState} */
  const shown = { url, key, title, kind: 'pdf', skip: '', status: 200 };
  const now = Date.now();
  /** By now the tab may be closed or show something else. */
  const done = async () => { if (state.tabs[id]?.reading && state.tabs[id].key === key) await saveTab(id, shown); };
  const fail = async (/** @type {Code} */ code, /** @type {string} */ detail = '') => {
    await done();
    await saveOutcome({ url: key, title, kind: 'pdf', at: now, code, detail, level: 0, manual: asked });
    return { kept: false };
  };
  const release = stayAwake();
  await saveTab(id, { ...shown, reading: true });
  try {
    const response = await fetch(url, { credentials: 'include', cache: 'force-cache', signal: AbortSignal.timeout(PDF_TIMEOUT) });
    if (!response.ok) return fail('pdf-gone', `The website answered with error ${response.status}.`);
    // Written out as text it grows by a third.
    const tooLarge = (/** @type {number} */ size) => size * 4 / 3 > limit();
    if (tooLarge(Number(response.headers.get('Content-Length')))) return fail('too-large');
    const chunks = [];
    let size = 0;
    for await (const chunk of /** @type {ReadableStream<Uint8Array<ArrayBuffer>>} */ (response.body)) {
      size += chunk.byteLength;
      if (tooLarge(size)) return fail('too-large');
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    if (!new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')) return fail('pdf-gone', 'The website sent something else this time, perhaps because it needs you to sign in.');
    const version = { hash: await fingerprint(bytes), length: size };
    if (await due(queue, key, 'pdf', version, asked, now) !== null) {
      const content = new TextEncoder().encode(`{"pdf":"${bytes.toBase64()}"}`);
      await queue.add(item({ kind: 'pdf', url: key, title, manual: asked, ...version, level: 0, at: now }, content), content);
    }
    await done();
    return { kept: true };
  } catch (error) {
    return fail('pdf-gone', error instanceof DOMException && error.name === 'TimeoutError' ? 'It took too long to load.' : '');
  } finally {
    release();
  }
}

/**
 * A search result was opened. Nogon ranks it higher when the same is searched there.
 * @param {Queue} queue
 * @param {{ query: string, url: string, title: string }} result
 */
export async function searched(queue, { query, url, title }) {
  if (!state.settings.addresses.length || !state.settings.searches || state.server?.history === false) return;
  if (!query || !/^https?:/.test(url) || isNogon(url) || isSkipped(url, state.server?.rules)) return;
  const content = new TextEncoder().encode(JSON.stringify({ query: query.slice(0, 500) }));
  await queue.add(item({ kind: 'search', url: storedUrl(url), title: title.slice(0, 300), manual: false, hash: '', length: 0, level: 0, at: Date.now() }, content), content);
}
