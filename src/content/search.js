// Runs on the result pages of search engines. Tells the background which result was opened for which
// search, so that Nogon can put it first when the same is searched there.

(() => {
  /** Links that lead to a result by way of the search engine, and where they carry its address. */
  const DETOURS = ['uddg', 'url', 'q'];
  /** The part of a host that belongs to one owner, near enough for the few engines here. @param {string} host */
  const owner = (host) => host.split('.').slice(-2).join('.');

  /** @param {string} href @returns {URL | null} */
  function target(href) {
    try {
      const url = new URL(href, location.href);
      if (owner(url.hostname) !== owner(location.hostname)) return /^https?:$/.test(url.protocol) ? url : null;
      for (const name of DETOURS) {
        const inside = url.pathname !== location.pathname && url.searchParams.get(name);
        if (inside && /^https?:\/\//.test(inside)) return new URL(inside);
      }
    } catch {}
    return null;
  }

  /** @param {MouseEvent} event */
  function remember(event) {
    if (event.type === 'auxclick' && event.button !== 1) return;
    const link = /** @type {HTMLAnchorElement | undefined} */ (event.composedPath().find((node) => node instanceof HTMLAnchorElement && node.href));
    const query = new URLSearchParams(location.search).get('q')?.trim();
    const url = link && target(link.href);
    if (!link || !query || !url || owner(url.hostname) === owner(location.hostname) || /(^|\.)googleadservices\.com$/.test(url.hostname)) return;
    const title = (link.querySelector('h1, h2, h3, h4, [role="heading"]') ?? link).textContent?.replace(/\s+/g, ' ').trim() ?? '';
    try {
      browser.runtime.sendMessage({ type: 'search', query, url: url.href, title }).catch(() => {});
    } catch {
      // The extension was updated or removed while this page stayed open.
    }
  }

  addEventListener('click', remember, true);
  addEventListener('auxclick', remember, true);
})();
