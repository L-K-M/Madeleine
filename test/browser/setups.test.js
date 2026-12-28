// Finding Nogon in all kinds of homes, with nothing but what people type.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { certificate, fakeNogon, network, serve, website } from './lib/servers.js';
import { EXTENSION, missing, open, until } from './lib/setup.js';

describe('finding Nogon', { skip: missing, timeout: 100_000 }, () => {
  /** @type {(() => Promise<unknown>)[]} */ const closing = [];
  /** Local ports of what may answer. @type {Record<string, number>} */ const at = {};
  /** @type {Awaited<ReturnType<typeof network>>} */ let net;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    const tls = certificate('nogon.example.org');
    /** @param {string} name @param {{ port: number, close(): Promise<unknown> }} server */
    const add = (name, server) => { at[name] = server.port; closing.push(server.close); };
    const page = (/** @type {any} */ _, /** @type {any} */ response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<title>My NAS</title><p>Welcome</p>');
    const gone = (/** @type {any} */ _, /** @type {any} */ response) => response.writeHead(502, { 'content-type': 'text/html' }).end('<h1>Bad Gateway</h1>');
    add('nogon', await fakeNogon());
    add('nogon with TLS', await fakeNogon({ tls }));
    const careless = await fakeNogon({ tls });
    careless.mood = ({ headers, path }) => `http://${headers.host}${path}`;
    add('sends pages on without encryption', careless);
    add('other pages', await serve(page));
    add('other pages with TLS', await serve(page, 0, tls));
    add('proxy', await serve(gone));
    add('proxy with TLS', await serve(gone, 0, tls));
    add('on to HTTPS', await serve(({ headers, url }, response) => { response.writeHead(302, { location: `https://${headers.host}${url}` }).end(); }));
    net = await network();
    closing.push(net.close);
    browser = await open({ settings: null, prefs: net.prefs });
  });
  after(async () => { await browser?.close(); await Promise.all(closing.map((close) => close())); });

  let homes = 0;
  /**
   * Types an address into the settings page.
   * @param {Record<string, string>} home what answers at which port of its only computer, whose name is `*`
   * @param {string} typed
   * @param {{ trusted?: boolean, name?: string, others?: string[] }} [more]
   */
  const connect = async (home, typed, { trusted = false, name = 'nas*.local', others = [] } = {}) => {
    // Firefox keeps connections open, so every home has names of its own.
    const n = ++homes;
    const named = (/** @type {string} */ text) => text.replaceAll('*', String(n));
    for (const [port, who] of Object.entries(home)) net.places[port.includes(':') ? named(port) : `${named(name)}:${port}`] = who === 'silent' ? who : at[who];
    await browser.trust(trusted);
    const tab = await browser.visit(`${EXTENSION}src/options/options.html`);
    await until('the settings page', () => browser.firefox.run(() => !!document.querySelector('#shortcut:not([hidden])')).catch(() => false));
    await browser.fill({ address: named(typed), others: others.map(named) });
    await browser.firefox.run(() => /** @type {HTMLFormElement} */ (document.getElementById('server')).requestSubmit());
    const text = await until('an answer', () => browser.firefox.run(() => {
      const said = document.getElementById('result')?.innerText.trim();
      return said && !/^Looking/.test(said) && !document.getElementById('connect')?.ariaDisabled && said;
    }), 25_000);
    /** What stays when the user insists. */
    const keep = async () => {
      await browser.firefox.click('css selector', '#anyway');
      // That was looked for already. Nobody has to wait for it twice.
      await until('the address to be kept', () => browser.firefox.run(() => document.getElementById('anyway')?.hidden && !/^Looking/.test(document.getElementById('result')?.innerText ?? '')), 3000);
      return (await browser.storage('local')).settings.addresses[0].base.replace(String(n), '*');
    };
    const address = await browser.firefox.run(() => /** @type {HTMLInputElement} */ (document.getElementById('address')).value);
    return { text: text.replaceAll(String(n), '*'), address: address.replace(String(n), '*'), keep, done: () => browser.shut(tab) };
  };

  for (const [what, home, typed, address, more] of /** @type {[string, Record<string, string>, string, string, object?][]} */ ([
    ['the name of a NAS is enough', { 4433: 'nogon', 80: 'other pages', 443: 'other pages with TLS' }, 'nas*.local', 'http://nas*.local:4433/'],
    ['so is an address with http://', { 4433: 'nogon', 80: 'other pages' }, 'http://nas*.local', 'http://nas*.local:4433/'],
    ['behind a proxy with HTTPS', { 443: 'nogon with TLS', 80: 'on to HTTPS' }, 'nogon*.example.org', 'https://nogon*.example.org/', { trusted: true, name: 'nogon*.example.org' }],
    ['http:// is no obstacle if there’s only HTTPS', { 443: 'nogon with TLS' }, 'http://nogon*.example.org', 'https://nogon*.example.org/', { trusted: true, name: 'nogon*.example.org' }],
    ['not even if nothing answers without it', { 443: 'nogon with TLS', 80: 'silent', 4433: 'silent' }, 'http://nogon*.example.org', 'https://nogon*.example.org/', { trusted: true, name: 'nogon*.example.org' }],
    ['HTTPS at Nogon’s own port', { 4433: 'nogon with TLS' }, 'nogon*.example.org', 'https://nogon*.example.org:4433/', { trusted: true, name: 'nogon*.example.org' }],
  ])) {
    test(what, async () => {
      const found = await connect(home, typed, more);
      assert.match(found.text, /^Connected to Nogon test/);
      assert.equal(found.address, address);
      await found.done();
    });
  }

  test('pages of a NAS don’t hide that Nogon can’t be reached there', async () => {
    const closed = await connect({ 80: 'other pages', 443: 'other pages with TLS' }, 'nas*.local');
    assert.match(closed.text, /^Nothing answers at nas\*\.local:4433\s+Something else answers at nas\*\.local, so the computer is there\. .*server\.address/);
    assert.doesNotMatch(closed.text, /macOS/);
    assert.equal(await closed.keep(), 'http://nas*.local:4433/');
    // What was found out about that computer still holds.
    assert.match(await browser.text(), /so the computer is there/);
    await closed.done();
    const filtered = await connect({ 80: 'other pages', 4433: 'silent' }, 'nas*.local');
    assert.match(filtered.text, /^nas\*\.local:4433 doesn’t answer\s+Something else answers at nas\*\.local, so the computer is there\. A firewall/);
    await filtered.done();
    // What was typed in full is about exactly that.
    const other = await connect({ 80: 'other pages' }, 'http://nas*.local');
    assert.match(other.text, /^nas\*\.local isn’t Nogon/);
    await other.done();
  });

  test('a proxy whose Nogon is down is kept as the address', async () => {
    const home = await connect({ 80: 'proxy' }, 'nas*.local');
    assert.match(home.text, /^Nogon is down\s+The proxy at nas\*\.local answers/);
    assert.equal(await home.keep(), 'http://nas*.local/');
    await home.done();
    // Nobody gave up encryption here, so what’s kept doesn’t either.
    const elsewhere = await connect({ 80: 'proxy' }, 'nogon*.example.org', { name: 'nogon*.example.org' });
    assert.match(elsewhere.text, /^Nogon is down/);
    assert.equal(await elsewhere.keep(), 'https://nogon*.example.org/');
    await elsewhere.done();
  });

  test('a certificate is named whatever was typed', async () => {
    for (const typed of ['nogon*.example.org', 'http://nogon*.example.org', 'https://nogon*.example.org']) {
      const { text, keep, done } = await connect({ 443: 'nogon with TLS' }, typed, { name: 'nogon*.example.org' });
      assert.match(text, /^Firefox doesn’t trust nogon\*\.example\.org\s+The certificate is not trusted because it is self-signed/, typed);
      assert.equal(await keep(), 'https://nogon*.example.org/');
      await done();
    }
    const own = await connect({ 4433: 'nogon with TLS' }, 'http://nas*.local:4433');
    assert.match(own.text, /^Firefox doesn’t trust nas\*\.local:4433/);
    assert.equal(await own.keep(), 'https://nas*.local:4433/');
    await own.done();
  });

  test('of two addresses the one that says more is named, and the other next to its field', async () => {
    // Away from home, the first is silent. The second has a certificate that Firefox doesn’t know.
    const home = { 'nas*.local:4433': 'silent', 'nogon*.example.org:443': 'nogon with TLS' };
    const { text, keep, done } = await connect(home, 'http://nas*.local:4433', { others: ['https://nogon*.example.org'] });
    const said = async () => (await browser.text()).replaceAll(String(homes), '*');
    assert.match(text, /^Firefox doesn’t trust nogon\*\.example\.org/);
    assert.match(await said(), /20:4433\.\s+nas\*\.local:4433 doesn’t answer\. The computer Nogon runs on may be off/);
    assert.equal((await said()).match(/Firefox doesn’t trust/g)?.length, 1, 'nothing is said twice');
    await keep();
    assert.equal((await browser.storage()).status.link.code, 'certificate');
    assert.match(await said(), /Firefox doesn’t trust nogon\*\.example\.org/);
    await done();
  });

  test('a page that was sent on without encryption doesn’t count as saved', async () => {
    const site = await website();
    closing.push(site.close);
    const { text, done } = await connect({ 443: 'sends pages on without encryption', 80: 'nogon' }, 'https://nogon*.example.org', { trusted: true, name: 'nogon*.example.org' });
    assert.match(text, /^Connected/);
    const tab = await browser.visit(`${site.base}private`);
    const page = await until('the page to be kept', async () => (await browser.storage()).status.waiting.items.find(({ url, code }) => url.endsWith('/private') && code));
    assert.equal(page.code, 'not-nogon');
    assert.deepEqual(Object.keys((await browser.storage()).saved ?? {}), []);
    await browser.shut(tab);
    await done();
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
