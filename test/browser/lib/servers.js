// A website to visit and a Nogon that misbehaves on demand.

import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as ask } from 'node:http';
import { createSecureServer as createHttp2Server } from 'node:http2';
import { createServer as createSecureServer } from 'node:https';
import { connect, createServer as createRawServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort, sleep, track } from './webdriver.js';

/** @typedef {{ key: Buffer, cert: Buffer }} Certificate */

/** A certificate nobody vouches for. @param {string} host @returns {Certificate} */
export function certificate(host) {
  const folder = mkdtempSync(join(tmpdir(), 'certificate-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(folder, 'key'), '-out', join(folder, 'cert'), '-days', '2', '-subj', `/CN=${host}`, '-addext', `subjectAltName=${/^[\d.]+$/.test(host) ? 'IP' : 'DNS'}:${host}`], { stdio: 'ignore' });
    return { key: readFileSync(join(folder, 'key')), cert: readFileSync(join(folder, 'cert')) };
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** @param {import('node:net').Server} server @param {number} [port] */
const listen = async (server, port = 0) => {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return /** @type {import('node:net').AddressInfo} */ (server.address()).port;
};

/** @param {import('node:http').RequestListener} listener @param {number} [port] @param {Certificate} [tls] with it, over https */
export async function serve(listener, port = 0, tls) {
  const server = tls ? createSecureServer(tls, listener) : createServer(listener);
  const inside = await listen(server, tls ? 0 : port);
  const close = () => { server.closeAllConnections(); return new Promise((resolve) => server.close(resolve)); };
  if (!tls) return { port: inside, base: `http://127.0.0.1:${inside}/`, close };
  // Usual servers tell those who come without encryption. Node's own just hangs up.
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  const front = createRawServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {}).on('close', () => sockets.delete(socket)).once('data', (first) => {
      if (first[0] !== 0x16) return socket.end('HTTP/1.0 400 Bad Request\r\n\r\nClient sent an HTTP request to an HTTPS server.\n');
      const inner = connect(inside, '127.0.0.1', () => { inner.write(first); socket.pipe(inner).pipe(socket); });
      inner.on('error', () => socket.destroy());
      socket.on('close', () => inner.destroy());
    });
  });
  const outside = await listen(front, port);
  return { port: outside, base: `https://127.0.0.1:${outside}/`, close: async () => { for (const socket of sockets) socket.destroy(); await Promise.all([close(), new Promise((resolve) => front.close(resolve))]); } };
}

