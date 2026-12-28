// Firefox with the extension installed and connected, and shortcuts for what the tests do all the time.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './webdriver.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const { id } = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8')).browser_specific_settings.gecko;
const UUID = '6d616465-6c65-4e65-8000-6d6164656c65';
export const EXTENSION = `moz-extension://${UUID}/`;

/** @param {string} name @param {string} fallback */
const which = (name, fallback) => {
  try {
    return execFileSync('which', [name], { encoding: 'utf8' }).trim();
  } catch {
    return fallback;
  }
};
const FIREFOX = process.env.FIREFOX || (existsSync('/Applications/Firefox.app') ? '/Applications/Firefox.app/Contents/MacOS/firefox' : which('firefox', ''));
const GECKODRIVER = process.env.GECKODRIVER || which('geckodriver', '');
/** Reason to skip the browser tests, or false. */
export const missing = !FIREFOX || !existsSync(FIREFOX) ? 'Firefox not found, set FIREFOX' : !GECKODRIVER || !existsSync(GECKODRIVER) ? 'geckodriver not found, set GECKODRIVER' : false;

/** The add-on as it would be released, built once per test file. */
const xpi = (() => {
  if (missing) return '';
  const folder = mkdtempSync(join(tmpdir(), 'madeleine-'));
  process.on('exit', () => rmSync(folder, { recursive: true, force: true }));
  execFileSync('zip', ['-qrX', join(folder, 'a.xpi'), 'manifest.json', 'src', 'icons', '-x', '*.d.ts', '*.DS_Store'], { cwd: ROOT });
  return join(folder, 'a.xpi');
})();

/**
 * Starts Firefox and installs the extension.
 * @param {{ prefs?: Record<string, unknown>, insecure?: boolean, profile?: string }} [options] see `launch`
 */
export async function start({ prefs = {}, ...options } = {}) {
  const firefox = await launch({ geckodriver: GECKODRIVER, firefox: FIREFOX, ...options, prefs: { 'extensions.webextensions.uuids': JSON.stringify({ [id]: UUID }), ...prefs } });
  await firefox.install(xpi);
  return firefox;
}

/**
 * Starts Firefox with the extension set up, and ways to look inside.
 * @param {{ settings?: Partial<Settings> & { address?: string } | null, prefs?: Record<string, unknown>, insecure?: boolean, profile?: string }} [options]
 *   without `settings` (null) the extension stays as freshly installed
 */
