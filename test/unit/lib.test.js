import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { codeFor, judge } from '../../src/background/nogon.js';
import { candidates, fileName, isLocalNetwork, isLoopback, isOnServer, namesPdf, pageUrl, shortAddress, storedUrl } from '../../src/lib/address.js';
import { explainPage, explainServer } from '../../src/lib/errors.js';
import { ago, count, duration, size, sizeOf } from '../../src/lib/format.js';
import { describePage, readerOf } from '../../src/lib/page-state.js';
import { isSkipped, pageRule, siteName, siteRule, toRegExp } from '../../src/lib/rules.js';
import { dueAt, isUpdate } from '../../src/lib/versions.js';

describe('server addresses', () => {
  test('a port that was typed is taken at its word, and http:// does not rule out https://', () => {
    assert.deepEqual(candidates(' https://nogon.example.org:8443/ '), ['https://nogon.example.org:8443/']);
    assert.deepEqual(candidates('http://10.0.0.2:4433'), ['http://10.0.0.2:4433/', 'https://10.0.0.2:4433/']);
    assert.deepEqual(candidates('http://nas'), ['http://nas/', 'https://nas/', 'http://nas:4433/', 'https://nas:4433/']);
  });
  test('a default port that was typed counts as typed', () => {
    assert.deepEqual(candidates('https://nas:443'), ['https://nas/']);
    assert.equal(candidates('http://nas:80')[0], 'http://nas/');
  });
  test('at home the usual port without a certificate comes first', () => {
    assert.equal(candidates('192.168.1.20')[0], 'http://192.168.1.20:4433/');
    assert.equal(candidates('nas.local')[0], 'http://nas.local:4433/');
    assert.equal(candidates('localhost')[0], 'http://localhost:4433/');
    assert.equal(candidates('[fd00::1]')[0], 'http://[fd00::1]:4433/');
  });
  test('so it does within a Tailscale network, which encrypts everything itself', () => {
    for (const host of ['100.64.0.1', '100.127.9.9', 'nas.tail1234.ts.net']) assert.equal(candidates(host)[0], `http://${host}:4433/`);
  });
  test('a number alone does not make an address local', () => {
    for (const host of ['203.0.113.10', '100.63.0.1', '100.128.0.1', '172.32.0.1', '[2001:db8::1]']) assert.equal(candidates(host)[0], `https://${host}/`);
  });
  test('elsewhere a secure address comes first', () => {
    const [first, ...rest] = candidates('nogon.example.org');
    assert.equal(first, 'https://nogon.example.org/');
    assert.ok(rest.includes('http://nogon.example.org:4433/'));
  });
  test('any page of Nogon leads to it', () => {
    assert.deepEqual(candidates('https://example.org:443/nogon/settings?tab=app#x'), ['https://example.org/nogon/settings/', 'https://example.org/nogon/', 'https://example.org/']);
  });
  test('a secure address is never quietly swapped for an open one', () => {
    assert.ok(candidates('https://nogon.example.org').every((c) => c.startsWith('https:')));
  });
  test('what isn’t an address is refused', () => {
    for (const text of ['', '   ', 'two words', 'ftp://x', 'http://', 'javascript:alert(1)//', 'moz-extension://x']) assert.deepEqual(candidates(text), [], text);
  });
  test('Nogon’s own pages are recognised the way Nogon does it', () => {
    assert.ok(isOnServer('http://localhost:4433/search', 'http://127.0.0.1:4433/'));
    assert.ok(isOnServer('https://x.org/anything', 'https://x.org/nogon/'));
    assert.ok(!isOnServer('http://127.0.0.1:8080/', 'http://127.0.0.1:4433/'));
    assert.ok(!isOnServer('https://x.org/', 'http://x.org/'));
    assert.ok(!isOnServer('about:blank', 'http://x.org/'));
  });
  test('kinds of hosts', () => {
    for (const host of ['10.1.2.3', '192.168.0.1', '172.16.0.1', '172.31.9.9', 'nas', 'nas.local', 'box.lan', '[fd12::1]', '[fe80::1]']) assert.ok(isLocalNetwork(host), host);
    for (const host of ['172.32.0.1', '8.8.8.8', 'example.org', 'localhost', '127.0.0.1', '100.101.102.103', '[2001:db8::1]']) assert.ok(!isLocalNetwork(host), host);
    assert.ok(isLoopback('127.0.0.1') && isLoopback('[::1]') && !isLoopback('128.0.0.1'));
    assert.equal(shortAddress('https://x.org/nogon/'), 'x.org/nogon');
    assert.equal(shortAddress('http://10.0.0.2:4433/'), '10.0.0.2:4433');
  });
  test('an address calls a page a PDF by the end of its path, whatever its case and whatever else is asked for there', () => {
    for (const address of ['https://x.org/a.pdf', 'https://x.org/A.PDF', 'https://x.org/dir/a.pdf?file=1&next=.pdf#page=2']) assert.equal(namesPdf(address), true, address);
    for (const address of ['https://x.org/pdf', 'https://x.org/a.pdf/page', 'https://x.org/a.pdf/', 'https://x.org/paper?file=a.pdf', 'https://x.org/apdf', 'https://x.org/a.pdf.txt']) assert.equal(namesPdf(address), false, address);
  });
  test('a page’s address goes without password and place', () => {
    assert.equal(pageUrl('https://me:pw@x.org/a?b=1#c'), 'https://x.org/a?b=1');
    assert.equal(pageUrl('https://x.org/a@b?c=d@e#f@g'), 'https://x.org/a@b?c=d@e');
    assert.equal(pageUrl('about:blank'), 'about:blank');
  });
});

