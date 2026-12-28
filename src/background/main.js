// Ties Firefox to the queue. Firefox starts this whenever something happens and stops it when nothing
// does, so every listener has to be registered right away, before anything is awaited.

import { candidates, pageUrl, shown, storedUrl } from '../lib/address.js';
import { isSkipped } from '../lib/rules.js';
import { stayAwake } from './awake.js';
import { opened, searched, taken, takePdf, whyNot } from './capture.js';
import { Queue } from './queue.js';
import { addRule, ask, deliver, findAll, isNogon, mostTelling, reach, refreshRules, removeRule, setLabel } from './server.js';
import { shrink } from './slim.js';
import { forgetSaved, loaded, saveDropped, saveLabel, saveOutcome, saveServer, saveSettings, saveTab, state } from './state.js';
import { store } from './store.js';
import { answer as answerOnButton, show } from './toolbar.js';

const ALARM = 'queue';
/** How long to wait for a page that is asked for while it's still loading, and for its script after that. */
const LOADING = 30_000;
const LOADED = 1000;
const WEB = ['http://*/*', 'https://*/*'];
const mac = navigator.platform.startsWith('Mac');

const queue = new Queue({
  store,
  deliver,
  probe: (base) => base ? ask(base) : reach(),
  several: () => state.settings.addresses.length > 1,
  shrink: async (_, content, level) => shrink(content, level),
  wakeAt,
  changed: publish,
  settled: (outcome, item) => {
    void saveOutcome(outcome, item);
    if (outcome.manual) answerOnButton(!outcome.code);
  },
  newest: ({ url, kind }) => kind === 'search' ? undefined : state.saved[url]?.taken,
});

/** Without access to websites no page arrives here, and nobody would notice. */
let allowed = true;
const mayReadPages = () => browser.permissions.contains({ origins: WEB });

const ready = loaded.then(async () => {
  allowed = await mayReadPages();
  queue.dropped = state.dropped;
  await queue.start(state.settings.addresses[0]?.base ?? '', state.link, state.gone);
});

// ---- What the popup and the settings page see ----

/** @type {Promise<void> | undefined} */
let publishing;
let published = -Infinity;
/** Keeps the background alive while something exists only in memory. @type {(() => void) | undefined} */
let release;

/** Writes down how things stand, a few times a second at most. */
function publish() {
  return (publishing ??= new Promise((resolve) => setTimeout(resolve, Math.max(0, published + 150 - performance.now()))).then(async () => {
    publishing = undefined;
    published = performance.now();
    if (queue.fragile) release ??= stayAwake();
    else {
      release?.();
      release = undefined;
    }
    const status = { ...queue.status(), allowed };
    void show(status, state.settings, mac);
    if (status.dropped !== state.dropped) void saveDropped(status.dropped);
    await browser.storage.session.set({ status, gone: [...queue.gone] });
  }));
}

for (const event of [browser.permissions.onAdded, browser.permissions.onRemoved]) {
  event.addListener(async () => {
    await ready;
    allowed = await mayReadPages();
    publish();
  });
}

// ---- Time ----

/** @type {number | null | undefined} */
let alarm;

/** @param {number | null} at */
function wakeAt(at) {
  if (at === null) {
    if (alarm !== null) void browser.alarms.clear(ALARM);
    alarm = null;
  } else if (!alarm || alarm < Date.now() || at < alarm) {
    // One that rings early does no harm: the queue looks at the clock and sets the next.
    alarm = at;
    browser.alarms.create(ALARM, { when: at });
  }
}
browser.alarms.onAlarm.addListener(async () => {
  alarm = undefined;
  await ready;
  queue.pump();
});
// Alarms don't outlive Firefox, waiting pages do.
browser.runtime.onStartup.addListener(() => ready);
browser.runtime.onInstalled.addListener(async ({ reason }) => {
  await ready;
  if (reason === 'install' && !state.settings.addresses.length) await browser.runtime.openOptionsPage();
});
addEventListener('online', async () => {
  await ready;
  await queue.insist();
});

// ---- Pages and PDFs ----

