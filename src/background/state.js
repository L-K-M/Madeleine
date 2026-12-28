// What the background has to remember. It's stopped whenever nothing happens, so everything here is also
// in storage: settings for good, the rest until Firefox closes. The popup and the settings page read the
// same storage, which is why they have something to show at once.

/** @type {Settings} */
export const DEFAULTS = { addresses: [], token: '', headers: [], auto: true, delay: 1, pdfs: true, searches: true, label: '' };

/** Pages remembered as saved, and rows in the list of recent pages. */
const SAVED = 500;
const RECENT = 30;

export const state = {
  settings: { ...DEFAULTS },
  /** @type {ServerInfo | null} */
  server: null,
  /** Pages that had to make room while too many were waiting. */
  dropped: 0,
  /** Saved since Firefox started, by address. @type {Record<string, SavedPage>} */
  saved: {},
  /** @type {Outcome[]} */
  recent: [],
  /** @type {Record<number, TabState>} */
  tabs: {},
  /** What was known about the connection when the background was stopped. @type {Link | undefined} */
  link: undefined,
  /** What the queue still had to remove from disk. @type {string[]} */
  gone: [],
};

export const loaded = (async () => {
  const [local, session] = await Promise.all([
    browser.storage.local.get(['settings', 'server', 'dropped']),
    browser.storage.session.get(['saved', 'recent', 'tabs', 'status', 'gone']),
  ]);
  const { address, fallback, ...settings } = local.settings ?? {};
  state.settings = { ...DEFAULTS, ...settings };
  // Version 0.1 had a field for each of two addresses. Nothing here waits for the disk, which may be full.
  if (address) void saveSettings({ addresses: [address, fallback].filter(Boolean).map((base) => ({ base })) });
  state.server = local.server ?? null;
  state.dropped = local.dropped ?? 0;
  state.saved = session.saved ?? {};
  state.recent = session.recent ?? [];
  state.tabs = session.tabs ?? {};
  state.link = session.status?.link;
  state.gone = session.gone ?? [];
})();

/** @param {Partial<Settings>} changes */
export async function saveSettings(changes) {
  state.settings = { ...state.settings, ...changes };
  await browser.storage.local.set({ settings: state.settings });
}

/** @param {Partial<ServerInfo> | null} changes */
export async function saveServer(changes) {
  state.server = changes && { version: '', authMode: '', baseUrl: '', limit: 0, history: true, rules: null, rulesAt: 0, ...state.server, ...changes };
  await browser.storage.local.set({ server: state.server });
}

/** @param {number} dropped */
export function saveDropped(dropped) {
  state.dropped = dropped;
  return browser.storage.local.set({ dropped });
}

/** @param {number | undefined} id none if the tab is being closed @param {TabState | null} tab */
export function saveTab(id, tab) {
  if (id === undefined) return;
  if (tab) state.tabs[id] = tab;
  else if (id in state.tabs) delete state.tabs[id];
  else return;
  return browser.storage.session.set({ tabs: state.tabs });
}

/** @param {Outcome} outcome @param {Item} [item] the page itself, if it was saved */
export function saveOutcome(outcome, item) {
  if (outcome.kind === 'search') return;
  if (!outcome.code && item) {
    // Without a label of its own, a later version keeps the one that Nogon has.
    const label = item.label ?? state.saved[outcome.url]?.label;
    // The latest go last, because the first are forgotten when there are too many.
    delete state.saved[outcome.url];
    state.saved[outcome.url] = { at: outcome.at, taken: item.at, hash: item.hash, length: item.length, level: item.level, label };
    const addresses = Object.keys(state.saved);
    for (const address of addresses.slice(0, Math.max(0, addresses.length - SAVED))) delete state.saved[address];
  }
  state.recent = [outcome, ...state.recent.filter((o) => o.url !== outcome.url)].slice(0, RECENT);
  return browser.storage.session.set({ saved: state.saved, recent: state.recent });
}

/** With another server or another user, nothing counts as saved. */
export function forgetSaved() {
  state.saved = {};
  state.recent = [];
  return browser.storage.session.set({ saved: state.saved, recent: state.recent });
}

/** @param {string} url @param {string} label */
export function saveLabel(url, label) {
  if (!state.saved[url]) return;
  state.saved[url].label = label;
  return browser.storage.session.set({ saved: state.saved });
}
