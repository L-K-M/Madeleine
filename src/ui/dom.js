// Small helpers for the popup and the settings page.

/** @type {Status} */
export const NOTHING = {
  link: { state: 'unknown', since: 0, tries: 0, next: 0, base: '' },
  sending: [], waiting: { count: 0, updates: 0, stored: 0, items: [] }, failed: { count: 0, items: [] }, dropped: 0, unsaved: false, allowed: true,
};

/**
 * @template {HTMLElement} [T=HTMLElement]
 * @param {string} selector
 * @param {{ new (): T }} [_] the kind of element, where it matters
 * @returns {T}
 */
export const $ = (selector, _) => /** @type {T} */ (document.querySelector(selector));

/** Touches the page only when something changed, so screen readers don't repeat themselves. @param {Element} element @param {string} text */
export const write = (element, text) => { if (element.textContent !== text) element.textContent = text; };

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Record<string, unknown> | null} [properties]
 * @param {...(Node | string)} children
 * @returns {HTMLElementTagNameMap[K]}
 */
export function make(tag, properties, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

/** @param {string} type @param {object} [more] @returns {Promise<any>} */
export const send = (type, more) => browser.runtime.sendMessage({ type, ...more });

/**
 * Everything on screen comes from storage, which the background keeps up to date.
 * @param {() => void} changed
 */
export async function follow(changed) {
  /** @type {{ settings?: Settings, server?: ServerInfo | null, status: Status, saved: Record<string, SavedPage>, recent: Outcome[], tabs: Record<number, TabState> }} */
  const data = { status: NOTHING, saved: {}, recent: [], tabs: {} };
  // Listening comes first, or what changes right now would be missed. It's newer than what is read meanwhile.
  const newer = {};
  let reading = true;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' && area !== 'session') return;
    for (const [key, { newValue }] of Object.entries(changes)) if (newValue !== undefined) Object.assign(reading ? newer : data, { [key]: newValue });
    if (!reading) changed();
  });
  const [local, session] = await Promise.all([browser.storage.local.get(['settings', 'server']), browser.storage.session.get(['status', 'saved', 'recent', 'tabs'])]);
  reading = false;
  return Object.assign(data, local, session, newer);
}

/**
 * Runs something for a button, which has no effect meanwhile. It isn't disabled, because Firefox would take the focus
 * away from it.
 * @param {HTMLButtonElement} button
 * @param {() => Promise<unknown>} work
 */
export async function busy(button, work) {
  if (button.ariaDisabled) return;
  button.ariaDisabled = 'true';
  try {
    await work();
  } finally {
    button.ariaDisabled = null;
  }
}

export const mac = navigator.platform.startsWith('Mac');