describe('rules', () => {
  test('rules made here match what they should, and nothing else', () => {
    const page = pageRule('https://example.org/a.b?c=d+(e)');
    assert.ok(isSkipped('https://example.org/a.b?c=d+(e)', { allow: [], skip: [page] }));
    assert.ok(!isSkipped('https://example.org/aXb?c=d+(e)', { allow: [], skip: [page] }));
    assert.ok(!isSkipped('https://example.org/a.b?c=d+(e)&f', { allow: [], skip: [page] }));
    const site = siteRule('https://www.example.org/some/page');
    for (const url of ['https://example.org/', 'http://www.example.org/x', 'https://example.org:8443/x']) assert.ok(isSkipped(url, { allow: [], skip: [site] }), url);
    for (const url of ['https://notexample.org/', 'https://exampleXorg/', 'https://sub.example.org/', 'https://other.org/?u=https://example.org/']) assert.ok(!isSkipped(url, { allow: [], skip: [site] }), url);
    assert.ok(!/\s/.test(page + site), 'Nogon separates rules by spaces');
  });
  test('with a list of allowed pages the others are skipped', () => {
    const rules = { allow: ['^https://a\\.org', 'wiki'], skip: ['private'] };
    assert.ok(!isSkipped('https://a.org/x', rules));
    assert.ok(!isSkipped('https://b.org/wiki', rules));
    assert.ok(isSkipped('https://b.org/', rules));
    assert.ok(isSkipped('https://a.org/private', rules));
  });
  test('patterns only Go understands are left to the server', () => {
    for (const pattern of ['(?i:x)y', '(?P<n>x)', '\\Ax', 'x\\z', '[[:alpha:]]', '\\pN', '(', 'x*+', '[]a]', '[^]a]']) assert.equal(toRegExp(pattern), null, pattern);
    assert.ok(!isSkipped('https://x.org/', { allow: ['\\Ahttps'], skip: [] }), 'not refused on a guess');
    assert.ok(isSkipped('https://X.org/', { allow: [], skip: ['(?i)x\\.ORG'] }));
  });
  test('patterns that could keep JavaScript busy forever are left to the server', () => {
    for (const pattern of ['^https?://(.*\\.)*example\\.com/', '(a+)+$', '(a|aa)*b', '((x*)y)+', '(a?b?)*c', '(\\w+\\s?){9}x']) assert.equal(toRegExp(pattern), null, pattern);
    for (const pattern of ['^https?://([^/]+\\.)?example\\.com(:[0-9]+)?/', '.*google.*/search', '(ab)+c', '[(]a*[)]*', '\\(a*\\)*', 'a{2,5}']) assert.ok(toRegExp(pattern), pattern);
    for (const rule of [pageRule('https://x.org/a?b=(c*)+'), siteRule('https://x.org/')]) assert.ok(toRegExp(rule), rule);
    const start = Date.now();
    isSkipped(`https://${'a.'.repeat(60)}org/`, { allow: [], skip: ['^https?://(.*\\.)*example\\.com/'] });
    assert.ok(Date.now() - start < 100);
  });
  test('no rules, no skipping', () => {
    assert.ok(!isSkipped('https://x.org/', null));
    assert.equal(siteName('https://www.x.org/y'), 'x.org');
  });
});

