// Runs in every page. Decides when there's something worth saving and hands it to the background, which
// decides whether and how. It does no work while the page is loading, and none in tabs nobody looks at.

(() => {
  const SECOND = 1000;
  /** A page that never finishes loading is taken after this time. */
  const PATIENCE = 5 * SECOND;
  /** When to look again whether the page changed, counted from the first time it was saved. */
  const LATER = [5, 20, 60, 180, 600].map((s) => s * SECOND);
  /** Time between two looks after that. */
  const REGULARLY = 1800 * SECOND;
  /** Shortest time between two of them. */
  const LEAST = 4 * SECOND;
  /** Pages that load others in place take a moment to do so, and some change their address all the time. */
  const MOVING = 4 * SECOND;
  /** A click can take this long to lead to another page. */
  const FOLLOWS = 5 * SECOND;
  /** How often a click on something else than a link hands the page over, at most. */
  const SPARING = 60 * SECOND;
  /** How often the background gets a sign of life. Firefox stops it after 30 seconds without one. */
  const SIGN = 10 * SECOND;
  /**
   * What a page can turn into a web component, besides names of its own. Firefox builds things in the same way, for
   * example the buttons of a video and what `<use>` draws. Those aren't part of the page.
   */
  const HOSTS = new Set('article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span'.split(' '));

  if (!document.documentElement) return;
  if (!['text/html', 'application/xhtml+xml', 'text/plain'].includes(document.contentType)) {
    // Nothing is read from a document of another kind, such as an image on its own. The popup should still be able to say why
    // nothing is saved.
    const status = /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType('navigation')[0])?.responseStatus || 200;
    void browser.runtime.sendMessage({ type: 'open', url: location.href, key: pageAddress(location.href, null, false), title: document.title.trim().slice(0, 1000), status, other: document.contentType }).catch(() => undefined);
    return;
  }

  const named = () => document.querySelector('link[rel~="canonical" i][href]')?.getAttribute('href');
  const namedAtFirst = named();
  const status = /** @type {PerformanceNavigationTiming | undefined} */ (performance.getEntriesByType('navigation')[0])?.responseStatus || 200;
  const address = () => location.href.replace(/#.*$/, '');

  let loaded = document.readyState === 'complete';
  /** Whether the address has changed without the page being loaded again. */
  let moved = false;
  /** When the user last clicked on something, or went back or forward. */
  let acted = -Infinity;
  /** The icon Firefox showed for the page. Nobody can look it up any more when the tab is being closed. @type {string | undefined} */
  let icon;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let signs;

  /** The address the page is stored under. */
  const key = () => pageAddress(location.href, named(), moved && named() === namedAtFirst);
  const about = () => ({
    url: location.href,
    key: key(),
    title: document.title.trim().slice(0, 1000),
    status: view.inPlace ? 200 : status,
  });

  /** What's known about the page at the current address. */
  let view = begin();

  function begin() {
    return {
      address: address(),
      key: key(),
      /** Whether another page was here before and loaded this one itself, and when it has had enough time for that. */
      inPlace: moved,
      ready: moved ? performance.now() + MOVING : 0,
      /** Whether the background wants it saved. Unknown until it answers. @type {boolean | undefined} */
      wanted: undefined,
      /** Whether the user asked for it before it was complete, and it still isn't. */
      early: false,
      /** How long it has to be on screen. */
      delay: 0,
      /** Time on screen: earlier, and since when now. */
      watched: 0,
      shown: document.hidden ? 0 : performance.now(),
      firstTaken: 0,
      lastTaken: 0,
      times: 0,
      changed: true,
      /** How many web components it had when it was last handed over. */
      components: 0,
    };
  }

  /** @param {any} message @returns {Promise<any>} */
  const send = async (message) => {
    try {
      return await browser.runtime.sendMessage(message);
    } catch {
      // The extension was updated or removed while this page stayed open.
    }
  };

  /** There's something new on the page. */
  function changed() {
    view.changed = true;
    guard();
    plan();
  }

  // Noticing a change must cost nothing, so this looks away after the first one until the next save.
  const observer = new MutationObserver(() => {
    observer.disconnect();
    changed();
  });

  /** Names of elements that may become web components later. When they do, that isn't a change to see. @type {Set<string>} */
  const undefinedYet = new Set();
  /** @param {string} name */
  function expect(name) {
    if (undefinedYet.has(name)) return;
    undefinedYet.add(name);
    void customElements.whenDefined(name).then(changed);
  }

  /** How long the page has been on screen. */
  const seen = () => view.watched + (document.hidden ? 0 : performance.now() - view.shown);

  /** Whether there's something new. Nobody says so when an ordinary element gets insides like those of a component. */
  const isNew = () => view.changed || shadowRoots().length !== view.components;

  /** Asks the background whether this page is to be saved. */
  async function ask() {
    const current = view;
    const answer = await send({ type: 'open', ...about() });
    if (view !== current || !answer) return;
    view.wanted = answer.save;
    view.delay = answer.delay * SECOND;
    guard();
    plan();
  }

  /** Sets the time for the next look at the page. */
  function plan() {
    clearTimeout(timer);
    if (!view.wanted || document.hidden) return;
    if (!view.times) {
      if (loaded) timer = setTimeout(take, Math.max(0, view.delay - seen(), view.ready - performance.now()));
      return;
    }
    if (!view.changed) return;
    const now = performance.now();
    const next = LATER.map((after) => view.firstTaken + after).find((at) => at > view.lastTaken + LEAST && at > now - 10 * SECOND) ?? view.lastTaken + REGULARLY;
    // After hours out of sight it is overdue. It still has to be looked at for as long as a new one.
    timer = setTimeout(take, Math.max(0, next - now, view.shown + view.delay - now));
  }

  /**
   * Hands the page over.
   * @param {boolean} [asked] by the user
   * @param {boolean} [leaving] whether this may be the last of it
   */
  async function take(asked = false, leaving = false) {
    // What's on screen may still belong to the last address.
    if (movedOn()) return;
    clearTimeout(timer);
    const current = view;
    const now = performance.now();
    view.firstTaken ||= now;
    view.lastTaken = now;
    view.times++;
    view.changed = false;
    guard();
    const components = shadowRoots();
    view.components = components.length;
    observer.disconnect();
    // Changes within a component don't show from outside.
    for (const root of [document, ...components]) observer.observe(root, { childList: true, characterData: true, subtree: true });
    // Without an answer yet, nobody here knows how long is long enough.
    const watched = view.wanted === undefined ? seen() : undefined;
    const page = about();
    view.key = page.key;
    const answer = await send({ type: 'page', ...page, html: html(components), icon, asked: asked === true, watched, leaving });
    icon = answer?.icon ?? icon;
    if (watched !== undefined && !answer?.kept) {
      Object.assign(current, { firstTaken: 0, times: 0, changed: true });
      // It may be on screen again by now.
      guard();
      plan();
    }
    // Without an answer something went wrong there. Whoever asked for the page shouldn't think that nobody listens here.
    return answer ?? { kept: false };
  }

  /**
   * Looks whether the address has changed since the last time. Many pages do that by themselves: they tidy it up, add
   * something to it, or count in it while they are scrolled. If they are stored under the same one as before, or not at
   * all yet, everything goes on. After a click it may be another page all the same, because some websites take a moment
   * to change what a page calls itself.
   * @returns {boolean} whether this is another page now
   */
  function movedOn() {
    if (address() === view.address) return false;
    moved = true;
    const next = begin();
    const same = next.key === view.key;
    const alone = performance.now() - acted > FOLLOWS;
    const goesOn = alone && (same || (!view.times && new URL(view.address).pathname === location.pathname));
    if (goesOn) Object.assign(view, { address: next.address, key: next.key });
    else {
      clearTimeout(timer);
      // It was on screen before that click, too.
      if (same && !view.times) Object.assign(next, { watched: view.watched, shown: view.shown });
      view = next;
      guard();
    }
    void ask();
    return !goesOn;
  }

  /** What came since the user asked for an incomplete page belongs to it, even if pages aren't saved by themselves. */
  function complete(leaving = false) {
    if (view.early && view.changed) void take(true, leaving);
  }

  /**
   * The page may be gone in a moment. However often it was saved, its last state counts. Handing it over takes a few
   * milliseconds, and the background knows if there's nothing new, or what to do if it hasn't answered yet.
   */
  function leave() {
    complete(true);
    const due = view.wanted && view.times ? isNew() : seen() >= view.delay && performance.now() >= view.ready;
    if (view.wanted !== false && due) void take(false, true);
  }

  /**
   * The tab may be closed or Firefox may quit any moment. Firefox waits for a page then, but only if it listens for
   * that, and it doesn't wait for a background that has to be started first. Being ready for that costs a little, so
   * it's done only while there's something to hand over.
   */
  function guard() {
    const needed = view.changed && !document.hidden && (view.wanted !== false || view.early);
    if (needed === !!signs) return;
    clearInterval(signs);
    signs = undefined;
    if (!needed) return removeEventListener('beforeunload', leave);
    addEventListener('beforeunload', leave);
    const sign = () => void send({ type: 'awake' });
    signs = setInterval(sign, SIGN);
    sign();
  }

  /** The insides of the page's web components, also of those within others. */
  function shadowRoots() {
    /** @type {ShadowRoot[]} */
    const found = [];
    const walkers = [document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT)];
    for (let current = walkers.pop(); current; current = walkers.pop()) {
      while (current.nextNode()) {
        const element = /** @type {any} */ (current.currentNode);
        const { localName, openOrClosedShadowRoot: inside } = element;
        const own = localName.includes('-');
        if (own && !inside && element.matches(':not(:defined)')) expect(localName);
        if (!inside || !(own || HOSTS.has(localName))) continue;
        found.push(inside);
        walkers.push(document.createTreeWalker(inside, NodeFilter.SHOW_ELEMENT));
      }
    }
    return found;
  }

  /** The page as it is now. @param {ShadowRoot[]} shadowRoots */
  function html(shadowRoots) {
    const root = document.documentElement;
    if (!shadowRoots.length) return root.outerHTML;
    const shell = /** @type {Element} */ (root.cloneNode(false)).outerHTML;
    return shell.replace(/<\/html>$/i, () => `${/** @type {any} */ (root).getHTML({ shadowRoots })}</html>`);
  }

  document.addEventListener('visibilitychange', () => {
    const now = performance.now();
    if (!document.hidden) {
      view.shown = now;
      guard();
      return plan();
    }
    clearTimeout(timer);
    view.watched += now - view.shown;
    // Hidden also means left or closed.
    leave();
    guard();
  });
  addEventListener('popstate', () => { acted = performance.now(); }, true);
  // Pages that load others in place are gone by the time that shows. A click comes before that. What isn't a link may lead
  // on, too, but usually doesn't, and in some pages it's clicked all the time.
  addEventListener('click', (event) => {
    const other = movedOn();
    acted = performance.now();
    if (other || !view.wanted || !view.times) return;
    const link = event.composedPath().some((node) => /** @type {any} */ (node).localName === 'a');
    if (link ? isNew() : view.changed && acted - view.lastTaken > SPARING) void take();
  }, true);

  browser.runtime.onMessage.addListener((/** @type {any} */ message) => {
    // Asked for while it was still loading, a page may be gone by the time somebody listens.
    if (message.type === 'save') {
      if (message.url !== address()) return Promise.resolve({ left: true });
      movedOn();
      // What's there is safe at once. What comes while the rest loads follows.
      view.early = !loaded;
      return take(true);
    }
    if (message.type === 'again') void ask();
    if (message.type === 'moved') movedOn();
    return undefined;
  });
  // Back from Firefox's memory: the background last heard of another page in this tab.
  addEventListener('pageshow', (event) => { if (event.persisted) void ask(); });

  if (!loaded) {
    const go = () => {
      if (loaded) return;
      loaded = true;
      complete();
      view.early = false;
      plan();
    };
    addEventListener('load', go, { once: true });
    setTimeout(go, PATIENCE);
  }
  guard();
  void ask();
})();