/** PDFs announced by a website but not on screen yet, by tab. @type {Map<number, string>} */
const pdfs = new Map();
browser.webRequest.onHeadersReceived.addListener(({ tabId, url, method, statusCode, responseHeaders }) => {
  const type = responseHeaders?.find(({ name }) => name.toLowerCase() === 'content-type')?.value ?? '';
  if (method === 'GET' && statusCode === 200 && /^application\/(x-)?pdf\b/i.test(type)) pdfs.set(tabId, pageUrl(url));
  else pdfs.delete(tabId);
}, { urls: WEB, types: ['main_frame'] }, ['responseHeaders']);

browser.tabs.onUpdated.addListener(async (id, { url }, tab) => {
  if (!url) return;
  // Pages that load others by themselves don't notice when their address changes.
  void tell(id, { type: 'moved', url: pageUrl(url) });
  if (pdfs.get(id) !== pageUrl(url)) return;
  pdfs.delete(id);
  await ready;
  await pdfShown(id, pageUrl(url), tab.title ?? '');
}, { properties: ['url'] });
browser.tabs.onRemoved.addListener(async (id) => {
  pdfs.delete(id);
  await ready;
  await saveTab(id, null);
});

/** @param {string} key @returns {TabState['skip']} */
const whyNotPdf = (key) => whyNot(key) || (state.settings.pdfs ? '' : 'pdf-off');

/**
 * Firefox's viewer doesn't tell when somebody looks at it, so a PDF in a background tab counts, too.
 * @param {number} id
 * @param {string} url
 * @param {string} title
 */
async function pdfShown(id, url, title) {
  const key = storedUrl(url);
  const skip = whyNotPdf(key);
  await saveTab(id, { url, key, title, kind: 'pdf', skip, status: 200 });
  if (skip) return;
  const release = stayAwake();
  setTimeout(async () => {
    try {
      const tab = await browser.tabs.get(id);
      if (pageUrl(tab.url ?? '') === url && !whyNotPdf(key)) await takePdf(queue, tab, false);
    } catch {
      // Closed in the meantime.
    } finally {
      release();
    }
  }, state.settings.delay * 1000);
}

/** @param {number} id @param {object} message @returns {Promise<any>} undefined when nobody listens in that tab */
const tell = (id, message) => browser.tabs.sendMessage(id, message, { frameId: 0 }).catch(() => undefined);

/** Settings or rules changed: pages that are open should follow, also those that nobody looks at right now. */
async function tellPages() {
  const tabs = await browser.tabs.query({ url: WEB, discarded: false });
  await Promise.all(tabs.map(({ id }) => id !== undefined && tell(id, { type: 'again' })));
}

/** @param {number} ms */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Saves what's in a tab because the user wants it, whatever the rules and settings say.
 * @param {browser.tabs.Tab} tab as it was when they said so
 * @returns {Promise<{ ok: boolean, code?: string }>}
 */
async function saveNow(tab) {
  if (!state.settings.addresses.length) return { ok: false, code: 'no-server' };
  const id = /** @type {number} */ (tab.id);
  const start = Date.now();
  // Until the website has answered, a new tab shows an empty page of Firefox's own.
  while (!/^https?:/.test(tab.url ?? '') && tab.status === 'loading' && Date.now() - start < LOADING) {
    await pause(200);
    tab = await browser.tabs.get(id);
  }
  const url = pageUrl(tab.url ?? '');
  if (!/^https?:/.test(url)) return { ok: false, code: tab.status === 'loading' ? 'loading' : 'unreadable' };
  let loaded = 0;
  for (;;) {
    const known = state.tabs[id];
    if (known?.url === url && known.kind === 'pdf') return { ok: (await takePdf(queue, tab, true)).kept };
    const answer = await tell(id, { type: 'save', url });
    if (answer?.left) return { ok: false, code: 'left' };
    if (answer) return { ok: !!answer.kept };
    // Nobody listens in a page before it's there, nor for a moment after that. That it's a PDF shows only then, too.
    const now = Date.now();
    tab = await browser.tabs.get(id);
    if (pageUrl(tab.url ?? '') !== url) return { ok: false, code: 'left' };
    if (tab.status === 'loading') loaded = 0;
    else loaded ||= now;
    if (loaded && now - loaded > LOADED) break;
    if (now - start > LOADING) return { ok: false, code: 'loading' };
    await pause(200);
  }
  if (/\.pdf$/i.test(new URL(url).pathname)) return { ok: (await takePdf(queue, tab, true)).kept };
  return { ok: false, code: 'unreadable' };
}

