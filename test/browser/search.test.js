// Search results that were opened. The search engine is a stand-in under its real name, on this computer.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { certificate, fakeNogon, serve, website } from './lib/servers.js';
import { missing, open, until } from './lib/setup.js';

describe('search results', { skip: missing, timeout: 60_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  /** @type {Awaited<ReturnType<typeof serve>>} */ let engine;
  before(async () => {
    engine = await serve((_, response) => {
      response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>Results</title>
        <a id="direct" href="${site.base}found"><h3>The   found page</h3><span>with a snippet</span></a>
        <a id="detour" href="/out?url=${encodeURIComponent(`${site.base}behind`)}">Behind a detour</a>
        <a id="own" href="/settings">Settings</a>`);
    }, 0, certificate('kagi.com'));
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base }, prefs: { 'network.dns.localDomains': 'kagi.com' }, insecure: true });
  });
  after(async () => { await browser?.close(); await Promise.all([engine?.close(), site?.close(), nogon?.close()]); });

  test('the opened result reaches Nogon with the search it belongs to', async () => {
    const results = `https://kagi.com:${engine.port}/search?q=madeleine+recipe`;
    const tab = await browser.visit(results);
    /** The stand-in shows the same page everywhere, so it has to be the right address as well. @param {string} link */
    const shows = (link) => until('the results', () => browser.firefox.run((at, selector) => location.href === at && !!document.querySelector(selector) && document.readyState === 'complete', results, link).catch(() => false));
    for (const [link, path, title] of [['#direct h3', 'found', 'The found page'], ['#detour', 'behind', 'Behind a detour']]) {
      await shows(link);
      await browser.firefox.click('css selector', link);
      const { body } = await until(`${path} to be noted`, () => nogon.stored.find((r) => r.path === '/api/history' && r.body.url === site.base + path));
      assert.deepEqual(body, { url: site.base + path, title, query: 'madeleine recipe' });
      // Going back while the result is still loading would count as an error.
      await until('the result to load', () => browser.firefox.run((from) => location.href !== from && document.readyState === 'complete', results).catch(() => false));
      await browser.firefox.go(results);
    }
    await shows('#own');
    await browser.firefox.click('css selector', '#own');
    await until('the click to have happened', () => browser.firefox.run(() => location.pathname === '/settings').catch(() => false));
    const noted = () => nogon.stored.filter((r) => r.path === '/api/history').length;
    assert.equal(noted(), 2);
    // What a rule keeps out isn't told by this way either.
    assert.equal((await browser.send('never', { url: `${site.base}found`, scope: 'page' })).ok, true);
    await browser.firefox.go(results);
    await shows('#direct h3');
    await browser.firefox.click('css selector', '#direct h3');
    await until('the result to be left out', async () => Object.values((await browser.storage()).tabs).some((/** @type {TabState} */ { url, skip }) => url === `${site.base}found` && skip === 'rule'));
    assert.equal(noted(), 2);
    await browser.shut(tab);
  });
});