describe('what an answer means', () => {
  const asked = 'http://n/api/add';
  /** @param {number} status @param {string} [text] @param {string} [type] */
  const means = (status, text = '', type = 'text/plain', url = asked, method = 'POST') => judge({ status, text, type, asked, url, method });
  test('only a plain yes from Nogon counts as saved', () => {
    assert.equal(means(201).ok, true);
    assert.equal(means(200, '<html>Sign in', 'text/html').code, 'not-nogon');
    assert.equal(means(200, '', 'text/plain', 'https://login.example/').code, 'not-nogon');
    assert.equal(means(200, '{"a":1}', 'application/json', 'https://moved/api/config', 'GET').ok, true);
    assert.equal(means(201, '', '', 'https://moved/api/add').ok, true, 'a redirect that keeps the page');
    // Taken as saved, every page after it would go without encryption, too.
    const open = judge({ status: 201, text: '', type: '', asked: 'https://n/api/add', url: asked, method: 'POST' });
    assert.deepEqual([open.ok, open.code], [false, 'not-nogon'], 'a redirect that gives up encryption');
  });
  test('who turns us away without a word is told apart from who has something to say', () => {
    assert.deepEqual([means(403).blank, means(403, 'forbidden').blank], [true, false]);
  });
  test('refusals', () => {
    assert.equal(means(400, 'missing url').detail, 'missing url');
    /** @type {[number, string][]} */
    const table = [[400, 'invalid'], [401, 'auth'], [403, 'auth'], [404, 'not-nogon'], [405, 'not-nogon'], [406, 'rule'], [408, 'broken'], [422, 'sensitive'], [429, 'busy'], [500, 'server-error'], [502, 'gateway'], [503, 'gateway'], [504, 'gateway'], [522, 'gateway'], [507, 'server-error'], [418, 'invalid']];
    for (const [status, code] of table) assert.equal(means(status).code, code, String(status));
    assert.equal(means(503, 'server is reloading').code, 'busy');
    // Go, nginx and Apache.
    for (const text of ['Client sent an HTTP request to an HTTPS server.\n', '<center>The plain HTTP request was sent to HTTPS port</center>', 'You\'re speaking plain HTTP to an SSL-enabled server port.', 'Bad Request This combination of host and port requires TLS.']) assert.equal(means(400, text, 'text/html').code, 'scheme', text);
    assert.equal(means(400, 'only http and https addresses can be added').code, 'invalid');
  });
  test('the limit is learnt from Nogon, and a proxy’s refusal is told apart', () => {
    const nogon = means(413, '{"error":"request body too large","code":"request_too_large","limit_bytes":1048576}', 'application/json');
    assert.deepEqual([nogon.code, nogon.limit, nogon.detail], ['too-large', 1048576, '']);
    assert.deepEqual([means(413, '<html>nginx', 'text/html').limit, means(413).detail], [undefined, 'proxy']);
  });
  test('a web page as an error message is not repeated to the user', () => {
    assert.equal(means(500, '<html><h1>Oops', 'text/html').detail, '');
    assert.equal(means(500, 'x'.repeat(1000)).detail?.length, 300);
  });
  test('Firefox’s reasons', () => {
    /** @type {[string, string][]} */
    const table = [['NS_ERROR_CONNECTION_REFUSED', 'refused'], ['NS_ERROR_UNKNOWN_HOST', 'unknown-host'], ['NS_ERROR_NET_TIMEOUT', 'timeout'], ['NS_ERROR_NET_RESET', 'broken'], ['NS_ERROR_NET_INTERRUPT', 'broken'], ['NS_ERROR_NET_PARTIAL_TRANSFER', 'broken'], ['NS_ERROR_ABORT', 'broken'], ['NS_ERROR_OFFLINE', 'offline'], ['The certificate is not trusted because it is self-signed.', 'certificate'], ['NS_ERROR_FAILURE', 'network'], ['', 'network']];
    for (const [reason, code] of table) assert.equal(codeFor(reason), code, reason);
  });
});

