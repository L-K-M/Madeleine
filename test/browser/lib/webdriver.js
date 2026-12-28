// A small WebDriver client for geckodriver: enough to install the extension, drive tabs, run code in
// pages (the extension's own included) and take screenshots.

import { execFileSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:net';

export const freePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
    server.close(() => resolve(port));
  });
});
export const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

// No browser outlives the tests, however they end. Firefox isn't asked to close, because it would take
// its time, and its profile is thrown away anyway.
/** @type {Set<() => void>} */
const cleanups = new Set();
process.on('exit', () => { for (const clean of cleanups) clean(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
/** @param {import('node:child_process').ChildProcess} child */
export function track(child) {
  const stop = () => { child.kill('SIGKILL'); };
  cleanups.add(stop);
  child.once('exit', () => cleanups.delete(stop));
  return child;
}
/** @param {number} pid @param {string} profile */
function end(pid, profile) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {}
  // Only what geckodriver made for this run.
  if (/rust_mozprofile/.test(profile)) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

/**
 * @param {object} options
 * @param {string} options.geckodriver
 * @param {string} options.firefox
 * @param {Record<string, unknown>} [options.prefs]
 * @param {boolean} [options.insecure] accept any certificate
 * @param {string} [options.profile] a folder for the profile, which stays there
 */
export async function launch({ geckodriver, firefox, prefs = {}, insecure = false, profile }) {
  const port = await freePort();
  // Extension pages count as part of Firefox, which geckodriver keeps to itself unless told otherwise.
  const driver = track(spawn(geckodriver, ['--port', String(port), '--host', '127.0.0.1', '--allow-system-access'], { stdio: 'ignore' }));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    try {
      if ((await (await fetch(`${base}/status`)).json()).value.ready) break;
    } catch {}
    if (i > 200) throw new Error('geckodriver did not start');
    await sleep(50);
  }
  /** @param {string} method @param {string} path @param {unknown} [body] @param {number} [ms] */
  const call = async (method, path, body, ms = 60_000) => {
    const response = await fetch(base + path, { method, signal: AbortSignal.timeout(ms), body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${value?.error}: ${value?.message}`);
    return value;
  };
  const session = await call('POST', '/session', { capabilities: { alwaysMatch: {
    browserName: 'firefox', acceptInsecureCerts: insecure, pageLoadStrategy: 'none',
    // When this computer's network changes, Firefox would drop requests that wait for an answer.
    'moz:firefoxOptions': { binary: firefox, args: [...(process.env.HEADED ? [] : ['-headless']), ...(profile ? ['-profile', profile] : [])], prefs: { 'network.http.network-changed.timeout': 600, ...prefs } },
  } } });
  const s = `/session/${session.sessionId}`;
  const stop = () => end(session.capabilities['moz:processID'], session.capabilities['moz:profile']);
  cleanups.add(stop);
  await call('POST', `${s}/timeouts`, { script: 60_000, pageLoad: 60_000, implicit: 0 });
  /**
   * Runs a function in the page and waits for what it returns.
   * @param {(...args: any[]) => unknown} work
   * @param {...unknown} args
   */
  const run = async (work, ...args) => {
    const result = await call('POST', `${s}/execute/async`, {
      script: `const done = arguments[arguments.length - 1]; Promise.resolve().then(() => (${work})(...[...arguments].slice(0, -1))).then((value) => done({ value }), (error) => done({ error: String(error) }));`,
      args,
    });
    if (!result) throw new Error('the page went away');
    if (result.error) throw new Error(result.error);
    return result.value;
  };
  return {
    version: session.capabilities.browserVersion,
    /** Installs a package that has to stay where it is. @param {string} path */
    install: (path) => call('POST', `${s}/moz/addon/install`, { path, temporary: true }),
    /** What commands act on: 'content' is the page, 'chrome' Firefox's own window. @param {'content' | 'chrome'} context */
    context: (context) => call('POST', `${s}/moz/context`, { context }),
    go: (/** @type {string} */ url) => call('POST', `${s}/url`, { url }),
    back: () => call('POST', `${s}/back`, {}),
    run,
    handles: () => call('GET', `${s}/window/handles`),
    handle: () => call('GET', `${s}/window`),
    switchTo: (/** @type {string} */ handle) => call('POST', `${s}/window`, { handle }),
    /** @param {'tab' | 'window'} [type] @returns {Promise<string>} */
    newTab: async (type = 'tab') => (await call('POST', `${s}/window/new`, { type })).handle,
    close: () => call('DELETE', `${s}/window`),
    resize: (/** @type {number} */ width, /** @type {number} */ height) => call('POST', `${s}/window/rect`, { width, height }),
    /** @param {string} using @param {string} value */
    click: async (using, value) => {
      const element = await call('POST', `${s}/element`, { using, value });
      await call('POST', `${s}/element/${Object.values(element)[0]}/click`, {});
    },
    /** Presses keys together. Firefox 142 ignores Enter in a tab that has just come to the front and isn't focused yet. */
    keys: async (/** @type {string[]} */ ...keys) => {
      for (let i = 1; i < 100 && !await run(() => document.hasFocus()); i++) {
        await sleep(50);
        // Another window may have come in between.
        if (i % 10 === 0) await call('POST', `${s}/window`, { handle: await call('GET', `${s}/window`) });
      }
      await call('POST', `${s}/actions`, { actions: [{ type: 'key', id: 'keys', actions: [...keys.map((value) => ({ type: 'keyDown', value })), ...[...keys].reverse().map((value) => ({ type: 'keyUp', value }))] }] });
    },
    /** @returns {Promise<Buffer>} */
    screenshot: async () => Buffer.from(await call('GET', `${s}/screenshot`), 'base64'),
    /**
     * What Firefox noted down about a file whose address contains the text.
     * @param {string} part
     * @returns {Promise<string[]>}
     */
    errors: async (part) => {
      await call('POST', `${s}/moz/context`, { context: 'chrome' });
      try {
        return await call('POST', `${s}/execute/sync`, { script: `return Services.console.getMessageArray().filter((m) => m instanceof Ci.nsIScriptError && (m.sourceName + m.errorMessage).includes(arguments[0])).map((m) => m.errorMessage + ' at ' + m.sourceName + ':' + m.lineNumber)`, args: [part] });
      } finally {
        await call('POST', `${s}/moz/context`, { context: 'content' });
      }
    },
    /** Presses the extension's only keyboard shortcut. Keys from outside don't reach Firefox's own shortcuts. */
    shortcut: async () => {
      await call('POST', `${s}/moz/context`, { context: 'chrome' });
      try {
        await call('POST', `${s}/execute/sync`, { script: `const key = document.querySelector('keyset[id^="ext-keyset"] key'); if (!key) throw new Error('no shortcut among ' + [...document.querySelectorAll('keyset')].map((k) => k.id)); key.doCommand();`, args: [] });
      } finally {
        await call('POST', `${s}/moz/context`, { context: 'content' });
      }
    },
    /** Shows the page as wide as given, for example like the popup, which no window can be. @param {number} width */
    narrow: async (width) => {
      await call('POST', `${s}/moz/context`, { context: 'chrome' });
      try {
        await call('POST', `${s}/execute/sync`, { script: `gBrowser.selectedBrowser.style.maxWidth = arguments[0] + 'px'`, args: [width] });
      } finally {
        await call('POST', `${s}/moz/context`, { context: 'content' });
      }
    },
    /** Quits the way people do. Firefox tells its pages and extensions, but it doesn't wait long for them. */
    exit: async () => {
      const pid = String(session.capabilities['moz:processID']);
      // One that has ended counts as running until geckodriver takes notice.
      const running = () => { try { return !/^Z/.test(execFileSync('ps', ['-o', 'stat=', '-p', pid], { encoding: 'utf8' }).trim()); } catch { return false; } };
      await call('POST', `${s}/moz/context`, { context: 'chrome' });
      await run(() => { const { startup } = /** @type {any} */ (globalThis).Services; setTimeout(() => startup.quit(startup.eAttemptQuit), 0); }).catch(() => {});
      for (let i = 0; running(); i++) {
        if (i > 300) throw new Error('Firefox did not quit');
        await sleep(100);
      }
      cleanups.delete(stop);
      driver.kill('SIGKILL');
    },
    quit: async () => {
      cleanups.delete(stop);
      stop();
      driver.kill('SIGKILL');
    },
  };
}
