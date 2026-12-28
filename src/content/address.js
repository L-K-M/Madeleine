// The address a page is stored under. Pages may name it themselves, which keeps one article from being
// stored once per tracking link. That's believed only where it can be true.

/**
 * @param {string} href the address in the tab
 * @param {string | null | undefined} named what the page calls its own address
 * @param {boolean} stale whether the page moved on by itself while that name stayed the same
 * @returns {string}
 */
// eslint-disable-next-line no-unused-vars -- used by page.js, which Firefox loads right after this file
function pageAddress(href, named, stale) {
  const here = new URL(href);
  let url = here;
  try {
    const own = new URL(named || '', href);
    if (
      named && /^https?:$/.test(own.protocol) && own.hostname === here.hostname && own.port === here.port && !own.username && !own.password &&
      // Some websites name their front page on every page.
      !(own.pathname === '/' && !own.search && !/^\/(index\.\w+|default\.\w+)?$/i.test(here.pathname)) &&
      // And some forget to rename the page after loading the next one in place.
      !(stale && (own.pathname !== here.pathname || (own.search && own.search !== here.search)))
    ) url = own;
  } catch {}
  url.hash = '';
  // Nogon removes these as well.
  // (Page scripts in Firefox can't loop over `searchParams`.)
  if (/[?&]utm/.test(url.search)) url.search = url.search.slice(1).split('&').filter((part) => !/^utm(_[^=]*)?(=|$)/.test(part)).join('&');
  return url.href;
}