describe('words', () => {
  test('sizes and times', () => {
    assert.deepEqual([size(12), size(840_000), size(3_400_000), size(42_000_000)], ['12 bytes', '840 KB', '3.4 MB', '42 MB']);
    assert.equal(sizeOf(3_100_000, 8_400_000), '3.1 of 8.4 MB');
    assert.equal(sizeOf(20_000, 84_000), '20 of 84 KB');
    assert.equal(sizeOf(400, 900), '400 of 900 bytes');
    assert.equal(sizeOf(9e6, 8.4e6), '8.4 of 8.4 MB');
    assert.deepEqual([duration(400), duration(59_400), duration(61_000), duration(3_600_000), duration(49 * 3_600_000)], ['0 s', '59 s', '1 min', '1 h', '2 days']);
    assert.deepEqual([ago(0, 10_000), ago(0, 300_000)], ['just now', '5 min ago']);
    assert.deepEqual([count(1, 'page'), count(1200, 'page')], ['1 page', '1,200 pages']);
  });
  test('every kind of trouble has a title and says what helps', () => {
    for (const code of /** @type {Code[]} */ (['no-server', 'offline', 'refused', 'unknown-host', 'timeout', 'broken', 'network', 'certificate', 'https-only', 'scheme', 'wrong-host', 'gateway', 'busy', 'auth', 'proxy', 'invalid', 'read-only', 'not-nogon', 'permission', 'server-error', 'slow', 'stuck'])) {
      const { title, help } = explainServer(code, { address: 'http://10.0.0.2:4433/', detail: code === 'scheme' ? 'http://10.0.0.2:4433/' : '' });
      assert.ok(title && help && !/undefined|\.\.|NS_/.test(title + help), `${code}: ${title} ${help}`);
    }
    for (const code of /** @type {Code[]} */ (['rule', 'sensitive', 'too-large', 'server-error', 'slow', 'pdf-gone', 'lost', 'storage', 'not-nogon', 'auth', 'broken', 'gateway', 'busy', 'internal'])) {
      const { title, help } = explainPage(code, { limit: 41943040 });
      assert.ok(title && help && !/undefined|\.\./.test(title + help), `${code}: ${title} ${help}`);
    }
  });
  test('hints fit the situation', () => {
    assert.match(explainServer('timeout', { several: true }).help, /None of its addresses answers/);
    assert.match(explainServer('stuck', { several: true }).help, /^It answers/);
    assert.match(explainServer('refused', { address: 'http://127.0.0.1:4433/' }).help, /the computer you’re using/);
    assert.match(explainServer('refused', { address: 'http://192.168.1.9:4433/', mac: true }).help, /Local Network/);
    assert.doesNotMatch(explainServer('refused', { address: 'http://192.168.1.9:4433/' }).help, /macOS/);
    const nas = { address: 'http://nas:4433/', elsewhere: 'http://nas/', mac: true, here: true };
    assert.match(explainServer('refused', { ...nas, elsewhere: '' }).help, /server\.address.*Local Network/);
    assert.match(explainServer('refused', nas).help, /^Something else answers at nas, so the computer is there\..*server\.address/);
    assert.doesNotMatch(explainServer('refused', nas).help, /macOS/);
    for (const used of [{ here: false }, { reached: true }]) assert.match(explainServer('refused', { ...nas, elsewhere: '', ...used }).help, /^Check whether Nogon is running there\. macOS may also/, 'the rest is no news to someone who uses it');
    assert.match(explainServer('timeout', nas).help, /firewall/);
    assert.match(explainServer('auth', { token: true }).title, /doesn’t accept the token/);
    assert.match(explainServer('auth').title, /asks who you are/);
    assert.match(explainServer('auth', { here: true }).help, /above/);
    assert.match(explainServer('scheme', { address: 'https://nas:4433/', detail: 'http://nas:4433/', here: true }).title, /doesn’t use HTTPS at nas:4433/);
    assert.match(explainServer('scheme', { address: 'http://nas/', detail: 'https://nas/', here: true }).help, /https:\/\/ above/);
    assert.match(explainServer('wrong-host', { address: 'http://nas.tail1234.ts.net:4433/', here: true }).title, /doesn’t accept the address nas\.tail1234\.ts\.net$/);
    assert.match(explainPage('too-large', { limit: 41943040 }).help, /42 MB/);
    assert.match(explainPage('too-large', { detail: 'proxy' }).help, /proxy/);
    assert.match(explainPage('server-error', { detail: 'disk full.' }).help, /“disk full”\.$/);
  });
});

describe('trouble with several addresses', () => {
  const home = { address: 'http://192.168.1.9:4433/', several: true };
  test('silence is about all of them', () => {
    for (const code of /** @type {Code[]} */ (['timeout', 'unknown-host', 'network'])) {
      const { title, help } = explainServer(code, home);
      assert.equal(title, 'Nogon can’t be reached', code);
      assert.match(help, /None of its addresses answers.*VPN/, code);
    }
  });
  test('whoever says more than that is named', () => {
    for (const code of /** @type {Code[]} */ (['refused', 'certificate', 'not-nogon'])) assert.match(explainServer(code, home).title, /192\.168\.1\.9:4433/, code);
  });
  test('one that works tells what’s wrong with the others', () => {
    const { help } = explainServer('refused', { ...home, here: true, works: 'http://nas.tail1234.ts.net:4433/' });
    assert.match(help, /^Nogon may only listen at nas\.tail1234\.ts\.net:4433\. .*server\.address/);
  });
});

