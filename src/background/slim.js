// Makes a page smaller without losing anything Nogon reads. Scripts, styles and inlined pictures are often
// most of a page. Nogon never looks at them, but they'd have to be uploaded, stored and scanned, and a key
// in some script would make its filter for secrets refuse the whole page.

const CODE = [
  'script:not([type="application/ld+json" i], [type="application/json" i])', 'style', 'template',
  ...['stylesheet', 'preload', 'prefetch', 'modulepreload', 'preconnect', 'dns-prefetch'].map((rel) => `link[rel~="${rel}" i]`),
].join();
/** What can go when a page is still too large. */
const PICTURES = 'img, picture, svg, video, audio, canvas, iframe, object, embed, noscript, script[type="application/json" i]';
/** Pictures written into the page itself. Small ones are icons and stay. */
const INLINED = ['src', 'srcset', 'href', 'poster', 'data', 'style'];
const MAX_INLINED = 4096;
/** Icons are stored with every page. Bigger ones aren't worth it. */
const MAX_ICON = 100_000;
const MAX_TEXT = 4_000_000;

/** Elements that don't end a line. */
const INLINE = new Set('a abbr acronym b bdi bdo big cite code data del dfn em font i ins kbd label mark meter nobr output progress q rp rt ruby s samp slot small span strike strong sub sup time tt u var wbr'.split(' '));
const UNSEEN = new Set(['script', 'style', 'template', 'noscript', 'head']);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
/** @param {string} html */
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
/** @param {Document} doc */
const serialize = (doc) => `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;

/**
 * Puts the content of web components where it's seen. It arrives in templates, which nobody would look into.
 * @param {Document | DocumentFragment} root
 */
function unfold(root) {
  for (const template of /** @type {NodeListOf<HTMLTemplateElement>} */ (root.querySelectorAll('template[shadowrootmode]'))) {
    const host = template.parentNode;
    // Within a drawing it's just an element with that name.
    if (!host || !template.content) continue;
    const inside = template.content;
    unfold(inside);
    template.remove();
    const outside = [...host.childNodes];
    for (const slot of inside.querySelectorAll('slot')) {
      const name = slot.getAttribute('name') ?? '';
      const filling = outside.filter((node) => (node instanceof Element ? node.getAttribute('slot') ?? '' : '') === name && node.parentNode === host);
      slot.replaceWith(...(filling.length ? filling : slot.childNodes));
    }
    host.append(inside);
  }
}

/** The text of a page, one line per block. @param {Node | null} root */
function readable(root) {
  let text = '';
  const walk = (/** @type {Node} */ node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) text += child.nodeValue;
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const name = /** @type {Element} */ (child).localName;
        if (UNSEEN.has(name)) continue;
        const block = !INLINE.has(name);
        if (block) text += '\n';
        walk(child);
        if (block) text += '\n';
      }
    }
  };
  if (root) walk(root);
  return text.replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, '\n').trim();
}

/**
 * @param {string} html
 * @returns {{ html: string, text: string }}
 */
export function slim(html) {
  const doc = parse(html);
  unfold(doc);
  for (const element of doc.querySelectorAll(CODE)) element.remove();
  const comments = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
  const found = [];
  while (comments.nextNode()) found.push(/** @type {Comment} */ (comments.currentNode));
  for (const comment of found) comment.remove();
  for (const name of INLINED) {
    for (const element of doc.querySelectorAll(`[${name}*="data:"]`)) {
      if ((element.getAttribute(name)?.length ?? 0) > MAX_INLINED) element.removeAttribute(name);
    }
  }
  return { html: serialize(doc), text: readable(doc.body) };
}

/**
 * The part of a request that's stored: everything but the title and the like, which may still change.
 * @param {{ html: string, icon?: string }} page
 */
export const pack = ({ html, icon }) => encoder.encode(JSON.stringify({ html, ...(icon?.startsWith('data:image/') && icon.length < MAX_ICON && { favicon: icon }) }));

/**
 * The next smaller version of a stored page.
 * @param {Uint8Array<ArrayBuffer>} content
 * @param {1 | 2} level 1 without pictures, 2 text only
 * @returns {Uint8Array<ArrayBuffer> | null}
 */
export function shrink(content, level) {
  const { html, favicon } = JSON.parse(decoder.decode(content));
  if (!html) return null;
  const doc = parse(html);
  if (level === 2) return encoder.encode(JSON.stringify({ text: readable(doc.body).slice(0, MAX_TEXT), favicon }));
  for (const element of doc.querySelectorAll(PICTURES)) element.remove();
  for (const element of doc.querySelectorAll('*')) {
    for (const { name } of [...element.attributes]) if (name === 'style' || name === 'srcset' || name.startsWith('data-') || name.startsWith('on')) element.removeAttribute(name);
  }
  return encoder.encode(JSON.stringify({ html: serialize(doc), favicon }));
}

/** Tells whether content changed. @param {string | BufferSource} data */
export async function fingerprint(data) {
  const hash = await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data);
  return new Uint8Array(hash, 0, 12).toBase64();
}