browser.commands?.onCommand.addListener(async (command, tab) => {
  if (command !== 'save-page') return;
  await ready;
  // It's about the page where it was pressed. By now another one may be in front.
  const { ok } = await saveNow(tab).catch(() => ({ ok: false }));
  if (ok) return;
  answerOnButton(false);
  publish();
});

// ---- Messages ----

/**
 * Has Nogon do something the user is waiting for. If that fails, or it isn't known where Nogon is right now,
 * it's looked for first. It may be at another address.
 * @template {Answer} T
 * @param {(base: string) => Promise<T>} work something that can be done twice
 * @returns {Promise<T | Answer>}
 */
async function withNogon(work) {
  if (queue.link.state === 'ok' && !queue.adrift) {
    const answer = await work(queue.link.base);
    if (answer.ok) return answer;
  }
  if (await queue.checkAnew()) return work(queue.link.base);
  const { code, detail } = queue.link;
  return { ok: false, code, detail, status: 0 };
}

/** @param {string} url @param {string} label */
async function applyLabel(url, label) {
  const answer = await withNogon((base) => setLabel(base, url, label));
  if (answer.ok) await saveLabel(url, label);
  return answer;
}

/** From web pages, by way of the content scripts. @type {Record<string, (message: any, tabId: number | undefined) => Promise<unknown>>} */
const fromPages = {
  async open(page, tabId) {
    // Nogon itself in a tab: the user may just have signed in, accepted its certificate or started it.
    if (isNogon(page.url)) void queue.insist();
    return opened(page, tabId);
  },
  page: (page, tabId) => taken(queue, page, tabId).catch(async (error) => {
    await saveOutcome({ url: page.key, title: page.title, kind: 'page', at: Date.now(), code: 'internal', level: 0, manual: page.asked });
    throw error;
  }),
  search: (result) => searched(queue, result),
  /** A page has something new, which it hands over soon. Hearing from it is all it takes to stay awake. */
  awake: async () => {},
};

/** What looking for Nogon showed last. @type {{ form: string, answers: import('./server.js').Found[] } | undefined} */
let tried;

/**
 * The address to keep, also if Nogon isn't there right now: the one that was said not to work. But nobody ends up
 * without encryption who didn't ask for that.
 * @param {string} typed
 * @param {{ base: string }} answer
 */
function addressOf(typed, { base }) {
  const [best] = candidates(typed);
  return best.startsWith('https:') && !base.startsWith('https:') ? best : base;
}