describe('the page in front', () => {
  const now = 1_700_000_000_000;
  const url = 'https://x.org/a';
  /** @type {any} */
  const settings = { addresses: [{ base: 'http://n/' }], auto: true };
  const status = (/** @type {any} */ more = {}) => ({ link: { state: 'ok', since: 0, tries: 0, next: 0, base: 'http://n/' }, sending: [], waiting: { count: 0, updates: 0, stored: 0, items: [] }, failed: { count: 0, items: [] }, dropped: 0, unsaved: false, allowed: true, ...more });
  const known = (/** @type {any} */ more = {}) => ({ url, key: url, title: '', kind: 'page', skip: '', status: 200, ...more });
  const item = (/** @type {any} */ more = {}) => ({ id: 'i', kind: 'page', url, title: '', label: '', at: now, tries: 0, next: 0, failed: false, ...more });
  const say = (/** @type {any} */ more = {}) => describePage({ url, known: known(), status: status(), saved: {}, recent: [], settings, now, ...more });
  /** @param {any} view */
  const actions = (view) => view.actions.map((/** @type {any} */ a) => a.action);

  test('before anything happened', () => {
    assert.match(say({ settings: { addresses: [] } }).heading, /isn’t set up/);
    assert.match(say({ url: 'about:config', known: undefined }).heading, /can’t be saved/);
    assert.match(say({ known: known({ skip: 'nogon' }) }).heading, /This is Nogon/);
    assert.match(say().text ?? '', /in a moment/);
    assert.deepEqual(actions(say({ known: undefined })), ['save']);
    assert.equal(say({ known: undefined, loading: true }).text, 'It’s still loading.');
    assert.equal(say({ known: undefined, url: 'about:blank' }).heading, 'This page can’t be saved');
    assert.deepEqual(say({ known: undefined, url: 'about:blank', loading: true }), { heading: 'Not saved yet', text: 'It’s still loading.', actions: [] }, 'a new tab is empty until the website has answered');
    assert.equal(say({ known: undefined, loading: true, asked: true }).text, 'It’s still loading and will be saved after that.');
    assert.match(say({ known: known({ url: 'https://x.org/other', key: 'https://x.org/other', skip: 'rule' }) }).heading, /Not saved yet/, 'what is known about another page doesn’t count');
    assert.match(say({ url: `${url}#part`, known: known({ skip: 'rule' }) }).text ?? '', /rules/, 'a place within the page is still the page');
  });
  test('on its way', () => {
    const sending = (/** @type {any} */ more) => status({ sending: [{ id: 'i', kind: 'page', url, title: '', manual: false, stage: 'upload', sent: 5e6, total: 1e7, since: now, ...more }] });
    assert.deepEqual(say({ status: sending({}) }).progress, { value: 0.5, label: 'Uploading, 5 of 10 MB' });
    assert.deepEqual(say({ status: sending({ stage: 'answer' }) }).progress, { value: null, label: 'Nogon is adding it' });
    assert.deepEqual(say({ status: sending({ stage: 'answer', since: now - 12_000 }) }).progress, { value: null, label: 'Nogon is adding it, 12 s so far' });
  });
  test('waiting for the server, for its turn, or for another try', () => {
    const waiting = { count: 1, updates: 0, stored: 1, items: [item()] };
    assert.match(say({ status: status({ waiting, link: { state: 'down', code: 'refused' } }) }).heading, /Waiting for Nogon/);
    assert.match(say({ status: status({ waiting }) }).heading, /Saving/);
    assert.equal(say({ status: status({ waiting }) }).text, 'Other pages go first.');
    assert.equal(say({ status: status({ waiting, link: { state: 'checking' } }) }).text, 'Looking for Nogon…');
    const again = say({ status: status({ waiting: { ...waiting, items: [item({ tries: 1, code: 'server-error', next: now + 60_000 })] } }) });
    assert.equal(again.heading, 'Not saved yet');
    assert.match(again.text ?? '', /Next try in 1 min\.$/);
    assert.deepEqual(actions(again), ['retry', 'discard']);
    const failed = say({ status: status({ failed: { count: 1, items: [item({ failed: true, code: 'too-large' })] } }), server: { limit: 41943040 } });
    assert.equal(failed.heading, 'Not saved');
    assert.match(failed.text ?? '', /42 MB/);
    const long = status({ link: { state: 'down', code: 'timeout' }, waiting: { count: 80, updates: 0, stored: 1, items: [] } });
    assert.match(say({ item: item(), status: long }).heading, /Waiting/, 'even if it’s too far back to be listed');
    assert.equal(say({ item: item(), status: long, saved: { [url]: { at: now + 1, hash: '', length: 0, level: 0, label: '' } } }).heading, 'Saved', 'what was known at first gives way to what happened since');
    assert.doesNotMatch(say({ item: item() }).heading, /Saving|Waiting/, 'nor does it count when nothing is waiting any more');
  });
  test('saved, and refused', () => {
    const saved = { [url]: { at: now - 300_000, hash: '', length: 0, level: 0, label: '' } };
    const view = say({ saved });
    assert.deepEqual([view.heading, view.when, view.text], ['Saved', '5 min ago', '']);
    assert.match(say({ saved: { [url]: { ...saved[url], level: 2 } } }).text ?? '', /plain text/);
    const refused = { url, title: '', kind: 'page', at: now, code: 'sensitive', level: 0, manual: false };
    assert.match(say({ recent: [refused] }).text ?? '', /keys and tokens/);
    assert.equal(say({ saved, recent: [refused] }).heading, 'Not saved', 'the latest attempt counts');
    assert.equal(say({ saved, recent: [{ ...refused, at: now - 400_000 }] }).heading, 'Saved');
  });
  test('refused because of a rule that isn’t known here, or no longer applies', () => {
    const recent = [{ url, title: '', kind: 'page', at: now - 5000, code: 'rule', level: 0, manual: false }];
    assert.match(say({ recent, server: { rulesAt: now - 600_000 } }).text ?? '', /rules exclude/, 'Nogon’s word is newer');
    assert.match(say({ recent, server: { rulesAt: now - 1000 } }).text ?? '', /in a moment/, 'the rules are newer');
  });
  test('saved, and changed since then', () => {
    const waiting = { count: 1, updates: 1, stored: 1, items: [item({ next: now + 480_000 })] };
    const saved = { [url]: { at: now - 120_000, hash: '', length: 0, level: 0, label: '' } };
    const view = say({ saved, status: status({ waiting }) });
    assert.deepEqual([view.heading, view.when, view.text, view.item], ['Saved', '2 min ago', 'What has changed since then follows in 8 min.', undefined]);
    assert.deepEqual(actions(view), ['save']);
    const away = say({ saved, status: status({ waiting, link: { state: 'down', code: 'refused' } }) });
    assert.deepEqual([away.heading, away.text], ['Saved', 'What has changed since then follows once Nogon is there again.']);
    assert.notEqual(say({ status: status({ waiting }) }).heading, 'Saved', 'nobody knows whether Nogon has it');
  });
  test('a page Madeleine can’t see is called that, once it has had a moment to be heard from', () => {
    const blind = say({ known: undefined, unheard: true });
    assert.deepEqual([blind.heading, blind.text, blind.actions], ['Not saved', 'Madeleine can’t read this page. If it was open before Madeleine was installed or updated, reload it.', []]);
    // It has a moment, and while it loads nothing is said.
    assert.equal(say({ known: undefined }).heading, 'Not saved yet');
    assert.equal(say({ known: undefined, unheard: true, loading: true }).text, 'It’s still loading.');
    // What is known about the tab, even about an earlier page there, is no reason to call it unreadable.
    assert.equal(say({ known: known({ url: 'https://x.org/earlier', key: 'https://x.org/earlier' }), unheard: true }).heading, 'Not saved yet');
  });
  test('a file that ends in .pdf can be asked for without a script in its page', () => {
    const reload = ' If it was open before Madeleine was installed or updated, reload it';
    // It is read once more when somebody asks for it. Nobody has seen that it is a PDF, so it isn’t called one.
    for (const file of ['https://x.org/Report.PDF?file=1&x=2', 'https://x.org/dir/letter.pdf']) {
      const view = say({ url: file, known: undefined, unheard: true });
      assert.equal(view.text, `Madeleine can’t read this page by itself.${reload}, or save it now.`, file);
      assert.deepEqual([view.heading, view.key, actions(view), view.actions[0].label], ['Not saved', file, ['save'], 'Save this page'], file);
    }
    for (const other of ['https://x.org/paper', 'https://x.org/pdf', 'https://x.org/a.pdf/page', 'https://x.org/paper?file=a.pdf']) {
      const view = say({ url: other, known: undefined, unheard: true });
      assert.deepEqual([view.heading, view.text, actions(view)], ['Not saved', `Madeleine can’t read this page.${reload}.`, []], other);
    }
    // While a page is being asked for, the answer is still out, and the button stays.
    for (const address of ['https://x.org/a', 'https://x.org/a.PDF?file=1']) {
      const view = say({ url: address, known: undefined, unheard: true, asked: true });
      assert.deepEqual([view.heading, view.text, actions(view)], ['Not saved yet', '', ['save']], address);
    }
  });
  test('a document of another kind is named', () => {
    const other = (/** @type {string | undefined} */ type) => say({ known: known({ kind: 'other', skip: 'kind', type }) }).text;
    const end = ' It saves web pages, PDFs and plain text.';
    assert.equal(other('image/png'), `Madeleine doesn’t save an image.${end}`);
    assert.equal(other('image/svg+xml'), `Madeleine doesn’t save a drawing.${end}`);
    assert.equal(other('video/webm'), `Madeleine doesn’t save a video.${end}`);
    assert.equal(other('audio/ogg; codecs=opus'), `Madeleine doesn’t save a sound recording.${end}`);
    assert.equal(other('application/json'), `Madeleine doesn’t save a JSON document.${end}`);
    assert.equal(other('application/rss+xml'), `Madeleine doesn’t save an XML document.${end}`);
    assert.equal(other('text/css'), `Madeleine doesn’t save a file of another kind.${end}`);
    assert.equal(other(undefined), `Madeleine doesn’t save a file of another kind.${end}`);
    const view = say({ known: known({ kind: 'other', skip: 'kind', type: 'image/png' }) });
    assert.deepEqual([view.heading, actions(view)], ['Not saved', []]);
  });
  test('in Reader Mode it is about the article under it', () => {
    const reader = `about:reader?url=${encodeURIComponent(url)}&colorScheme=light`;
    assert.equal(readerOf(reader), url);
    assert.equal(readerOf(`about:reader?url=${encodeURIComponent(`${url}?utm_source=letter#part`)}`), url, 'stored the way the page itself would be');
    for (const address of ['about:reader', 'about:reader?url=', 'about:reader?url=javascript%3Aalert(1)', 'about:reader?url=file%3A%2F%2F%2Fx', 'about:config', url]) assert.equal(readerOf(address), '', address);
    // The reader can’t hand anything over, so nothing is saved unless the page was saved before.
    const view = say({ url: reader, known: undefined });
    assert.deepEqual([view.heading, view.key, view.text, actions(view)], ['Not saved', url, 'Madeleine can’t save pages in Reader Mode. Open the normal page to have it saved.', ['normal']]);
    assert.equal(say({ url: reader, known: undefined, loading: true }).text, 'It’s still loading.');
    // What is saved, waiting or refused for the article is said as anywhere else, only nothing can be saved from here.
    const before = { [url]: { at: now - 300_000, hash: '', length: 0, level: 0, label: '' } };
    assert.deepEqual([say({ url: reader, known: undefined, saved: before }).heading, actions(say({ url: reader, known: undefined, saved: before }))], ['Saved', []]);
    const waiting = { count: 1, updates: 0, stored: 1, items: [item()] };
    assert.match(say({ url: reader, known: undefined, status: status({ waiting }) }).text ?? '', /Other pages go first\./);
    const failed = say({ url: reader, known: undefined, status: status({ failed: { count: 1, items: [item({ failed: true, code: 'too-large' })] } }) });
    assert.deepEqual([failed.heading, actions(failed)], ['Not saved', ['retry', 'discard']]);
    // Rules known from an earlier visit are no reason to offer "Save it anyway" here.
    const ruled = { url, title: '', kind: 'page', at: now, code: 'rule', level: 0, manual: false };
    assert.deepEqual(actions(say({ url: reader, known: undefined, recent: [ruled] })), ['rules']);
  });
  test('a local file is not a page of Firefox’s own', () => {
    assert.equal(say({ url: 'file:///Users/me/page.html', known: undefined }).text, 'Madeleine saves pages from the web, not files from this computer.');
    assert.equal(say({ url: 'about:preferences', known: undefined }).text, 'Firefox keeps extensions out of its own pages.');
  });
  test('left out for a reason', () => {
    assert.match(say({ known: known({ skip: 'error-page', status: 404 }) }).text ?? '', /\(404\)/);
    assert.deepEqual(actions(say({ known: known({ skip: 'rule' }) })), ['save', 'rules']);
    for (const skip of ['off', 'pdf-off', 'empty']) assert.equal(say({ known: known({ skip }) }).heading, 'Not saved', skip);
    assert.equal(say({ known: known({ skip: 'pdf-off', kind: 'pdf' }) }).actions[0].label, 'Save this PDF');
  });
});

describe('when the next version of a page may go', () => {
  const now = 1_700_000_000_000;
  const last = (/** @type {number} */ ago, length = 5000) => ({ hash: 'a', length, at: now - ago });
  const due = (/** @type {any} */ before, length = 5000, hash = 'b') => dueAt(before, { hash, length }, now);
  test('at once if Nogon has nothing, or hardly anything yet', () => {
    assert.equal(due(undefined), 0);
    assert.equal(due(last(1000, 40)), 0);
    assert.equal(due(last(1000, 3000)), 0);
  });
  test('not at all if nothing is new, unless it’s another visit', () => {
    assert.equal(due(last(1000), 5000, 'a'), null);
    assert.equal(due(last(3_599_000), 5000, 'a'), null);
    assert.equal(due(last(3_601_000), 5000, 'a'), 0);
  });
  test('a minute after the last one, or ten if hardly anything changed', () => {
    assert.equal(due(last(20_000), 5600), now + 40_000);
    assert.equal(due(last(20_000), 3000), now + 40_000);
    assert.equal(due(last(20_000), 5100), now + 580_000);
    assert.equal(due(last(20_000), 5000), now + 580_000);
    assert.equal(due(last(20_000, 400), 500), now + 40_000, 'on a short page that’s a lot');
    assert.equal(due(last(61_000), 5600), 0);
    assert.equal(due(last(601_000), 5100), 0);
  });
  test('a clock that was set back makes nothing wait for hours', () => {
    assert.equal(due(last(-7_200_000), 5600), now + 60_000);
  });
  test('that isn’t a failure', () => {
    /** @type {any} */
    const item = { tries: 0, next: now + 1 };
    assert.equal(isUpdate(item, now), true);
    assert.equal(isUpdate(item, now + 1), false);
    assert.equal(isUpdate({ ...item, tries: 1 }, now), false);
  });
});

describe('the address a page is stored under', () => {
  /** @type {(href: string, named?: string | null, stale?: boolean) => string} */
  const pageAddress = vm.runInNewContext(`${readFileSync(new URL('../../src/content/address.js', import.meta.url), 'utf8')}; pageAddress`, { URL });
  test('its own name for itself, on the same host only', () => {
    assert.equal(pageAddress('https://x.org/a?ref=1', '/a'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/a', 'https://evil.org/a'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/a', 'https://sub.x.org/a'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org:8443/a', 'https://x.org:9443/b'), 'https://x.org:8443/a');
    assert.equal(pageAddress('http://x.org/a?ref=1', 'https://x.org/a'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/a', 'https://user:pw@x.org/b'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/a', 'javascript:1'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/a', 'http://['), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/a', null), 'https://x.org/a');
  });
  test('not the front page for every page', () => {
    assert.equal(pageAddress('https://x.org/a', '/'), 'https://x.org/a');
    assert.equal(pageAddress('https://x.org/index.html', '/'), 'https://x.org/');
    assert.equal(pageAddress('https://x.org/?ref=1', '/'), 'https://x.org/');
  });
  test('not the name of the page before', () => {
    assert.equal(pageAddress('https://x.org/watch?v=2', '/watch?v=1', true), 'https://x.org/watch?v=2');
    assert.equal(pageAddress('https://x.org/b', '/a', true), 'https://x.org/b');
    assert.equal(pageAddress('https://x.org/a?tab=2', '/a', true), 'https://x.org/a');
  });
  test('a PDF, which has no say in it, goes by the same rules', () => {
    for (const href of ['https://x.org/a?utm_source=n&b=1&utm=2', 'https://x.org/a?utmost=1&b=%20', 'https://x.org/a?utm_medium=x', 'https://x.org/a?b=utm_x', 'https://x.org/a']) {
      assert.equal(storedUrl(href), pageAddress(href));
    }
  });
  test('a file is called what it is called, also with a stray percent sign', () => {
    assert.equal(fileName('https://x.org/a/Jahres%20bericht.pdf?x=1'), 'Jahres bericht.pdf');
    assert.equal(fileName('https://x.org/100%.pdf'), '100%.pdf');
    assert.equal(fileName('https://x.org/'), '');
  });
  test('without places in the page and tracking', () => {
    assert.equal(pageAddress('https://x.org/a?utm_source=n&b=1&utm=2#c'), 'https://x.org/a?b=1');
    assert.equal(pageAddress('https://x.org/a?utmost=1&b=%20'), 'https://x.org/a?utmost=1&b=%20');
    assert.equal(pageAddress('https://x.org/a?utm_medium=x'), 'https://x.org/a');
  });
});
