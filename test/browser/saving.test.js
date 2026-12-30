// What gets saved, when, and in which form.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { person } from './lib/person.js';
import { fakeNogon, website } from './lib/servers.js';
import { missing, open, sleep, until } from './lib/setup.js';

describe('saving pages', { skip: missing, timeout: 100_000 }, () => {
  /** @type {Awaited<ReturnType<typeof website>>} */ let site;
  /** @type {Awaited<ReturnType<typeof fakeNogon>>} */ let nogon;
  /** @type {Awaited<ReturnType<typeof open>>} */ let browser;
  before(async () => {
    [site, nogon] = await Promise.all([website(), fakeNogon()]);
    browser = await open({ settings: { address: nogon.base } });
  });
  after(async () => { await browser?.close(); await Promise.all([site?.close(), nogon?.close()]); });

  const at = (/** @type {string} */ path) => nogon.stored.filter((r) => (r.body.url ?? r.body.document?.url) === site.base + path);
  /** @param {string} path @param {(body: any) => boolean} [which] @param {number} [ms] */
  const arrives = (path, which = () => true, ms) => until(`/${path} to arrive`, () => at(path).find((r) => which(r.body)), ms);
  const { says, press, popup } = person(() => browser);

  test('a page arrives with its title, icon and date, soon after it was opened', async () => {
    const start = Date.now();
    const tab = await browser.visit(`${site.base}one`);
    const { body, at: arrived, headers } = await arrives('one');
    assert.equal(body.title, 'Page one');
    assert.match(body.html, /Unique text of one/);
    assert.match(body.favicon, /^data:image\/svg/);
    assert.ok(Math.abs(body.added - start / 1000) < 10);
    assert.match(headers['content-type'] ?? '', /json/);
    assert.ok(arrived - start < 6000, `took ${arrived - start} ms`);
    await browser.shut(tab);
  });

  test('what Nogon never reads stays here', async () => {
    const tab = await browser.visit(`${site.base}heavy`);
    const { html } = (await arrives('heavy')).body;
    assert.match(html, /Visible words/);
    assert.match(html, /"headline":"Structured"/);
    for (const gone of ['ghp_', 'color:red', 'a remark', 'AAAAAAAA', 'Never shown', 'preload']) assert.ok(!html.includes(gone), gone);
    await browser.shut(tab);
  });

  test('the insides of web components are part of the page', async () => {
    const tab = await browser.visit(`${site.base}parts`);
    const { html } = (await arrives('parts')).body;
    assert.match(html, /Card of <span slot="name">Ada Lovelace<\/span>/);
    assert.match(html, /Inside the card/);
    assert.match(html, /Deep inside/);
    // Whole, as the page is: one document that starts as the page does, its title in its head, the page in its body, and
    // nothing of the head in the body.
    assert.match(html, /^<!DOCTYPE html>\n<html lang="en"><head>/);
    assert.equal(html.match(/<html\b/g)?.length, 1, 'one html element');
    /** What the stored page has between two tags, provided it has them. @param {string} open @param {string} close */
    const inside = (open, close) => {
      const from = html.indexOf(open);
      const to = html.indexOf(close, from + open.length);
      assert.ok(from >= 0 && to >= 0, `the stored page has ${open}…${close}. It starts: ${html.slice(0, 200)}`);
      return html.slice(from + open.length, to);
    };
    assert.match(inside('<head>', '</head>'), /<title>Parts<\/title>/, 'the title is in the head');
    const body = inside('<body>', '</body>');
    assert.match(body, /Card of <span slot="name">Ada Lovelace<\/span>/, 'and the page is in the body');
    assert.doesNotMatch(body, /<(title|meta|script|style)\b/, 'with nothing of the head in it');
    await browser.shut(tab);
  });

  test('icons, players and form fields are no obstacle', async () => {
    const tab = await browser.visit(`${site.base}widgets`);
    const { body } = await arrives('widgets');
    for (const text of ['Text beside', 'an icon.', 'Folded text.', 'A choice', 'Moving text.', 'The end of it.']) assert.ok(body.html.includes(text), text);
    // What Firefox puts inside them isn't part of the page.
    assert.doesNotMatch(body.html, /shadowrootmode|videocontrols|datetimebox/);
    assert.deepEqual(await browser.firefox.run((html) => [...new DOMParser().parseFromString(html, 'text/html').body.innerText.matchAll(/\b(Play|Mute|Loading|corrupt|Volume)\b/g)].map(String), body.html), []);
    await browser.shut(tab);
  });

  test('a page is stored under the address it gives itself', async () => {
    const tab = await browser.visit(`${site.base}named?utm_source=letter`);
    await arrives('articles/one');
    assert.equal(at('named?utm_source=letter').length, 0);
    await browser.shut(tab);
  });

  test('a page that loads others in place is saved for each of them', async () => {
    const tab = await browser.visit(`${site.base}app`);
    await arrives('app');
    await browser.firefox.run(() => /** @type {any} */ (window).wrappedJSObject?.move?.('two') ?? /** @type {any} */ (window).move('two'));
    const { title, html } = (await arrives('app/two')).body;
    assert.equal(title, 'App: two');
    assert.match(html, /Content of two/);
    await browser.shut(tab);
  });

  test('error pages are left alone, unless asked for', async () => {
    const url = `${site.base}missing`;
    const tab = await browser.visit(url);
    await sleep(3000);
    assert.equal(at('missing').length, 0);
    const { ok } = await browser.send('save', { tabId: await browser.idOf(url) });
    assert.equal(ok, true);
    const { metadata } = (await arrives('missing')).body;
    assert.equal(metadata.ignore_skip_rules, true);
    await browser.shut(tab);
  });

  test('a tab in the background is saved once someone looks at it', async () => {
    const url = `${site.base}behind`;
    await browser.within((address) => /** @type {any} */ (globalThis).browser.tabs.create({ url: address, active: false }), url);
    await sleep(3500);
    assert.equal(at('behind').length, 0);
    const id = await browser.idOf(url);
    await browser.within((tab) => /** @type {any} */ (globalThis).browser.tabs.update(tab, { active: true }), id);
    await arrives('behind');
    await browser.within((tab) => /** @type {any} */ (globalThis).browser.tabs.remove(tab), id);
  });

  test('a page that never finishes loading is saved all the same', async () => {
    const tab = await browser.visit(`${site.base}slow`);
    await arrives('slow');
    await browser.shut(tab);
  });

  test('a page asked for while it’s still loading is saved once it’s there', async () => {
    const url = `${site.base}trickle`;
    const tab = await browser.visit(url);
    assert.deepEqual(await browser.send('save', { tabId: await browser.idOf(url) }), { ok: true });
    const { html, metadata } = (await arrives('trickle')).body;
    assert.match(html, /First half, second half/);
    assert.equal(metadata.ignore_skip_rules, true);
    await browser.shut(tab);
  });

  test('a page asked for while it’s still loading is not swapped for the next one', async () => {
    await browser.send('settings', { changes: { auto: false } });
    const url = `${site.base}trickle?left&ms=30000`;
    const tab = await browser.visit(url);
    const view = await popup(url);
    await says(/It’s still loading\./);
    await press('Save this page');
    await says(/It’s still loading and will be saved after that\./);
    await browser.firefox.switchTo(tab);
    await browser.firefox.go(`${site.base}trickle?unasked&ms=30000`);
    await browser.firefox.switchTo(view);
    await says(/This tab has moved on to another page/);
    await sleep(1000);
    assert.deepEqual(nogon.attempts.filter(({ body }) => /left|unasked/.test(body.url)), []);
    await browser.shut(view);
    await browser.shut(tab);
    await browser.send('settings', { changes: { auto: true } });
  });

  test('plain text and PDFs are saved, too', async () => {
    const text = await browser.visit(`${site.base}plain.txt`);
    assert.match((await arrives('plain.txt')).body.html, /Just text, no markup/);
    await browser.shut(text);
    const paper = await browser.visit(`${site.base}paper`);
    const { path, body } = await arrives('paper');
    assert.equal(path, '/api/add_pdf');
    assert.match(Buffer.from(body.pdf, 'base64').toString('latin1'), /^%PDF-1\.4[^]*Hello from a PDF[^]*%%EOF$/);
    await browser.shut(paper);
    // Nogon removes this from an address and wouldn't know the PDF by the one it was sent with.
    const letter = await browser.visit(`${site.base}paper?utm_source=letter&a=1`);
    await arrives('paper?a=1');
    const view = await popup(`${site.base}paper?utm_source=letter&a=1`);
    await says(/^Saved/);
    await browser.shut(view);
    await browser.shut(letter);
    // Firefox shows extensions the password in an address. It has no business in Nogon.
    const locked = await browser.visit(`${site.base.replace('://', '://me:password@')}paper?locked`);
    await arrives('paper?locked');
    await browser.shut(locked);
    const guarded = `${site.base.replace('://', '://me:password@')}guarded`;
    const open = await browser.visit(guarded);
    await arrives('guarded');
    assert.deepEqual(await browser.send('save', { tabId: await browser.idOf(guarded) }), { ok: true });
    await browser.shut(open);
  });

  test('nothing is saved by itself when that is turned off, and the page in front follows when it is turned on', async () => {
    await browser.send('settings', { changes: { auto: false } });
    const tab = await browser.visit(`${site.base}later`);
    await sleep(3000);
    assert.equal(at('later').length, 0);
    await browser.send('settings', { changes: { auto: true } });
    await arrives('later');
    await browser.shut(tab);
  });

  test('tabs that were open before are saved once someone looks at them', async () => {
    await browser.send('settings', { changes: { auto: false } });
    const early = await browser.visit(`${site.base}early`);
    const front = await browser.visit(`${site.base}front`);
    await browser.idOf(`${site.base}front`);
    await sleep(700);
    await browser.send('settings', { changes: { auto: true } });
    await arrives('front');
    assert.equal(at('early').length, 0);
    await browser.firefox.switchTo(early);
    await arrives('early');
    await browser.shut(front);
    await browser.shut(early);
  });

  test('a rule on the server keeps pages here, and undoing it lets them go', async () => {
    const url = `${site.base}secret`;
    const { ok, rule } = await browser.send('never', { url, scope: 'page' });
    assert.equal(ok, true);
    assert.deepEqual(nogon.rules.skip, [rule]);
    const tab = await browser.visit(url);
    await sleep(3000);
    assert.equal(at('secret').length, 0);
    await browser.send('allow', { rule });
    assert.deepEqual(nogon.rules.skip, []);
    await arrives('secret');
    await browser.shut(tab);
  });

  test('Nogon’s own pages are not saved', async () => {
    const tab = await browser.visit(nogon.base);
    await sleep(2500);
    assert.equal(nogon.attempts.some((r) => r.body.url?.startsWith(nogon.base)), false);
    await browser.shut(tab);
  });

  test('five megabytes of text go through quickly', async () => {
    const start = Date.now();
    const tab = await browser.visit(`${site.base}big?mb=5`);
    const { body, at: arrived } = await arrives('big?mb=5', undefined, 30_000);
    assert.ok(body.html.length > 5e6);
    assert.ok(arrived - start < 12_000, `took ${arrived - start} ms`);
    await browser.shut(tab);
  });

  test('the extension reports no errors of its own', async () => {
    assert.deepEqual(await browser.problems(), []);
  });
});