/** From the popup and the settings page. @type {Record<string, (message: any) => Promise<unknown>>} */
const fromUs = {
  /** The popup or the settings page opened: a good moment to look whether the server is there. */
  async look({ tabId }) {
    const looking = queue.adrift || (queue.link.state === 'unknown' && !queue.sending.size) ? queue.check() : queue.nudge();
    if (tabId === undefined) return;
    const known = state.tabs[tabId];
    // Rules are asked for with the token. While there's trouble, the address is the one it's about, which may be anybody's.
    const fresh = known?.skip === 'rule' ? looking.then(() => queue.link.state === 'ok' ? refreshRules(queue.link.base, 10_000) : undefined) : Promise.resolve();
    if (!known || known.skip) void fresh.then(() => tell(tabId, { type: 'again' }));
    return { item: known && queue.find(known.key) };
  },
  save: async ({ tabId }) => saveNow(await browser.tabs.get(tabId)),
  retry: ({ ids }) => queue.retry(ids),
  discard: ({ ids }) => queue.discard(ids),
  /** Everything that's waiting, for discarding exactly that later. */
  async queued() {
    const items = [...queue.items.values()];
    return { ids: items.map(({ id }) => id), pages: items.filter(({ kind }) => kind !== 'search').length };
  },
  async label({ url, label }) {
    const item = queue.find(url);
    if (item) await queue.relabel(item, label);
    if (item && !item.failed) {
      // It goes along. An earlier version that Nogon has needn't wait for that.
      if (state.saved[url]) void applyLabel(url, label);
      await saveLabel(url, label);
      return { ok: true };
    }
    // A version that was refused stays here with its label, but Nogon may have an earlier one.
    const answer = await applyLabel(url, label);
    return item && answer.status === 404 ? { ok: true } : answer;
  },
  async never({ url, scope }) {
    const answer = await withNogon((base) => addRule(base, url, scope));
    if (!answer.ok) return answer;
    const { rules } = state.server ?? {};
    await queue.discard([...queue.items.values()].filter((item) => item.kind !== 'search' && !item.manual && isSkipped(item.url, rules)).map((item) => item.id));
    await tellPages();
    return answer;
  },
  async allow({ rule }) {
    const answer = await withNogon((base) => removeRule(base, rule));
    if (answer.ok) await tellPages();
    return answer;
  },
  async settings({ changes }) {
    await saveSettings(changes);
    publish();
    if ('auto' in changes || 'delay' in changes) await tellPages();
  },
  /**
   * Looks for Nogon at every address that was typed, and uses them if it's at one of them or the user wants them anyway.
   * The answer is about the one that matters most, and has one of its own for each.
   */
  async connect({ addresses, token, headers, anyway }) {
    // That's clear without asking anyone.
    const wrong = addresses.findIndex((/** @type {string} */ typed) => !candidates(typed).length);
    if (wrong >= 0) return { ok: false, wrong };
    const access = { token, headers };
    const form = JSON.stringify([addresses, access]);
    // Whoever wants the addresses all the same has just seen how that went.
    const known = anyway && tried?.form === form;
    const answers = known && tried ? tried.answers : await findAll(addresses, access);
    tried = { form, answers };
    const best = mostTelling(answers);
    const now = state.settings;
    if (!best.info && !anyway) {
      // Nothing was changed, so this is news about the server in use.
      const inUse = form === JSON.stringify([now.addresses.map(shown), { token: now.token, headers: now.headers }]);
      if (inUse) await queue.reset(best.base, best).then(publish);
      return { ...best, inUse, each: answers };
    }
    /** What was known about an address that doesn't answer right now still holds. @type {Address[]} */
    const all = answers.map((answer, i) => answer.info ? { base: answer.base, ...(answer.host && { host: answer.host }) }
      : now.addresses.find((old) => shown(old) === addresses[i]) ?? { base: addressOf(addresses[i], answer), typed: addresses[i] });
    const { base } = all[answers.indexOf(best)];
    // Two that lead to the same place are one.
    const kept = all.filter((address, i) => all.findIndex((other) => other.base === address.base) === i);
    // With another server or another user, nothing counts as saved.
    const sameServer = token === now.token && kept.some((address) => now.addresses.some((old) => old.base === address.base));
    // All at once. A page sent in between would go to the old address with the new token.
    await Promise.all([
      saveSettings({ addresses: kept, token, headers }),
      saveServer(null),
      saveServer({ ...best.info }),
      sameServer ? undefined : forgetSaved(),
      queue.reset(base, best),
    ]);
    await publish();
    if (best.ok) void refreshRules(base, 0);
    // It may be there by now.
    else if (known) void queue.check();
    await tellPages();
    return {
      ...best, base,
      each: kept.map((address) => {
        const answer = answers[all.indexOf(address)];
        return { ...answer, shown: shown(address), stranger: !!answer.info && answer.info.baseUrl !== best.info?.baseUrl };
      }),
    };
  },
  async noted() {
    queue.dropped = 0;
    await saveDropped(0);
    publish();
  },
};

browser.runtime.onMessage.addListener((/** @type {any} */ message, sender) => {
  if (sender.url?.startsWith(browser.runtime.getURL(''))) return ready.then(() => fromUs[message.type]?.(message));
  // The last message of a tab that's being closed names neither tab nor frame. Our scripts run in top frames only.
  if (!sender.frameId && Object.hasOwn(fromPages, message.type)) {
    return ready.then(() => fromPages[message.type](message, sender.tab?.id)).catch((error) => {
      // Otherwise only the page would hear about it.
      reportError(error);
      throw error;
    });
  }
});
