// One Nogon with several addresses: at home, away from home, and what becomes of pages when the network changes.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { person } from './lib/person.js';
import { certificate, fakeNogon, network, secureProxy, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

const HOME = 'nas.local:4433';
const AWAY = 'nas.tail1234.ts.net:4433';

describe('at home and away', { skip: missing, timeout: 200_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let stranger;
  /** @type {Awaited<ReturnType<typeof network>>} */ let net;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon, stranger, net] = await Promise.all([website(), fakeNogon({ token: 'secret' }), fakeNogon(), network()]);
    // Like Nogon since version 0.23. Its name at home is the one in its configuration.
    nogon.host = 'nas.local';
    net.move({ [HOME]: nogon.port, [AWAY]: nogon.port });
    browser = await open({ settings: null, prefs: net.prefs });
  });
  after(async () => { await browser?.close(); await Promise.all([site, nogon, stranger, net].map((server) => server?.close())); });

  const { says, press, settings, popup } = person(() => browser);
  /** @param {string[]} addresses */
  const connect = (...addresses) => browser.send('connect', { addresses, token: 'secret', headers: [] });
  const known = async () => (await browser.storage('local')).settings.addresses;
  /** Nothing happens for a while: connections are closed, and Firefox stops the background. */
  const pause = async () => {
    await browser.inFirefox(() => /** @type {any} */ (globalThis).Services.obs.notifyObservers(null, 'net:prune-all-connections'));
    await browser.doze();
  };
  /** Opens a page, waits until Nogon has it, and tells which way it came and how long that took. @param {string} path @param {number} [ms] */
  const saves = async (path, ms) => {
    const start = Date.now();
    const tab = await browser.visit(site.base + path);
    const page = await until(`/${path} to arrive`, () => nogon.stored.find(({ body }) => (body.url ?? body.document?.url) === site.base + path), ms);
    await browser.shut(tab);
    return { way: net.way(page), took: page.at - start, page };
  };

  test('at home both addresses work, although Nogon goes by only one of them', async () => {
    const answer = await connect('nas.local', 'nas.tail1234.ts.net');
    assert.deepEqual([answer.ok, answer.base, answer.each.map((/** @type {any} */ { ok }) => ok)], [true, `http://${HOME}/`, [true, true]]);
    assert.ok(nogon.refused.includes(AWAY), 'it’s asked by its own name first');
    assert.deepEqual(await known(), [{ base: `http://${HOME}/` }, { base: `http://${AWAY}/`, host: HOME }]);
    assert.equal((await saves('home')).way, HOME);
  });

  test('questions to the same address at the same time don’t get mixed up', async () => {
    nogon.wait = 500;
    // The second starts while the first has got as far as asking by the name that Nogon goes by.
    const both = await browser.within(async (form) => {
      const ask = () => /** @type {any} */ (globalThis).browser.runtime.sendMessage({ type: 'connect', headers: [], ...form });
      const first = ask();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return Promise.all([first, ask()]);
    }, { addresses: ['nas.local', 'nas.tail1234.ts.net'], token: 'secret' });
    nogon.wait = 0;
    assert.deepEqual(both.map((/** @type {any} */ { each }) => each[1].host), [HOME, HOME]);
  });

  test('Nogon’s own pages aren’t saved, whichever address they’re opened at', async () => {
    // Like version 0.22, which shows them at any.
    nogon.host = '';
    for (const place of [HOME, AWAY]) {
      const tab = await browser.visit(`http://${place}/`);
      const id = await browser.idOf(`http://${place}/`);
      assert.equal(await until('the page to be known', async () => (await browser.storage()).tabs?.[id]?.skip), 'nogon');
      await browser.shut(tab);
    }
    nogon.host = 'nas.local';
  });

  test('away from home the next page takes the other way, without waiting for the first', async () => {
    await pause();
    net.move({ [HOME]: 'silent' });
    const { way, took, page } = await saves('away');
    assert.equal(way, AWAY);
    // On a busy computer everything takes longer. With one address after the other it would be more than 15 seconds.
    assert.ok(took < 10_000, `${took} ms`);
    assert.deepEqual([page.headers.host, page.headers['x-access-token']], [HOME, 'secret']);
  });

  test('everything else works there, too', async () => {
    assert.equal((await saves('paper')).page.body.document.title, 'paper');
    const url = `${site.base}away`;
    assert.equal((await browser.send('label', { url, label: 'trip' })).ok, true);
    assert.equal(nogon.label(url), 'trip');
    const { ok, rule } = await browser.send('never', { url, scope: 'page' });
    assert.deepEqual([ok, nogon.rules.skip], [true, [rule]]);
    assert.equal((await browser.send('allow', { rule })).ok, true);
    // For this, Nogon is asked whether it has the page.
    await browser.send('settings', { changes: { label: 'usual' } });
    assert.equal((await saves('labelled')).page.body.label, 'usual');
    await browser.send('settings', { changes: { label: '' } });
    assert.ok(nogon.stored.slice(1).every((page) => net.way(page) === AWAY));
  });

  test('what the popup asks for finds the way, too, without a page going first', async () => {
    net.move({ [HOME]: nogon.port });
    await pause();
    assert.equal((await saves('there')).way, HOME);
    net.move({ [HOME]: 'silent' });
    await pause();
    const start = Date.now();
    assert.equal((await browser.send('label', { url: `${site.base}there`, label: 'trip' })).ok, true);
    // Asking the first address in vain takes 15 seconds.
    assert.ok(Date.now() - start < 10_000);
    assert.equal(nogon.label(`${site.base}there`), 'trip');
  });

  test('connecting once more doesn’t forget what’s known about an address that’s out of reach, nor what was saved', async () => {
    net.move({ [HOME]: undefined });
    const before = { addresses: await known(), saved: Object.keys((await browser.storage()).saved) };
    assert.ok(before.saved.length);
    const answer = await connect(`http://${HOME}/`, `http://${AWAY}/`);
    assert.deepEqual([answer.ok, answer.each.map((/** @type {any} */ { ok }) => ok)], [true, [false, true]]);
    assert.deepEqual({ addresses: await known(), saved: Object.keys((await browser.storage()).saved) }, before);
    net.move({ [HOME]: 'silent' });
  });

  test('Nogon’s own pages open where it accepts browsers, and if that’s out of reach, the popup says so', async () => {
    const tab = await browser.visit(`${site.base}away`);
    const view = await popup(`${site.base}away`);
    const before = await browser.firefox.handles();
    await press('Open Nogon');
    await says(/Nogon’s own pages only open at nas\.local:4433, which doesn’t answer from here\. If nas\.tail1234\.ts\.net:4433 works everywhere, set it as server\.base_url/);
    assert.deepEqual(await browser.firefox.handles(), before);
    await browser.shut(view);
    // Now it's the other way round: what's in use works, but not for browsers.
    net.move({ [HOME]: nogon.port });
    assert.equal((await connect('nas.tail1234.ts.net', 'nas.local')).base, `http://${AWAY}/`);
    await popup(`${site.base}away`);
    await press('Open Nogon');
    const opened = await until('another tab', async () => (await browser.firefox.handles()).find((handle) => !before.includes(handle)));
    await browser.firefox.switchTo(opened);
    await says(/Search your pages/);
    assert.equal(await browser.firefox.run(() => location.href), `http://${HOME}/`);
    await browser.shut(opened);
    await browser.shut(tab);
  });

  test('back home the first address is used again', async () => {
    assert.equal((await connect('nas.local', 'nas.tail1234.ts.net')).base, `http://${HOME}/`);
    net.move({ [HOME]: 'silent' });
    await pause();
    assert.equal((await saves('out')).way, AWAY);
    net.move({ [HOME]: nogon.port });
    await pause();
    assert.equal((await saves('back')).way, HOME);
  });

  test('if the network changes right after a page was saved, the next one doesn’t wait for long either', async () => {
    await saves('last');
    net.move({ [HOME]: 'silent' });
    const { way, took } = await saves('first');
    assert.equal(way, AWAY);
    assert.ok(took < 13_000, `${took} ms`);
  });

  test('whoever has the address of Nogon in another network gets neither pages nor the token', async () => {
    stranger.gate = 200;
    net.move({ [HOME]: stranger.port });
    await pause();
    assert.equal((await saves('private')).way, AWAY);
    assert.ok(stranger.askedWith.length, 'it was asked whether it’s Nogon');
    // Now it's the only one that answers. The popup would like to know whether the rules still keep this page out.
    const url = `${site.base}excluded`;
    const { rule } = await browser.send('never', { url, scope: 'page' });
    const tab = await browser.visit(url);
    const tabId = await browser.idOf(url);
    await until('the page to be left out', async () => (await browser.storage()).tabs[tabId]?.skip === 'rule');
    await browser.within(async () => {
      const { storage } = /** @type {any} */ (globalThis).browser;
      const { server } = await storage.local.get('server');
      await storage.local.set({ server: { ...server, rulesAt: 0 } });
    });
    net.move({ [AWAY]: undefined });
    await pause();
    for (let i = 0; i < 2; i++) {
      await browser.send('look', { tabId });
      await until('nobody to be found', async () => (await browser.storage()).status.link.state === 'down');
    }
    await sleep(500);
    assert.equal((await browser.storage()).status.link.base, `http://${HOME}/`);
    assert.equal(stranger.attempts.length, 0);
    assert.doesNotMatch(JSON.stringify(stranger.askedWith), /secret/);
    net.move({ [AWAY]: nogon.port });
    await browser.shut(tab);
    assert.equal((await browser.send('allow', { rule })).ok, true);
  });

  test('while no address answers, pages wait, and that’s what is said', async () => {
    await pause();
    net.move({ [HOME]: 'silent', [AWAY]: undefined });
    const tab = await browser.visit(`${site.base}train`);
    await until('all to be tried', async () => { const { status } = await browser.storage(); return status.waiting.count && status.link.state === 'down'; }, 20_000);
    const view = await popup(`${site.base}train`);
    await says(/Waiting for Nogon[^]*Nogon can’t be reached\s+None of its addresses answers\./);
    net.move({ [AWAY]: nogon.port });
    await press('Try now');
    await until('the page to arrive', () => nogon.urls().includes(`${site.base}train`));
    await browser.shut(view);
    await browser.shut(tab);
  });

  test('Nogon opening in a tab and Firefox being back online are reason enough to look for it at once', async () => {
    nogon.alive = false;
    net.move({ [HOME]: nogon.port, [AWAY]: undefined });
    await pause();
    const asked = nogon.asked.length;
    let tab = await browser.visit(`${site.base}vpn`);
    await until('the page to wait', async () => (await browser.storage()).status.waiting.items.some((/** @type {Item} */ { url }) => url === `${site.base}vpn`));
    await until('Nogon to be looked for', () => nogon.asked.length > asked);
    const start = Date.now();
    // That was too early, and the connection is gone. It takes eight seconds until that shows, and five more until the
    // next try.
    nogon.alive = true;
    net.move({ [HOME]: nogon.port });
    const own = await browser.visit(`http://${HOME}/`);
    await until('the page to arrive', () => nogon.urls().includes(`${site.base}vpn`));
    assert.ok(Date.now() - start < 10_000, `${Date.now() - start} ms`);
    await browser.shut(own);
    await browser.shut(tab);

    net.move({ [HOME]: undefined, [AWAY]: undefined });
    await pause();
    tab = await browser.visit(`${site.base}wifi`);
    await until('the next try to be far away', async () => {
      await browser.send('retry', {});
      return (await browser.storage()).status.link.next > Date.now() + 30_000;
    });
    net.move({ [HOME]: nogon.port, [AWAY]: nogon.port });
    await browser.inFirefox(() => {
      const { io } = /** @type {any} */ (globalThis).Services;
      io.offline = true;
      io.offline = false;
    });
    await until('the page to arrive', () => nogon.urls().includes(`${site.base}wifi`), 15_000);
    await browser.shut(tab);
  });

  test('an address that couldn’t be tried when it was entered is looked for later, wherever Nogon is there', async () => {
    net.move({ [HOME]: nogon.port, [AWAY]: undefined });
    await pause();
    const answer = await connect('nas.local', 'box.tail1234.ts.net');
    assert.deepEqual([answer.ok, answer.each.map((/** @type {any} */ { ok }) => ok)], [true, [true, false]]);
    assert.deepEqual(await known(), [{ base: `http://${HOME}/` }, { base: 'http://box.tail1234.ts.net:4433/', typed: 'box.tail1234.ts.net' }]);
    await pause();
    // It isn't at the port that was the best guess.
    net.move({ [HOME]: 'silent', 'box.tail1234.ts.net:80': nogon.port });
    assert.equal((await saves('found')).way, 'box.tail1234.ts.net:80');
    assert.deepEqual(await known(), [{ base: `http://${HOME}/` }, { base: 'http://box.tail1234.ts.net/', host: HOME }]);
  });

  test('it’s enough to enter the address that Nogon goes by, even if it doesn’t answer from here', async (t) => {
    const other = await fakeNogon();
    t.after(other.close);
    other.host = 'cellar.local';
    const AT = 'cellar.tail1234.ts.net:4433';
    net.move({ [AT]: other.port });
    const tab = await settings();
    await browser.fill({ address: 'cellar.tail1234.ts.net', others: [], token: '' });
    await press('Connect');
    await says(/Nogon doesn’t accept the address cellar\.tail1234\.ts\.net\s+Since version 0\.23 it only accepts the one in its configuration, server\.base_url\. Enter that one above, too\./);
    assert.doesNotMatch(await browser.text(), /anyway/, 'on its own it can’t work');
    await browser.fill({ others: ['cellar.local'] });
    await press('Connect');
    const text = await says(/Connected to Nogon test at cellar\.tail1234\.ts\.net:4433\s+1 of 2 addresses works from here\./, 20_000);
    assert.match(text, /Nogon’s own pages don’t open here, only at cellar\.local:4433\./);
    assert.match(text, /cellar\.local can’t be found\./);
    await browser.shut(tab);
  });

  test('an address with HTTPS and HTTP/2 works as well', async (t) => {
    const SHELF = 'shelf.tail1234.ts.net';
    const front = await secureProxy(nogon.port, certificate(SHELF));
    t.after(front.close);
    net.move({ [HOME]: 'silent', [`${SHELF}:443`]: front.port });
    await browser.trust(true);
    const answer = await connect(HOME, SHELF);
    assert.deepEqual([answer.ok, answer.base, answer.each[1].host], [true, `https://${SHELF}/`, HOME]);
    await saves('shelf');
    await browser.trust(false);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