/** Passes everything on without encryption, the host included, and speaks HTTP/2 itself. `tailscale serve` does that. @param {number} to @param {Certificate} tls */
export async function secureProxy(to, tls) {
  const server = createHttp2Server({ ...tls, allowHTTP1: true }, (request, response) => {
    const { ':authority': host = request.headers.host, ...headers } = request.headers;
    const plain = (/** @type {object} */ from, /** @type {RegExp} */ without) => Object.fromEntries(Object.entries(from).filter(([name]) => !without.test(name)));
    const inner = ask({ host: '127.0.0.1', port: to, method: request.method, path: request.url, headers: { ...plain(headers, /^:/), host } }, (answer) => {
      response.writeHead(answer.statusCode ?? 502, plain(answer.headers, /^(connection|keep-alive|transfer-encoding)$/));
      answer.pipe(response);
    }).on('error', () => response.destroy());
    request.pipe(inner);
  });
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  const port = await listen(server);
  return { port, close: async () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

/**
 * A network of our own, by way of a SOCKS proxy: who answers at which name and port, also at ports like 80 that
 * tests may not use. Names that aren't in it don't exist, and their other ports are closed.
 */
export async function network() {
  /** The local port behind each `host:port`, or 'silent' for one that never answers. @type {Record<string, number | 'silent'>} */
  const places = {};
  /** Connections by the port they have at the server, and the `host:port` they were made to. @type {Map<number | undefined, { to: string, freeze(): void }>} */
  const ways = new Map();
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();
  const server = createRawServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const reply = (/** @type {number} */ code) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
    socket.on('error', () => {}).once('data', () => {
      socket.write(Buffer.from([5, 0]));
      socket.once('data', (asked) => {
        const host = asked[3] === 1 ? asked.subarray(4, 8).join('.') : asked.subarray(5, 5 + asked[4]).toString();
        const to = `${host}:${asked.readUInt16BE(asked.length - 2)}`;
        const place = places[to];
        if (place === 'silent') return;
        if (!place) return socket.end(reply(Object.keys(places).some((known) => known.startsWith(`${host}:`)) ? 5 : 4));
        const inner = connect(place, '127.0.0.1', () => {
          ways.set(inner.localPort, { to, freeze: () => { socket.unpipe(inner); inner.unpipe(socket); socket.resume(); } });
          socket.write(reply(0));
          socket.pipe(inner).pipe(socket);
        });
        inner.on('error', () => socket.destroy());
        socket.on('close', () => inner.destroy());
      });
    });
  });
  const port = await listen(server);
  return {
    places,
    /**
     * Goes to another network, or changes this one. Connections that it doesn't have any more aren't closed, they just
     * fall silent, as they do when a computer leaves.
     * @param {Record<string, number | 'silent' | undefined>} changes
     */
    move: (changes) => {
      for (const [place, who] of Object.entries(changes)) {
        if (who === undefined) delete places[place];
        else places[place] = who;
        for (const way of ways.values()) if (way.to === place) way.freeze();
      }
    },
    /** Which `host:port` something came by. @param {{ port?: number }} received */
    way: ({ port: from }) => ways.get(from)?.to,
    /** For Firefox. It goes straight to local addresses all the same. */
    prefs: { 'network.proxy.type': 1, 'network.proxy.socks': '127.0.0.1', 'network.proxy.socks_port': port, 'network.proxy.socks_version': 5, 'network.proxy.socks_remote_dns': true, 'network.proxy.socks5_remote_dns': true },
    close: async () => { server.close(); for (const socket of sockets) socket.destroy(); },
  };
}