export async function open({ settings = {}, ...options } = {}) {
  const firefox = await start(options);
  /** Whether the current tab shows a page of the extension that has finished loading. */
  const inExtension = () => firefox.run((base) => location.href.startsWith(base) && document.readyState === 'complete', EXTENSION).catch(() => false);
  // The settings page opens by itself after installing. It serves as the way into the extension.
  const inside = await until('the settings page opens after installing', async () => {
    for (const handle of await firefox.handles()) {
      await firefox.switchTo(handle);
      if (await inExtension()) return handle;
    }
  });
  // Looking inside happens in a window of its own. Going there and back would hide the page under test.
  const first = await firefox.newTab('window');
  await firefox.switchTo(first);
  const browser = {
    firefox, inside, first,
    /** Restarts the extension. Like restarting Firefox, that leaves nothing but what's on disk. */
    async restart() {
      const old = browser.inside;
      const fresh = await firefox.newTab('window');
      await browser.within(() => { setTimeout(() => /** @type {any} */ (globalThis).browser.runtime.reload(), 50); });
      await until('the old extension to be gone', async () => !(await firefox.handles()).includes(old));
      browser.inside = fresh;
      await firefox.switchTo(fresh);
      await until('the extension to be back', async () => {
        await firefox.go(`${EXTENSION}src/options/options.html`).catch(() => {});
        await sleep(200);
        return inExtension();
      });
      await firefox.switchTo(browser.first);
    },
    /** Runs something in Firefox itself. @param {(...args: any[]) => unknown} work @param {...unknown} args @returns {Promise<any>} */
    async inFirefox(work, ...args) {
      await firefox.context('chrome');
      try {
        return await firefox.run(work, ...args);
      } finally {
        await firefox.context('content');
      }
    },
    /** Whether Firefox accepts every certificate, as if someone it knows had vouched for it. @param {boolean} on */
    trust: (on) => browser.inFirefox((value) => {
      const { Cc, Ci } = /** @type {any} */ (globalThis);
      Cc['@mozilla.org/security/certoverride;1'].getService(Ci.nsICertOverrideService).setDisableAllSecurityChecksAndLetAttackersInterceptMyData(value);
    }, on),
    /** Stops the background right away, as Firefox does by itself after 30 idle seconds. */
    async doze() {
      // By then, everything has long been written down. That takes a moment.
      await sleep(400);
      await until('the background to be stopped', async () => {
        // Something may have woken it up again at once.
        await browser.inFirefox((extension) => /** @type {any} */ (globalThis).WebExtensionPolicy.getByID(extension).extension.terminateBackground({ disableResetIdleForTest: true }), id);
        return browser.within(() => !/** @type {any} */ (globalThis).browser.extension.getBackgroundPage());
      });
    },
    /**
     * Runs a function inside the extension, where `browser` is available, and returns to the tab in use.
     * @param {(...args: any[]) => unknown} work
     * @param {...unknown} args
     * @returns {Promise<any>}
     */
    async within(work, ...args) {
      const before = await firefox.handle();
      await firefox.switchTo(browser.inside);
      try {
        return await firefox.run(work, ...args);
      } finally {
        await firefox.switchTo(before);
      }
    },
    /** @param {string} type @param {object} [more] @returns {Promise<any>} */
    send: (type, more = {}) => browser.within((message) => /** @type {any} */ (globalThis).browser.runtime.sendMessage(message), { type, ...more }),
    /** @param {'local' | 'session'} [area] @returns {Promise<any>} */
    storage: (area = 'session') => browser.within((name) => /** @type {any} */ (globalThis).browser.storage[name].get(), area),
    /** Opens an address in a new tab, which is then in front. @param {string} url */
    async visit(url) {
      const tab = await firefox.newTab();
      await firefox.switchTo(tab);
      await firefox.go(url);
      return tab;
    },
    /** @param {string} tab */
    async shut(tab) {
      await firefox.switchTo(tab);
      await firefox.close();
      await firefox.switchTo(browser.first);
    },
    /** The extension's id for the tab with this address. @param {string} url @returns {Promise<number>} */
    idOf: (url) => until(`a tab with ${url}`, () => browser.within(async (wanted) => (await /** @type {any} */ (globalThis).browser.tabs.query({})).findLast((/** @type {any} */ tab) => tab.url === wanted)?.id, url)),
    /** Opens the popup as a page, looking at another tab. @param {number} id */
    async popup(id) {
      return browser.visit(`${EXTENSION}src/popup/popup.html?tab=${id}`);
    },
    /**
     * Fills in where Nogon is, on the settings page in front.
     * @param {{ address?: string, others?: string[], token?: string }} form what's left out stays as it is
     */
    fill: ({ others, ...fields }) => firefox.run((values, more) => {
      const set = (/** @type {any} */ field, /** @type {string} */ value) => {
        field.value = value;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      for (const [id, value] of Object.entries(values)) set(document.getElementById(id), value);
      if (more) for (const button of document.querySelectorAll('#others button')) /** @type {HTMLElement} */ (button).click();
      for (const address of more ?? []) {
        document.getElementById('add-other')?.click();
        set(document.querySelector('#others li:last-child input'), address);
      }
    }, fields, others ?? null),
    /** Errors of the extension, without Firefox's remarks about tabs that were closed in the middle of something. */
    problems: async () => (await firefox.errors('moz-extension://')).filter((/** @type {string} */ error) => !/microtasks on this page was reordered|context unloaded|context is inactive|terminated by timeout/.test(error)),
    /** Text on screen in the current tab. @returns {Promise<string>} */
    text: () => firefox.run(() => document.body.innerText),
    close: () => firefox.quit(),
  };
  if (settings) {
    const { address, token = '', headers = [], ...changes } = settings;
    if (address) await browser.send('connect', { addresses: [address], token, headers });
    await browser.send('settings', { changes });
  }
  return browser;
}

/**
 * Waits for something to become true.
 * @template T
 * @param {string} what
 * @param {() => Promise<T> | T} check
 * @param {number} [ms]
 * @returns {Promise<NonNullable<T>>}
 */
export async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return /** @type {NonNullable<T>} */ (result);
    if (Date.now() > end) throw new Error(`gave up waiting: ${what}`);
    await sleep(50);
  }
}
export { sleep };
