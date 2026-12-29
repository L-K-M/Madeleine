import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const HOME = 'http://home/';
const AWAY = 'http://away/';

// Just enough of Firefox to look for Nogon in a network where everyone answers as they are told, and when.
/** @typedef {{ base: string, path: string, host: string, token?: string }} Asked */
/** @type {Record<string, (asked: Asked) => any>} */
let network = {};
/** @type {Asked[]} */
let asked = [];
let store = async () => {};
/** @type {Set<(details: object) => any>} */
const listeners = new Set();
const event = { addListener() {}, removeListener() {} };
const area = { get: async () => ({}), set: () => store() };
Object.assign(globalThis, {
  browser: {
    storage: { local: area, session: area },
    runtime: { getPlatformInfo: async () => ({}) },
    webRequest: { onErrorOccurred: event, onBeforeRedirect: event, onBeforeSendHeaders: { addListener: (/** @type {any} */ listener) => listeners.add(listener), removeListener: (/** @type {any} */ listener) => listeners.delete(listener) } },
  },
  XMLHttpRequest: class {
    static HEADERS_RECEIVED = 2;
    /** @type {Record<string, string>} */
    headers = {};
    upload = {};
    url = '';
    open(/** @type {string} */ _, /** @type {string} */ url) { this.url = url; }
    setRequestHeader(/** @type {string} */ name, /** @type {string} */ value) { this.headers[name] = value; }
    getResponseHeader() { return 'application/json'; }
    abort() { /** @type {any} */ (this).onabort(); }
    async send() {
      const { host, origin, pathname } = new URL(this.url);
      let requestHeaders = [{ name: 'Host', value: host }];
      for (const listener of listeners) requestHeaders = listener({ url: this.url, requestHeaders }).requestHeaders ?? requestHeaders;
      const question = { base: `${origin}/`, path: pathname, host: requestHeaders.findLast(({ name }) => name === 'Host')?.value ?? '', token: this.headers['X-Access-Token'] };
      asked.push(question);
      const { status = 200, json, text = JSON.stringify(json) } = await network[question.base](question);
      Object.assign(this, { status, responseText: text, responseURL: this.url.split('#')[0] });
      /** @type {any} */ (this).onload();
    }
  },
});
const { reach } = await import('../../src/background/server.js');
const { LEGACY_LIMIT } = await import('../../src/background/nogon.js');
const { loaded, state } = await import('../../src/background/state.js');
await loaded;

/** Nogon, which takes a while to answer, and may go by one host only. @param {{ after?: number, host?: string, version?: string, limit?: number }} [how] */
const nogon = ({ after = 0, host, version = '1', limit } = {}) => async (/** @type {Asked} */ { path, host: wanted, token }) => {
  await sleep(after);
  if (host && wanted !== host) return { status: 403, text: '' };
  return { json: path === '/api/rules' ? { allow: [], skip: [] } : { version, authMode: 'token', authenticated: token === 'secret', canWrite: true, baseUrl: `http://${host ?? 'home'}`, ...(limit && { maxBatchBodyBytes: limit }) } };
};
/** @param {...Address} addresses */
const use = (...addresses) => { state.settings = { ...state.settings, addresses, token: 'secret' }; };

beforeEach(() => {
  asked = [];
  store = async () => {};
  state.server = null;
});

test('the first address in the list is used, even if another one is a little faster', async () => {
  use({ base: HOME }, { base: AWAY });
  network = { [HOME]: nogon({ after: 60 }), [AWAY]: nogon() };
  assert.equal((await reach()).base, HOME);
  // But nobody waits for it forever.
  network = { [HOME]: nogon({ after: 3000 }), [AWAY]: nogon() };
  const start = performance.now();
  assert.equal((await reach()).base, AWAY);
  assert.ok(performance.now() - start < 1500);
});

test('Nogon is asked for by the name of the address first, then by the one it goes by, which is remembered', async () => {
  use({ base: HOME }, { base: AWAY });
  network = { [HOME]: () => ({ status: 502, text: '' }), [AWAY]: nogon({ host: 'home' }) };
  const names = () => asked.filter(({ base, path }) => base === AWAY && path === '/api/config').map(({ host, token }) => `${host}${token ? ' with token' : ''}`);
  assert.equal((await reach()).ok, true);
  assert.deepEqual(names(), ['away', 'home', 'home with token']);
  assert.deepEqual(state.settings.addresses, [{ base: HOME }, { base: AWAY, host: 'home' }]);
  asked = [];
  await reach();
  assert.deepEqual(names(), ['home', 'home with token']);
  // Its configuration has changed since.
  asked = [];
  network[AWAY] = nogon({ host: 'away' });
  await reach();
  assert.deepEqual(names(), ['home', 'away', 'away with token']);
  assert.deepEqual(state.settings.addresses, [{ base: HOME }, { base: AWAY }]);
});

test('a Nogon that cannot tell its upload limit has the one from before capability discovery', async () => {
  use({ base: HOME });
  network = { [HOME]: nogon() };
  assert.equal((await reach()).info?.limit, LEGACY_LIMIT);
  assert.equal(state.server?.limit, LEGACY_LIMIT);
  network = { [HOME]: nogon({ limit: 2 * 1024 * 1024 }) };
  assert.equal((await reach()).info?.limit, 2 * 1024 * 1024);
});

test('who isn’t Nogon is asked once, and gets no token', async () => {
  use({ base: HOME }, { base: AWAY });
  for (const answer of [{ text: '<html>Welcome' }, { status: 404, text: 'Nothing here' }, { status: 401, text: '' }, { status: 403, text: 'Who are you?' }]) {
    asked = [];
    network = { [HOME]: () => answer, [AWAY]: () => answer };
    assert.equal((await reach()).ok, false);
    assert.deepEqual(asked.map(({ base, host, token }) => [base, host, token]), [[HOME, 'home', undefined], [AWAY, 'away', undefined]]);
  }
});

test('a new token isn’t given to the address before, even if the settings change at the worst moment', async () => {
  use({ base: HOME });
  network = { [HOME]: nogon({ version: '2' }) };
  /** @type {(() => void) | undefined} */
  let written;
  store = () => new Promise((resolve) => { written = resolve; });
  const looking = reach();
  while (!written) await sleep(5);
  state.settings = { ...state.settings, addresses: [{ base: 'http://other/' }], token: 'new' };
  store = async () => {};
  written();
  await looking;
  await sleep(20);
  assert.ok(!asked.some(({ token }) => token === 'new'), JSON.stringify(asked));
});