/** @param {string} title @param {string} body @param {string} [head] */
const html = (title, body, head = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
const LOREM = 'The quick brown fox jumps over the lazy dog while the archive quietly grows. ';
const SHOW = `const show = (text, address) => { document.querySelector('main').innerHTML = '<p>' + text + '</p>'; setTimeout(() => { document.querySelector('link').href = address; }, 2500); };`;

/** A PDF with one line of text. @param {string} text */
export function pdf(text) {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const at = objects.map((object, i) => { const start = out.length; out += `${i + 1} 0 obj${object}endobj\n`; return start; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${at.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out);
}

/** The website. Every path is a page of its own; some are special. */
export async function website() {
  /** @type {Record<string, (url: URL) => string | [number, Record<string, string>, string | Buffer]>} */
  const special = {
    '/missing': () => [404, { 'content-type': 'text/html' }, html('Gone', '<p>This page is gone.</p>')],
    '/big': (url) => {
      const mb = Number(url.searchParams.get('mb') ?? 5);
      return html('Big', `<p>${LOREM}</p>${`<p>${LOREM.repeat(12)}</p>`.repeat(Math.ceil((mb * 1e6) / (LOREM.length * 12 + 7)))}`);
    },
    '/pictures': (url) => html('Pictures', `<p>Words between pictures.</p>${`<svg><path d="${'M1 1L2 2'.repeat(1200)}"/></svg>`.repeat(Number(url.searchParams.get('n') ?? 150))}`),
    '/heavy': () => html('Heavy', `<!-- a remark --><h1>Heavy page</h1><p>Visible words.</p><img alt="inlined" src="data:image/png;base64,${'A'.repeat(9000)}"><script>const secret = "ghp_${'a'.repeat(36)}"; ${'/* code */'.repeat(5000)}</script><noscript>Turn on scripts</noscript><template><p>Never shown</p></template>`,
      `<style>${'.a{color:red}'.repeat(3000)}</style><script type="application/ld+json">{"@context":"https://schema.org","@type":"Article","headline":"Structured"}</script><link rel="preload" href="/x.js" as="script">`),
    '/parts': () => html('Parts', `<my-card><span slot="name">Ada Lovelace</span> wrote the first program.</my-card>
      <script>customElements.define('my-card', class extends HTMLElement { constructor() { super(); const s = this.attachShadow({ mode: 'closed' }); s.innerHTML = '<h2>Card of <slot name="name"></slot></h2><p>Inside the card.</p><slot></slot><my-foot></my-foot>'; } });
      customElements.define('my-foot', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<p>Deep inside.</p>'; } });</script>`),
    // Things that Firefox itself builds in the same way as web components.
    '/widgets': () => html('Widgets', `<svg width="0" height="0"><symbol id="sign"><path d="M1 1L2 2"/></symbol></svg>
      <p>Text beside <svg width="9" height="9"><use href="#sign"/></svg> an icon.</p><video controls src="/nothing.mp4"></video><audio controls src="/nothing.mp3"></audio>
      <input type="date"><input type="number"><details><summary>More</summary><p>Folded text.</p></details><select><option>A choice</option></select><marquee>Moving text.</marquee><p>The end of it.</p>`),
    '/named': () => html('Named', '<p>An article with a tracking link.</p>', '<link rel="canonical" href="/articles/one">'),
    '/app': () => html('App: start', '<main><p>Start of the app.</p></main>', '<link rel="canonical" href="/app">') + `<a href="/app/linked" onclick="event.preventDefault(); move('linked')">Next</a><script>window.move = (name) => { history.pushState(null, '', '/app/' + name); document.querySelector('main').innerHTML = '<p>Loading…</p>'; setTimeout(() => { document.title = 'App: ' + name; document.querySelector('main').innerHTML = '<p>Content of ' + name + '.</p>'; }, 300); };</script>`,
    '/nested': () => html('Nested', `<p>Outside.</p><my-app></my-app>`) + `<script>
      customElements.define('my-app', class extends HTMLElement { constructor() { super(); this.inside = this.attachShadow({ mode: 'closed' }); this.inside.innerHTML = '<p id="t">Loading…</p>'; window.change = (text) => { this.inside.getElementById('t').textContent = text; }; } });</script>`,
    // An element that only becomes a component later. Nothing in the page changes by that.
    '/upgraded': () => html('Upgraded', '<p>Outside.</p><late-part></late-part>') + `<script>window.upgrade = () => customElements.define('late-part', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: 'open' }).innerHTML = '<p>Inside at last. ${LOREM.repeat(6)}</p>'; } });</script>`,
    '/live': () => html('Live', '<p id="t">First version.</p>', '<link rel="icon" href="/icons/crimson.svg">') + '<script>window.change = (text) => { document.getElementById("t").textContent = text; };</script>',
    '/late': () => html('Late', '<main>Loading…</main>') + `<script>setTimeout(() => { document.querySelector('main').innerHTML = '<h1>The article</h1><p>${LOREM.repeat(6)}</p>'; }, 2500);</script>`,
    '/clock': () => html('Clock', `<p>${LOREM.repeat(6)}</p><p id="c">0</p>`) + '<script>setInterval(() => { document.getElementById("c").textContent = new Date().toLocaleTimeString(); }, 300);</script>',
    '/plain.txt': () => [200, { 'content-type': 'text/plain' }, 'Just text, no markup.'],
    '/paper': () => [200, { 'content-type': 'application/pdf' }, pdf('Hello from a PDF')],
    // A PDF behind an address in upper case, with something else asked for there.
    '/report.PDF': () => [200, { 'content-type': 'application/pdf' }, pdf('Signed and sealed')],
    // A document of another kind: shown by Firefox, but nothing a page is made of.
    '/picture.png': () => [200, { 'content-type': 'image/png' }, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')],
    '/thick': () => [200, { 'content-type': 'application/pdf', 'transfer-encoding': 'chunked' }, Buffer.concat([pdf('A thick one'), Buffer.alloc(4_000_000, '%')])],
    '/results': (url) => html('Results', `<a id="r" href="http://localhost:${port}/found"><h3>The found page</h3></a> ${url.search}`),
    '/filling': () => html('Filling', '<main>Loading…</main><img src="/afterwards">') + `<script>setTimeout(() => { document.querySelector('main').innerHTML = '<p>The whole story. ${LOREM.repeat(6)}</p>'; }, 1500);</script>`,
    '/list': (url) => html('List', `<p>${LOREM.repeat(6)}</p>`, '<link rel="canonical" href="/list">') + '<script>let n = 0; setInterval(() => history.replaceState(null, "", "/list?n=" + ++n), 700);</script>',
    // Counts in its address and has no fixed one.
    '/counting': () => html('Counting', `<p>${LOREM.repeat(6)}</p>`) + '<script>let n = 0; setInterval(() => history.replaceState(null, "", "/counting?n=" + ++n), 700);</script>',
    // These load the next one in place and take a while to say what it's called.
    '/shop': () => html('Shop', '<main><p>First page of the shop.</p></main><button>Next</button>', '<link rel="canonical" href="/shop">') + `<script>${SHOW}
      document.querySelector('button').onclick = () => { history.pushState(null, '', '/shop?p=2'); show('Second page of the shop.', '/shop?p=2'); };</script>`,
    '/aisle/1': () => html('Aisle', '<main><p>First aisle.</p></main><button>Next</button>', '<link rel="canonical" href="/aisle/1">') + `<script>${SHOW}
      document.querySelector('button').onclick = () => { history.pushState(null, '', '/aisle/2'); show('Second aisle.', '/aisle/2'); };
      addEventListener('popstate', () => show('First aisle.', '/aisle/1'));</script>`,
    // Removes from its address what a newsletter put there.
    '/tidy': () => html('Tidy', `<p>${LOREM.repeat(6)}</p>`) + '<script>setTimeout(() => history.replaceState(null, "", "/tidy"), 300);</script>',
    '/slow': () => html('Slow', '<p>Text that arrives at once.</p><img src="/never">'),
  };
  const { port, base, close } = await serve(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://x');
    if (url.pathname === '/never') return;
    // Any page can take its time.
    await sleep(Number(url.searchParams.get('wait') ?? 0));
    if (url.pathname === '/afterwards') return void setTimeout(() => response.writeHead(404).end(), 3000);
    if (url.pathname === '/trickle') {
      response.writeHead(200, { 'content-type': 'text/html' }).write('<!doctype html><title>Trickle</title><p>First half,');
      return void setTimeout(() => response.end(' second half.</p>'), Number(url.searchParams.get('ms') ?? 2500));
    }
    const colour = url.pathname === '/favicon.ico' ? 'teal' : /^\/icons\/(\w+)\.svg$/.exec(url.pathname)?.[1];
    if (colour) return response.writeHead(200, { 'content-type': 'image/svg+xml' }).end(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="${colour}"/></svg>`);
    if (url.pathname === '/long.pdf') {
      // Quick for Firefox's viewer, slow for whoever reads it once more.
      const paper = pdf('A long one');
      response.writeHead(200, { 'content-type': 'application/pdf', 'cache-control': 'no-store' }).write(paper.subarray(0, 100));
      return void setTimeout(() => response.end(paper.subarray(100)), request.headers['sec-fetch-dest'] === 'document' ? 0 : 2500);
    }
    const answer = special[url.pathname]?.(url) ?? html(`Page ${url.pathname.slice(1)}`, `<article><h1>Page ${url.pathname.slice(1)}</h1><p>${LOREM.repeat(5)}</p><p>Unique text of ${url.pathname.slice(1)}${url.search}.</p></article>`);
    const [status, headers, body] = Array.isArray(answer) ? answer : [200, { 'content-type': 'text/html; charset=utf-8' }, answer];
    response.writeHead(status, headers).end(body);
  });
  return { base, close };
}

/**
 * @typedef {object} Received
 * @property {number} at
 * @property {string} path
 * @property {any} body
 * @property {import('node:http').IncomingHttpHeaders} headers
 * @property {number} [port] what it came from
 */

/** A Nogon that takes everything until told otherwise. @param {{ port?: number, token?: string, limit?: number, tls?: Certificate }} [options] */
export async function fakeNogon({ port = 0, token = '', limit = 40 * 1024 * 1024, tls } = {}) {
  const nogon = {
    base: '', port: 0, token, limit,
    /** What was stored. @type {Received[]} */
    stored: [],
    /** Every attempt to store something, successful or not. @type {Received[]} */
    attempts: [],
    /** Questions besides that. @type {string[]} */
    asked: [],
    /** The hosts it was asked for in vain. @type {string[]} */
    refused: [],
    /** What came along with them. @type {import('node:http').IncomingHttpHeaders[]} */
    askedWith: [],
    /** The only host it goes by, like Nogon since version 0.23. Without one it doesn't mind. */
    host: '',
    rules: { allow: /** @type {string[]} */ ([]), skip: /** @type {string[]} */ ([]), priority: [], versioning: [], aliases: {} },
    /**
     * What happens to things sent here: nothing special, or
     * - a number: this status
     * - 'hang': no answer, ever
     * - 'reset': the connection is cut before an answer
     * - 'cut': the connection is cut during the upload
     * - 'slow': the upload is read at `rate` KB a second
     * - 'late': the answer takes `delay` ms
     * - an address: it's sent on there
     * A function decides for each, and may take its time.
     * @type {number | 'hang' | 'reset' | 'cut' | 'slow' | 'late' | ((page: Received) => any) | undefined}
     */
    mood: undefined,
    delay: 0,
    rate: 500,
    /** Whether the question if the server is there gets an answer. */
    alive: true,
    /** What someone in front of it answers instead, or where it sends everyone. @type {number | string} */
    gate: 0,
    /** How long it thinks about questions, in ms. */
    wait: 0,
    /** Whether its answers to questions break off in the middle. */
    torn: false,
    urls: () => nogon.stored.map((r) => r.body.url ?? r.body.document?.url),
    /** The label a page has. Sent without one, it keeps the one it had. @param {string} url @returns {string | undefined} */
    label: (url) => nogon.stored.filter((r) => (r.body.url ?? r.body.document?.url) === url).reduce((label, r) => (r.body.document ?? r.body).label ?? label, undefined),
    close: async () => {},
    /** Goes away and comes back at the same address. */
    stop: async () => {},
    start: async () => {},
  };
  /** @type {import('node:http').RequestListener} */
  const listener = async (request, response) => {
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    const json = (/** @type {unknown} */ body, status = 200) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const allowed = !nogon.token || request.headers['x-access-token'] === nogon.token;
    if (nogon.host && request.headers.host?.replace(/:\d+$/, '') !== nogon.host) {
      nogon.refused.push(request.headers.host ?? '');
      request.resume();
      return response.writeHead(403).end();
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      nogon.asked.push(path);
      nogon.askedWith.push(request.headers);
      if (!nogon.alive) return;
      if (nogon.wait) await sleep(nogon.wait);
      if (nogon.torn) return void response.writeHead(200, { 'content-type': 'application/json', 'content-length': 1000 }).write('{', () => setTimeout(() => request.socket.destroy(), 20));
      if (typeof nogon.gate === 'string') return response.writeHead(302, { location: nogon.gate + path.slice(1) }).end();
      if (nogon.gate) return response.writeHead(nogon.gate, { 'content-type': 'text/html' }).end(html('Sign in', '<p>Who are you?</p>'));
      if (path === '/api/config') return json({ version: 'test', authMode: nogon.token ? 'token' : 'none', authenticated: allowed, canWrite: allowed, baseUrl: nogon.host ? `http://${nogon.host}:4433` : nogon.base, basePath: '', historyEnabled: true, maxBatchBodyBytes: nogon.limit });
      if (path === '/api/rules' && allowed) return json(nogon.rules);
      if (path === '/api/document' && allowed) return response.writeHead(nogon.urls().includes(new URL(request.url ?? '', 'http://x').searchParams.get('url')) ? 200 : 404).end();
      if (path === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end(html('Nogon', '<p>Search your pages</p>'));
      return response.writeHead(allowed ? 404 : 403).end();
    }
    const mood = typeof nogon.mood === 'function' ? undefined : nogon.mood;
    /** @type {Buffer[]} */
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of request) {
        chunks.push(chunk);
        size += chunk.length;
        if (mood === 'cut' && size > 100_000) return request.destroy();
        if (mood === 'slow') await sleep(chunk.length / nogon.rate);
      }
    } catch {
      return;
    }
    const raw = Buffer.concat(chunks).toString();
    if (path === '/api/rules' && allowed) {
      const form = new URLSearchParams(raw);
      if (form.has('skip')) nogon.rules.skip = (form.get('skip') ?? '').split(/\s+/).filter(Boolean);
      return response.writeHead(200).end();
    }
    const received = { at: Date.now(), path, body: JSON.parse(raw), headers: request.headers, port: request.socket.remotePort };
    nogon.attempts.push(received);
    if (!allowed) return response.writeHead(403).end('forbidden');
    if (size > nogon.limit) return json({ error: 'request body too large', code: 'request_too_large', limit_bytes: nogon.limit }, 413);
    const doing = typeof nogon.mood === 'function' ? await nogon.mood(received) : mood;
    if (doing === 'hang') return;
    if (doing === 'reset') return request.socket.destroy();
    if (/^http/.test(doing)) return response.writeHead(307, { location: doing }).end();
    if (doing === 'late') {
      await sleep(nogon.delay);
      // Nogon drops a page when whoever sent it has gone.
      if (request.socket.destroyed) return;
    }
    if (typeof doing === 'number') return response.writeHead(doing, { 'content-type': 'text/plain' }).end(doing === 503 ? 'server is reloading' : 'something went wrong');
    if (path === '/api/label' && !nogon.urls().includes(received.body.url)) return response.writeHead(404).end('document not found');
    nogon.stored.push(received);
    response.writeHead(path === '/api/history' || path === '/api/label' ? 200 : 201).end();
  };
  let running = await serve(listener, port, tls);
  nogon.base = running.base;
  nogon.port = running.port;
  nogon.close = nogon.stop = () => running.close().then(() => {});
  nogon.start = async () => { running = await serve(listener, nogon.port, tls); };
  return nogon;
}

/**
 * Nogon itself, with an empty archive of its own. Needs its program in NOGON.
 * @param {{ token?: string, limit?: number, name?: string }} [options] `name` is the `host:port` in its configuration, if it goes by another one than where it listens
 */
export async function realNogon({ token = '', limit = 40, name } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'nogon-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}/`;
  writeFileSync(join(folder, 'config.yml'), JSON.stringify({
    app: { directory: join(folder, 'data'), access_token: token },
    server: { address: `127.0.0.1:${port}`, base_url: `http://${name ?? `127.0.0.1:${port}`}`, max_batch_body_size: limit },
  }));
  const run = () => track(spawn(process.env.NOGON ?? '', ['listen', '--config', join(folder, 'config.yml')], { stdio: 'ignore', cwd: folder }));
  let child = run();
  /** @param {string} path */
  const ask = (path) => fetch(base + path, { headers: { 'X-Access-Token': token }, signal: AbortSignal.timeout(5000) });
  const ready = async () => {
    for (let i = 0; i < 200; i++) {
      if (await ask('health').then((r) => r.ok, () => false)) return;
      await sleep(100);
    }
    throw new Error('Nogon did not start');
  };
  await ready();
  const stop = async () => {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
  };
  return {
    base, port,
    /** What Nogon has for an address. @param {string} url @returns {Promise<any>} */
    document: async (url) => {
      const response = await ask(`api/document?url=${encodeURIComponent(url)}`);
      return response.ok ? response.json() : undefined;
    },
    rules: async () => (await ask('api/rules')).json(),
    /** @param {string} query @returns {Promise<any>} */
    search: async (query) => (await ask(`search?format=json&q=${encodeURIComponent(query)}`)).text(),
    stop,
    start: async () => { child = run(); await ready(); },
    close: async () => { await stop(); rmSync(folder, { recursive: true, force: true }); },
  };
}
