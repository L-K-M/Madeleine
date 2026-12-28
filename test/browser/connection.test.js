// Ways to reach Nogon besides the usual one, and what's said when one of them doesn't work.
import assert from 'node:assert/strict';
import { after, afterEach, before, describe, test } from 'node:test';
import { certificate, fakeNogon, website } from './lib/servers.js';
import { EXTENSION, missing, open, sleep, until } from './lib/setup.js';

describe('reaching Nogon', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let home;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let away;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let secure;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, home, away, secure] = await Promise.all([website(), fakeNogon(), fakeNogon(), fakeNogon({ tls: certificate('127.0.0.1') })]);
    browser = await open({ settings: null, prefs: { 'network.dns.localDomains': 'nogon.example.org', 'extensions.webextOptionalPermissionPrompts': false } });
  });
  // Whatever became of a test, the next one finds servers that behave.
  afterEach(() => {
    for (const server of [home, away, secure]) {
      Object.assign(server, { wait: 0, gate: 0, torn: false, mood: undefined });
      server.rules.skip = [];
    }
  });
  after(async () => { await browser?.close(); await Promise.all([site, home, away, secure].map((server) => server?.close())); });

  /** Fills in the settings page and returns what it says then. @param {{ address: string, others?: string[], token?: string }} form @param {RegExp} says */
  const connect = async ({ address, others = [], token = '' }, says) => {
    const tab = await browser.visit(`${EXTENSION}src/options/options.html`);
    await until('the settings page', () => browser.firefox.run(() => !!document.querySelector('#shortcut:not([hidden])')).catch(() => false));
    await browser.fill({ address, others, token });
    await browser.firefox.run(() => /** @type {HTMLFormElement} */ (document.getElementById('server')).requestSubmit());
    let text = '';
    await until(`the page to say ${says}`, async () => says.test(text = await browser.firefox.run(() => document.getElementById('result')?.innerText)))
      .catch((error) => { throw new Error(`${error.message}, but it says: ${text}`); });
    return { text, tab };
  };
  /** @param {typeof home} nogon @param {string} path @param {number} [ms] */
  const reaches = async (nogon, path, ms) => {
    const tab = await browser.visit(site.base + path);
    await until(`/${path} to arrive`, () => nogon.urls().includes(site.base + path), ms);
    await browser.shut(tab);
  };
  /** @param {boolean} on */
  const httpsOnly = (on) => browser.inFirefox((value) => /** @type {any} */ (globalThis).Services.prefs.setBoolPref('dom.security.https_only_mode', value), on);

  test('the second address is used while the first is away, and the other way round', async () => {
    await home.stop();
    const { text, tab } = await connect({ address: home.base, others: [away.base] }, /Connected/);
    assert.match(text, new RegExp(`Connected to Nogon test at 127\\.0\\.0\\.1:${away.port}\\s+1 of 2 addresses works from here\\.`));
    assert.match(await browser.firefox.run(() => document.getElementById('address-state')?.innerText), new RegExp(`^Nothing answers at 127\\.0\\.0\\.1:${home.port}\\. `));
    await browser.shut(tab);
    await reaches(away, 'out', 5000);
    await Promise.all([home.start(), away.stop()]);
    await reaches(home, 'back', 10_000);
    await away.start();
  });

  test('what the popup asks of Nogon reaches it wherever it is', async () => {
    await browser.send('connect', { addresses: [home.base, away.base], token: '', headers: [] });
    await home.stop();
    const page = { url: `${site.base}private`, scope: 'page' };
    const { ok, rule } = await browser.send('never', page);
    assert.deepEqual([ok, away.rules.skip], [true, [rule]]);
    assert.equal((await browser.send('allow', { rule })).ok, true);
    assert.deepEqual(away.rules.skip, []);
    // Not everything that answers at the first address is a help.
    await home.start();
    assert.equal((await browser.send('connect', { addresses: [home.base, away.base], token: '', headers: [] })).base, home.base);
    home.gate = 502;
    assert.deepEqual([(await browser.send('never', page)).ok, away.rules.skip], [true, [rule]]);
    home.gate = 0;
    await home.stop();
    await away.stop();
    const answer = await browser.send('never', page);
    assert.deepEqual([answer.ok, answer.code], [false, 'refused']);
    await Promise.all([home.start(), away.start()]);
  });

  test('without encryption only if that’s what was typed', async () => {
    home.askedWith.length = 0;
    const host = `nogon.example.org:${home.port}`;
    const form = { token: 'secret', headers: [{ name: 'X-Extra', value: 'extra' }] };
    const answer = await browser.send('connect', { ...form, addresses: [host] });
    assert.deepEqual([answer.ok, answer.code, answer.detail], [false, 'scheme', `http://${host}/`]);
    assert.ok(home.askedWith.length);
    assert.doesNotMatch(JSON.stringify(home.askedWith), /secret|extra/);
    assert.equal((await browser.send('connect', { ...form, addresses: [`http://${host}`] })).ok, true);
    await reaches(home, 'extra');
    const sent = home.stored.at(-1)?.headers;
    assert.deepEqual([sent?.['x-extra'], sent?.['x-access-token']], ['extra', 'secret']);
  });

  test('the token goes only where Nogon answers', async () => {
    // Something else runs at the second address.
    away.gate = 200;
    away.askedWith.length = 0;
    assert.equal((await browser.send('connect', { addresses: [home.base, away.base], token: 'secret', headers: [] })).ok, true);
    await home.stop();
    const tab = await browser.visit(`${site.base}token`);
    await until('both to be tried', async () => (await browser.storage()).status.link.state === 'down');
    assert.ok(away.askedWith.length);
    assert.doesNotMatch(JSON.stringify(away.askedWith), /secret/);
    away.gate = 0;
    await browser.send('retry');
    await until('the page to arrive', () => away.urls().includes(`${site.base}token`));
    assert.equal(away.stored.at(-1)?.headers['x-access-token'], 'secret');
    await home.start();
    await browser.shut(tab);
  });

  test('the rules of one server are not used for the next', async () => {
    home.rules.skip = ['.*'];
    home.wait = 2000;
    const form = { token: '', headers: [] };
    const server = async () => (await browser.storage('local')).server;
    assert.equal((await browser.send('connect', { ...form, addresses: [home.base] })).ok, true);
    // Its rules are still on their way.
    await browser.send('connect', { ...form, addresses: ['http://127.0.0.1:1/'], anyway: true });
    await sleep(3000);
    assert.equal((await server()).rules, null);
    home.wait = 0;
    await browser.send('connect', { ...form, addresses: [home.base] });
    await until('the rules', async () => (await server()).rules?.skip.length === 1);
  });

  test('another server gets the pages that the last one has already', async () => {
    await browser.send('connect', { addresses: [home.base], token: '', headers: [] });
    await reaches(home, 'both');
    await browser.send('connect', { addresses: [away.base], token: '', headers: [] });
    await reaches(away, 'both');
  });

  test('HTTPS-Only Mode is named when it gets in the way', async () => {
    await httpsOnly(true);
    const { text, tab } = await connect({ address: `http://nogon.example.org:${home.port}` }, /insists on HTTPS/);
    assert.match(text, /Enter the server’s IP address/);
    await browser.shut(tab);
    // Firefox makes an exception for addresses at home, so that advice holds.
    await browser.shut((await connect({ address: `127.0.0.1:${home.port}` }, /Connected/)).tab);
    await httpsOnly(false);
  });

  test('a sign-in in front of Nogon is not mistaken for a wrong token', async () => {
    home.gate = 401;
    const { text, tab } = await connect({ address: home.base }, /asks who you are/);
    assert.match(text, /^Something in front of Nogon.*\s+Sign in to it in a tab/);
    await browser.shut(tab);
  });

  test('an unknown certificate is named without https:// being typed, too', async () => {
    const { text, tab } = await connect({ address: `127.0.0.1:${secure.port}` }, /doesn’t trust|refuses|only uses/);
    assert.match(text, /^Firefox doesn’t trust 127\.0\.0\.1:\d+\s+The certificate is not trusted because it is self-signed/);
    await browser.firefox.click('css selector', '#anyway');
    await until('the address to be kept', async () => (await browser.storage('local')).settings.addresses[0].base === secure.base);
    await browser.shut(tab);
    await browser.send('connect', { addresses: [home.base], token: '', headers: [] });
  });

  test('a certificate Firefox doesn’t know is named, and accepting it in a tab is enough', async () => {
    const { text, tab } = await connect({ address: secure.base }, /doesn’t trust/);
    assert.match(text, /self-signed/);
    await browser.firefox.click('css selector', '#anyway');
    await until('the address to be kept', async () => (await browser.storage('local')).settings.addresses[0].base === secure.base);
    await browser.shut(tab);
    const page = await browser.visit(`${site.base}trusted`);
    await until('the page to wait', async () => (await browser.storage()).status.waiting.count === 1);
    await browser.shut(page);

    const warning = await browser.visit(secure.base);
    /** Presses a button of Firefox's warning. @param {string} now its id today @param {string} before and in older versions */
    const press = (now, before) => browser.firefox.run((...ids) => {
      const card = /** @type {any} */ (document.querySelector('net-error-card'))?.shadowRoot;
      const button = card?.getElementById(ids[0]) ?? document.getElementById(ids[1]);
      if (!button || button.disabled) return false;
      button.click();
      return true;
    }, now, before).catch(() => false);
    await until('the warning to open up', () => press('advanced-button', 'advancedButton'));
    // The button is there a little earlier than it works.
    await until('Firefox to accept the certificate', async () => {
      if (await browser.firefox.run(() => !document.documentURI.startsWith('about:')).catch(() => false)) return true;
      await press('exception-button', 'exceptionDialogButton');
      await sleep(400);
    });
    // Nogon opening in the tab is reason enough to try again at once.
    await until('the page to arrive', () => secure.urls().includes(`${site.base}trusted`));
    await browser.shut(warning);
  });

  test('http and https mixed up are told apart', async () => {
    const offered = () => browser.firefox.run(() => !document.getElementById('anyway')?.hidden);
    const one = await connect({ address: `https://127.0.0.1:${home.port}` }, /doesn’t use HTTPS/);
    assert.match(one.text, /with http:\/\/ above/);
    assert.equal(await offered(), false, 'an address that can’t work isn’t worth keeping');
    await browser.shut(one.tab);
    assert.equal((await browser.storage('local')).settings.addresses[0].base, secure.base, 'nothing is changed by an attempt');
    // The other way round there's nothing to ask.
    await browser.send('connect', { addresses: [home.base], token: '', headers: [] });
    const other = await connect({ address: `http://127.0.0.1:${secure.port}` }, /Connected/);
    await browser.shut(other.tab);
    assert.equal((await browser.storage('local')).settings.addresses[0].base, secure.base);
  });

  test('other trouble is not taken for the wrong kind of address', async () => {
    home.torn = true;
    const { text, tab } = await connect({ address: home.base }, /was cut|HTTPS/);
    assert.match(text, /^The connection to 127\.0\.0\.1:\d+ was cut/);
    await browser.shut(tab);
    home.torn = false;
    const { code, detail } = await browser.send('connect', { addresses: [home.base], token: '', headers: [{ name: 'Not allowed', value: 'x' }] });
    assert.deepEqual([code, detail], ['invalid', 'header']);
  });

  test('a secure address that leads to an open one is not followed', async () => {
    secure.gate = home.base;
    home.askedWith.length = 0;
    const answer = await browser.send('connect', { addresses: [secure.base], token: 'secret', headers: [] });
    assert.deepEqual([answer.ok, answer.code, answer.detail], [false, 'scheme', home.base]);
    assert.ok(home.askedWith.length);
    assert.doesNotMatch(JSON.stringify(home.askedWith), /secret/);
    // Without the token it's the address in use. That it no longer works shows on the button, too.
    const says = `Nogon doesn’t use HTTPS at 127.0.0.1:${home.port}`;
    const { text, tab } = await connect({ address: secure.base }, /doesn’t use HTTPS|Connected/);
    assert.ok(text.startsWith(says), text);
    await until('the button to say so', () => browser.within(async (what) => (await /** @type {any} */ (globalThis).browser.action.getTitle({})).includes(what), says));
    await browser.shut(tab);
  });

  test('withdrawn access to websites is noticed, and can be given back', async () => {
    const badge = () => browser.within(() => /** @type {any} */ (globalThis).browser.action.getBadgeText({}));
    await browser.send('connect', { addresses: [home.base], token: '', headers: [] });
    await until('a quiet button', async () => await badge() === '');
    await browser.within(() => /** @type {any} */ (globalThis).browser.permissions.remove({ origins: ['http://*/*', 'https://*/*'] }));
    await until('the button to warn', async () => await badge() === '!');
    const page = await browser.visit(`${site.base}unseen`);
    const popup = await browser.popup(await browser.idOf(`${site.base}unseen`));
    await until('the popup to say why', async () => /Firefox doesn’t let Madeleine see pages/.test(await browser.text().catch(() => '')));
    await browser.firefox.click('xpath', '//button[normalize-space()="Allow access"]');
    await until('the button to be quiet again', async () => await badge() === '');
    await browser.shut(popup);
    await browser.shut(page);
    await reaches(home, 'seen');
  });

  test('a change of network while Nogon is at work on a page is made up for', async () => {
    // Usually Firefox waits a little longer. The network of this computer changes now and then, so only this test has it.
    await browser.inFirefox(() => /** @type {any} */ (globalThis).Services.prefs.setIntPref('network.http.network-changed.timeout', 1));
    home.mood = 'late';
    home.delay = 25_000;
    const tab = await browser.visit(`${site.base}roaming`);
    const sent = () => home.attempts.filter((r) => r.body.url?.endsWith('roaming')).length;
    await until('the page to be sent', sent);
    home.mood = undefined;
    await browser.inFirefox(() => /** @type {any} */ (globalThis).Services.obs.notifyObservers(null, 'network:link-status-changed', 'changed'));
    await until('the page to arrive', () => home.urls().includes(`${site.base}roaming`), 30_000);
    assert.equal(sent(), 2, 'the first request was cut');
    await browser.shut(tab);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
