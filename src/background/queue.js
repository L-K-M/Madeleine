// The queue between Firefox and Nogon. A page is stored here first and leaves only when the server has
// answered for it, so closing the tab, the browser or the lid never loses one.
//
// Two kinds of trouble are kept apart. When the connection fails, everything waits together and no page
// is blamed. When the server answers but can't take one page, only that page waits, and the rest go on.
//
// This file knows nothing about Firefox: disk, network and alarms are handed in (see main.js).

import { NEEDS_USER } from '../lib/needs-user.js';
import { isUpdate } from '../lib/versions.js';

const SECOND = 1000;
/** Waits between attempts to reach the server. */
const LINK_DELAYS = [5, 10, 20, 40, 60, 120, 300];
/** Waits after the server failed on one particular page. After the last one it's left to the user. */
const PAGE_DELAYS = [15, 60, 300, 1200, 3600, 10_800];
/** Refusals that are final and expected. */
const REFUSED = new Set(['rule', 'sensitive']);
/** When this many different pages fail in a row, it's the server that is in trouble, not the pages. */
const STREAK = 3;
/** Pages sent at the same time. */
const LANES = 2;
/** How long without a word from the server before it's asked whether it's still there. */
const QUIET = 15 * SECOND;
/** The same for a page on its way, if the server may be at another address by now. */
const STUCK = 3 * SECOND;
/** Looks in on work that should be done by then, in case the background was stopped halfway. */
const SAFETY = 60 * SECOND;
/** Bytes kept in memory for items that are about to be sent. The rest is read back from disk. */
const FRESH = 32e6;
/** Rows handed to the popup. Counts are always complete. */
const LISTED = 50;

/**
 * @typedef {object} Outside
 * @property {{ items(): Promise<Item[]>, add(item: Item, content: Uint8Array<ArrayBuffer>, wanted: () => boolean): Promise<number>,
 *   update(items: Item[], wanted: (item: Item) => boolean): Promise<unknown>,
 *   content(id: string): Promise<Uint8Array<ArrayBuffer> | undefined>, remove(ids: string[]): Promise<unknown> }} store
 *   `wanted` is asked right before something is written, because that can be a while after the call
 * @property {(item: Item, content: Uint8Array<ArrayBuffer>, how: { base: string, signal: AbortSignal,
 *   onProgress: (sent: number, total: number, stage: 'upload' | 'answer') => void }) => Promise<Answer>} deliver
 * @property {(base?: string) => Promise<Answer & { base: string }>} probe asks whether the server is there: at one of its
 *   addresses, or wherever it answers
 * @property {() => boolean} [several] whether it has more than one address
 * @property {(item: Item, content: Uint8Array<ArrayBuffer>, level: 1 | 2) => Promise<Uint8Array<ArrayBuffer> | null>} shrink
 *   a smaller version of the content, or null when there is none
 * @property {(at: number | null) => void} wakeAt calls `pump` at that time, even if the background was stopped
 * @property {() => void} changed
 * @property {(outcome: Outcome, item: Item) => void} settled
 * @property {(item: Item) => number | undefined} newest when the latest version was taken that the server is known to have
 * @property {() => number} [now]
 * @property {() => number} [random]
 * @property {number} [maxCount]
 * @property {number} [maxStored]
 */

/** @param {number} ms @returns {Promise<undefined>} */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms, undefined));

/** How much an item matters beside others. Opened search results are useful history, but never worth delaying a page for. @param {Item} item */
const importance = (item) => item.kind === 'search' ? 0 : 1;

/** What a newer version keeps from the one it replaces. @param {Item} item @param {Item} older */
function inherit(item, older) {
  item.added = Math.min(older.added, item.added);
  item.manual ||= older.manual;
  item.label ??= older.label;
}

export class Queue {
  /** @type {Map<string, Item>} */
  items = new Map();
  /** @type {Map<string, { progress: Sending, abort: AbortController }>} */
  sending = new Map();
  /** @type {Link} */
  link = { state: 'unknown', since: 0, tries: 0, next: 0, base: '' };
  dropped = 0;
  /**
   * What should be gone from disk but may still be there, because removing it takes a moment or failed. The
   * outside keeps this, so that nothing of it comes back when the background starts again.
   * @type {Set<string>}
   */
  gone = new Set();

  /** Content that needn't be read back, or can't be, because the disk didn't take it. @type {Map<string, Uint8Array<ArrayBuffer>>} */
  #fresh = new Map();
  /** Items being written. They aren't sent until they are safe. @type {Map<string, Promise<void>>} */
  #writing = new Map();
  /** Items that are further along here than on disk, because it didn't take them, and the attempt that failed. @type {Map<Item, number>} */
  #ahead = new Map();
  /** Attempts to write something. */
  #attempts = 0;
  /** Set when what's on disk couldn't be read. */
  #unread = false;
  /** When the disk last failed, or 0 if nothing is missing there since. */
  #failedAt = 0;
  #catchingUp = false;
  /** @type {Promise<boolean> | undefined} */
  #checking;
  /** Goes up when the settings change, so that answers about the old ones can be told apart. */
  #epoch = 0;
  /** Goes up with every question whether the server is there. Once there's a newer one, bad news from the others is out of date. */
  #question = 0;
  #checkedAt = 0;
  /** When a page last got through, and at which address. */
  #answered = { at: 0, base: '' };
  /** When the server last answered at the address in use. */
  #heardAt = -Infinity;
  /** Pages that failed since the last one that didn't. @type {Set<string>} */
  #troubled = new Set();
  #ready = false;

  /** @param {Outside} outside */
  constructor(outside) {
    this.out = { now: Date.now, random: Math.random, several: () => false, maxCount: 5000, maxStored: 500e6, ...outside };
  }

  /**
   * Picks up what was waiting when the background or Firefox stopped.
   * @param {string} base
   * @param {Link} [link] what was known about the connection
   * @param {string[]} [gone] what was in `gone`
   */
  async start(base, link, gone = []) {
    this.link = link ?? this.link;
    // It was just being looked for. So nobody knows whether it's at this address.
    if (this.link.state === 'checking') this.link = { ...this.link, state: 'down', next: 0 };
    this.link.base ||= base;
    if (!base) this.link = { state: 'down', code: 'no-server', since: this.out.now(), tries: 0, next: 0, base };
    for (const id of gone) this.gone.add(id);
    await this.#load();
    this.#ready = true;
    this.pump();
  }

  async #load() {
    // Said right away, so that nobody starts a second time meanwhile.
    this.#unread = false;
    try {
      const stored = await this.out.store.items();
      // Nothing is awaited from here on. Otherwise a newer version could be sent before the older one is told to yield.
      for (const item of stored) {
        if (this.items.has(item.id) || this.gone.has(item.id)) continue;
        if (this.#outdated(item)) this.gone.add(item.id);
        else this.items.set(item.id, item);
        // It was to go a while after an earlier version. Nobody can say any more whether that one arrived.
        if (!item.tries && this.out.newest(item) === undefined) item.next = 0;
      }
    } catch (error) {
      this.#unread = true;
      this.#diskFailed('Could not read the stored pages', error);
    }
    const key = (/** @type {Item} */ item) => `${item.kind} ${item.url}`;
    /** @type {Map<string, Item>} */
    const newest = new Map();
    for (const item of this.items.values()) if (item.at >= (newest.get(key(item))?.at ?? 0)) newest.set(key(item), item);
    for (const item of [...this.items.values()]) if (newest.get(key(item)) !== item && !this.sending.has(item.id)) this.#yield(item);
    void this.#forget([]);
    this.#trim();
    this.out.changed();
  }

  /**
   * When a version was taken, for comparing it with a new one. A time that's still to come says nothing, because the
   * clock has been set back since. So whatever is taken now is newer.
   * @param {number} [at]
   */
  #past = (at = -Infinity) => at <= this.out.now() ? at : -Infinity;

  /** Whether the server is known to have this version or a later one. @param {Item} item */
  #outdated = (item) => this.#past(this.out.newest(item)) >= item.at;

  /** What's queued for an address, on its way or waiting. @param {string} url @param {Kind} [kind] */
  find(url, kind) {
    let found;
    for (const item of this.items.values()) {
      if (item.url === url && item.kind !== 'search' && (!kind || item.kind === kind) && (!found || item.at > found.at)) found = item;
    }
    return found;
  }

  /** What's being sent for an address right now. @param {string} url @param {Kind} kind */
  onItsWay(url, kind) {
    return [...this.sending.keys()].map((id) => this.items.get(id)).find((item) => item?.url === url && item.kind === kind);
  }

  /**
   * Takes an item over. Resolves once it's stored, not once it's sent.
   * @param {Item} item
   * @param {Uint8Array<ArrayBuffer>} content
   */
  async add(item, content) {
    // It may have taken so long to get here that Nogon has a later one.
    if (this.#outdated(item)) return;
    const same = item.kind === 'search' ? [] : [...this.items.values()].filter((o) => o.url === item.url && o.kind === item.kind);
    // Two versions can overtake each other on their way here, for example from two tabs.
    const newer = same.find((o) => this.#past(o.at) > item.at);
    if (newer) {
      inherit(newer, item);
      return item.manual ? this.promote(newer) : this.#update([newer]);
    }
    // Newer content replaces what is still waiting for the same address. What's already on its way stays.
    const older = same.find((o) => !this.sending.has(o.id));
    if (older) {
      item.id = older.id;
      inherit(item, older);
      // What the user asked for doesn't wait for its time.
      if (item.manual) item.next = 0;
    }
    this.items.set(item.id, item);
    this.#fresh.set(item.id, content);
    this.out.changed();
    await this.#write(item, content);
    if (item.stored) this.#relieve(item, content);
    this.#trim();
    this.out.changed();
    // Somebody is waiting for what was asked for by hand.
    void (item.manual ? this.insist() : this.nudge());
  }

  /**
   * Puts an item and its content on disk.
   * @param {Item} item
   * @param {Uint8Array<ArrayBuffer>} content
   */
  async #write(item, content) {
    // One after the other, or an older version could be written over a newer one.
    const write = Promise.resolve(this.#writing.get(item.id)).then(async () => {
      const attempt = ++this.#attempts;
      try {
        item.stored = await this.out.store.add(item, content, () => this.items.has(item.id));
        this.#written(item, attempt);
      } catch (error) {
        this.#ahead.set(item, attempt);
        this.#diskFailed('Could not store a page', error);
      }
    });
    this.#writing.set(item.id, write);
    await write;
    if (this.#writing.get(item.id) === write) this.#writing.delete(item.id);
    this.out.changed();
  }

  /** The disk took this. If a later attempt has failed meanwhile, that was about something newer. @param {Item} item @param {number} attempt */
  #written(item, attempt) {
    if ((this.#ahead.get(item) ?? 0) < attempt) this.#ahead.delete(item);
  }

  /** The disk took something, so less has to be kept in memory. @param {Item} item @param {Uint8Array<ArrayBuffer>} content */
  #relieve(item, content) {
    let bytes = 0;
    for (const { byteLength } of this.#fresh.values()) bytes += byteLength;
    if (bytes > FRESH && this.#fresh.get(item.id) === content) this.#fresh.delete(item.id);
    if (this.#failedAt) void this.#catchUp();
  }

  /** @param {string} what @param {unknown} error */
  #diskFailed(what, error) {
    console.error(what, error);
    this.#failedAt = this.out.now();
    this.#schedule();
  }

  /** Gives the disk another chance to remove, take and hand out what it didn't before. */
  async #catchUp() {
    if (this.#catchingUp) return;
    this.#catchingUp = true;
    this.#failedAt = 0;
    // This may make room for the rest.
    await this.#forget([]);
    const space = (/** @type {Item} */ item) => item.stored ? 0 : item.size;
    for (const item of [...this.#ahead.keys()].sort((a, b) => space(a) - space(b))) {
      const content = this.#fresh.get(item.id);
      if (this.items.get(item.id) !== item) this.#ahead.delete(item);
      else if (this.#writing.has(item.id)) continue;
      else if (item.stored) await this.#update([item]);
      else if (content) await this.#write(item, content);
      // Without room for this one there's none for the bigger ones.
      if (this.#ahead.has(item)) break;
    }
    this.#catchingUp = false;
    this.#schedule();
    if (this.#unread) void this.#load().then(() => this.pump());
  }

  /** What the disk doesn't have, or not in its latest state. */
  #missing() {
    return [...this.#ahead.keys()].filter((item) => this.items.get(item.id) === item);
  }

  /** Whether something would be gone if the background was stopped. */
  get fragile() {
    return this.#writing.size > 0 || this.#missing().length > 0;
  }

  /**
   * Whether it's uncertain where the server is. Which of several addresses is the right one depends on the network, and
   * nobody says when that changes. So after a while without a word from the server, it's looked for before anything is
   * sent. Otherwise a page would go to whoever has that address in another network, or wait until nobody answers there.
   */
  get adrift() {
    return this.out.several() && (this.link.state === 'ok' || this.link.state === 'unknown') && Math.abs(this.out.now() - this.#heardAt) > QUIET;
  }

  /** Something suggests that the server may be reachable again: ask now instead of waiting. */
  async nudge() {
    // Nobody is asked before a first page: sending it shows as much.
    if (this.#ready && this.link.state === 'down' && Math.abs(this.out.now() - this.#checkedAt) > 5 * SECOND) await this.check();
    else this.pump();
  }

  /** The same when somebody is waiting for it, or when it's more than a guess. What was asked before came too early, then. */
  async insist() {
    if (this.#ready && (this.link.state === 'down' || this.link.state === 'checking')) await this.checkAnew();
    else this.pump();
  }

  /**
   * The user wants it tried now.
   * @param {string[]} [ids] all when omitted
   */
  async retry(ids) {
    await this.#revive(ids);
    await this.insist();
  }

  /** Gives items a fresh start. @param {string[]} [ids] all when omitted */
  async #revive(ids) {
    const again = [];
    for (const item of ids ? ids.map((id) => this.items.get(id)) : this.items.values()) {
      if (!item || this.sending.has(item.id) || (!item.failed && !item.next)) continue;
      Object.assign(item, { failed: false, tries: 0, next: 0, code: undefined, detail: undefined });
      again.push(item);
    }
    await this.#update(again);
    this.out.changed();
    this.pump();
  }

  /** The user asked for something that's queued already: it goes first. @param {Item} item */
  async promote(item) {
    item.manual = true;
    await this.#update([item]);
    await this.retry([item.id]);
  }

  /** @param {string[]} ids */
  async discard(ids) {
    for (const id of ids) {
      this.items.delete(id);
      this.sending.get(id)?.abort.abort();
    }
    const forgotten = this.#forget(ids);
    this.out.changed();
    await forgotten;
    this.pump();
  }

  /** If it's on its way with the old label, `deliver` sees to the new one. @param {Item} item @param {string} label */
  async relabel(item, label) {
    item.label = label;
    await this.#update([item]);
    this.out.changed();
  }

  /**
   * The server or its settings changed: whatever was known no longer counts.
   * @param {string} base
   * @param {Answer} [answer] what the server said with the new settings
   */
  reset(base, answer) {
    this.#epoch++;
    this.#checking = undefined;
    this.#troubled.clear();
    for (const { abort } of this.sending.values()) abort.abort();
    this.link = { state: answer?.ok ? 'ok' : 'unknown', since: this.out.now(), tries: 0, next: 0, base };
    this.#heardAt = answer?.ok ? this.out.now() : -Infinity;
    if (answer && !answer.ok) {
      this.#checkedAt = this.out.now();
      this.#down(answer.code ?? 'network', answer.detail);
    }
    return this.#revive();
  }

  /** Starts whatever can be started and arranges for the rest. */
  pump() {
    if (!this.#ready) return;
    if (this.#failedAt && this.out.now() - this.#failedAt >= SAFETY) void this.#catchUp();
    // One page at a time until the server has shown that it takes pages.
    const lanes = this.link.state === 'ok' ? LANES : this.link.state === 'unknown' ? 1 : 0;
    const due = this.link.state === 'down' && this.link.next <= this.out.now() && this.#hasWork();
    if (due || (this.adrift && this.#next())) return void this.check();
    while (this.sending.size < lanes) {
      const item = this.#next();
      if (!item) break;
      void this.#send(item);
    }
    this.#schedule();
  }

  /** Asks the server whether it's there. Everyone who asks meanwhile gets the same answer. @returns {Promise<boolean>} */
  check() {
    return this.#checking ?? this.checkAnew();
  }

  /**
   * The same, whatever is under way. A question can take long until it shows that it came too early.
   * @returns {Promise<boolean>}
   */
  checkAnew() {
    const checking = this.#check().finally(() => {
      if (this.#checking === checking) this.#checking = undefined;
      this.out.changed();
      this.pump();
    });
    return (this.#checking = checking);
  }

  async #check() {
    const before = this.link;
    const epoch = this.#epoch;
    const question = ++this.#question;
    const asked = this.out.now();
    this.link = { ...before, state: 'checking' };
    this.#schedule();
    this.out.changed();
    const answer = await this.#probe();
    // The settings changed while asking: that answer is about the old ones.
    if (this.#epoch !== epoch) return false;
    // It has been asked again since. Until that's answered, only good news counts.
    if (this.#question !== question && (!answer.ok || this.link.state !== 'checking')) return this.#checking ?? this.link.state === 'ok';
    this.#checkedAt = this.out.now();
    // A page that got through in the meantime says more than a question that didn't.
    if (answer.ok || this.#answered.at >= asked) {
      const { base } = answer.ok ? answer : this.#answered;
      this.#heardAt = this.#checkedAt;
      // After a row of failed pages a friendly answer proves little. The next page will tell.
      this.link = this.#troubled.size >= STREAK ? { ...before, state: 'unknown', next: 0, base } : { state: 'ok', since: this.#checkedAt, tries: 0, next: 0, base };
      return true;
    }
    // There may be several addresses. What's wrong is about this one.
    this.#down(answer.code ?? 'network', answer.detail, { ...before, base: answer.base || before.base });
    return false;
  }

  /** @param {string} [base] @returns {Promise<Answer & { base: string }>} */
  async #probe(base) {
    try {
      return await this.out.probe(base);
    } catch (error) {
      return { ok: false, code: 'network', detail: String(error), status: 0, base: this.link.base };
    }
  }

  /** @param {Code} code @param {string} [detail] @param {Link} [before] */
  #down(code, detail, before = this.link) {
    const tries = before.tries + 1;
    const seconds = NEEDS_USER.has(code) ? 300 : LINK_DELAYS[Math.min(tries, LINK_DELAYS.length) - 1];
    this.link = {
      state: 'down', code, detail, tries, base: before.base,
      since: before.code ? before.since : this.out.now(),
      next: this.out.now() + this.#jitter(seconds),
    };
  }

  /** Spreads retries a little, so that several browsers don't come back at the same moment. @param {number} seconds */
  #jitter = (seconds) => Math.round(seconds * SECOND * (0.9 + 0.2 * this.out.random()));

  /** What to send next: what the user asked for, then pages before search history, what hasn't failed yet, then the latest. */
  #next() {
    const now = this.out.now();
    const busy = new Set([...this.sending.values()].map(({ progress }) => progress.url));
    /** @type {Item | undefined} */
    let best;
    for (const item of this.items.values()) {
      if (item.failed || item.next > now || busy.has(item.url) || this.#writing.has(item.id)) continue;
      if (!best || (Number(item.manual) - Number(best.manual) || importance(item) - importance(best) || best.tries - item.tries || item.at - best.at) > 0) best = item;
    }
    return best;
  }

  /** @param {Item} item */
  async #send(item) {
    const abort = new AbortController();
    /** @type {Sending} */
    const progress = { id: item.id, kind: item.kind, url: item.url, title: item.title, manual: item.manual, stage: 'upload', sent: 0, total: item.size, since: this.out.now() };
    const { base } = this.link;
    const epoch = this.#epoch;
    this.sending.set(item.id, { progress, abort });
    this.out.changed();
    const moves = this.#watch(progress, abort, base);
    moves();
    /** @type {Answer} */
    let answer;
    try {
      const content = this.#fresh.get(item.id) ?? await this.out.store.content(item.id);
      answer = !content ? { ok: false, code: 'lost', status: 0 } : await this.out.deliver(item, content, {
        base,
        signal: abort.signal,
        onProgress: (sent, total, stage) => {
          if (stage === 'answer' && progress.stage !== 'answer') progress.since = this.out.now();
          Object.assign(progress, { sent, total, stage });
          moves();
          this.out.changed();
        },
      });
    } catch (error) {
      answer = { ok: false, code: 'storage', detail: String(error), status: 0 };
    }
    try {
      // Not if it was discarded on its way, nor if the settings changed: that answer was about the old ones, and
      // the page goes again.
      if (this.items.has(item.id) && this.#epoch === epoch) await this.#settle(item, answer, base);
    } catch (error) {
      console.error('Could not deal with the answer for a page', error);
      if (this.items.has(item.id)) await this.#blame(item, { ok: false, code: 'storage', status: 0 });
    }
    // Nothing is awaited in between, or a version that arrives just then would stay beside this one.
    this.#yield(item, answer.ok && this.#epoch === epoch);
    this.sending.delete(item.id);
    // What was wrong with it for the old settings says nothing about the new ones.
    if (this.#epoch !== epoch) void this.#revive([item.id]);
    // What couldn't be written to disk exists only here.
    if (item.stored || !this.items.has(item.id)) this.#fresh.delete(item.id);
    this.out.changed();
    this.pump();
  }

  /**
   * Keeps an eye on a page on its way. A server that's indexing a big page looks just like one that vanished, and what
   * has left Firefox may have got no further than this computer. So the server is asked now and then. The wait ends
   * early if it's silent twice in a row, or if it answers at another address and not at this one any more.
   * @param {Sending} progress
   * @param {AbortController} abort
   * @param {string} base
   * @returns {() => void} to be called whenever something moves
   */
  #watch(progress, abort, base) {
    const several = this.out.several();
    let silent = 0;
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const askIn = (/** @type {number} */ ms) => {
      clearTimeout(timer);
      timer = setTimeout(ask, ms);
    };
    const over = () => abort.signal.aborted || this.sending.get(progress.id)?.abort !== abort;
    const ask = async () => {
      if (over()) return;
      const here = this.#probe(base);
      if (several) {
        const somewhere = await this.#probe();
        // Both had the same time. A moment more, and it's clear that this isn't about speed.
        const gone = somewhere.ok && somewhere.base !== base && !(await Promise.race([here, pause(SECOND)]))?.ok;
        if (gone && !over()) return abort.abort();
      }
      const { ok } = await here;
      if (over()) return;
      silent = ok ? 0 : silent + 1;
      // An upload that has come to a halt has a limit of its own.
      if (silent === 2 && progress.stage === 'answer') return abort.abort();
      askIn(silent ? QUIET / 5 : 2 * QUIET);
    };
    return () => {
      silent = 0;
      if (several) askIn(STUCK);
      else if (progress.stage === 'answer') askIn(QUIET);
    };
  }

  /** @param {Item} item @param {Answer} answer @param {string} base */
  async #settle(item, answer, base) {
    const code = answer.code ?? 'network';
    if (answer.ok || REFUSED.has(code)) {
      this.#through(base);
      // The user asked for it after it had left. Nogon didn't know that, so it goes again, this time past the rules.
      if (code === 'rule' && item.manual && !this.sending.get(item.id)?.progress.manual) return;
      return this.#finish(item, answer.ok ? undefined : code);
    }
    if (code === 'lost') return this.#finish(item, code);
    if (code === 'too-large') {
      this.#through(base);
      return await this.#smaller(item, answer.limit) ? undefined : this.#blame(item, answer, true);
    }
    if (code === 'invalid') {
      this.#through(base);
      return this.#blame(item, answer, true);
    }
    if (code === 'storage') return this.#blame(item, answer);
    // Anything else but the server's own errors is about the connection, unless the server turns out to be fine. If
    // that's at another address, the page goes there.
    const moved = () => this.link.base !== base;
    const own = code === 'server-error' || code === 'slow';
    if (!own && (moved() || !await this.check() || moved())) return;
    this.#troubled.add(item.url);
    // What went wrong on the way says nothing about the server, which has just answered.
    if (this.#troubled.size >= STREAK && this.link.state !== 'checking') this.#down(own || code === 'busy' ? code : 'stuck', answer.detail);
    await this.#blame(item, answer);
  }

  /** The server dealt with a page, so it's there and working. @param {string} base where */
  #through(base) {
    const at = this.out.now();
    this.#answered = { at, base };
    this.#troubled.clear();
    if (this.link.state !== 'checking' && this.link.state !== 'ok') this.link = { state: 'ok', since: at, tries: 0, next: 0, base };
    if (this.link.base === base) this.#heardAt = at;
  }

  /** @param {Item} item @param {Answer} answer @param {boolean} [final] */
  async #blame(item, answer, final = false) {
    item.code = answer.code;
    item.detail = answer.detail;
    item.tries++;
    item.failed = final || item.tries > PAGE_DELAYS.length;
    item.next = item.failed ? 0 : this.out.now() + this.#jitter(PAGE_DELAYS[item.tries - 1]);
    // A page the server chokes on twice may still go through as plain text.
    if (!item.failed && item.tries >= 2 && (answer.code === 'server-error' || answer.code === 'slow')) await this.#smaller(item, undefined, 2);
    await this.#update([item]);
  }

  /**
   * Swaps the content for the next smaller version.
   * @param {Item} item
   * @param {number} [limit] bytes the server takes
   * @param {1 | 2} [from]
   */
  async #smaller(item, limit = Infinity, from = 1) {
    if (item.kind !== 'page') return false;
    let content = this.#fresh.get(item.id) ?? await this.out.store.content(item.id);
    for (let level = Math.max(item.level + 1, from); content && level <= 2; level++) {
      const smaller = await this.out.shrink(item, content, /** @type {1 | 2} */ (level));
      if (!smaller) break;
      content = smaller;
      if (content.byteLength > limit * 0.98) continue;
      Object.assign(item, { level, size: content.byteLength, stored: 0 });
      this.#fresh.set(item.id, content);
      await this.#write(item, content);
      return true;
    }
    return false;
  }

  /** @param {Item} item @param {Code} [code] why Nogon doesn't get it */
  async #finish(item, code) {
    // The version that comes next doesn't have to wait until the disk has let go of this one.
    const follows = !!code && this.#yield(item);
    this.items.delete(item.id);
    this.out.settled({ url: item.url, title: item.title, kind: item.kind, at: this.out.now(), code, level: item.level, manual: item.manual }, item);
    if (!follows) await this.#forget([item.id]);
  }

  /** A newer version that came while this one was on its way. `add` lets no older one in. @param {Item} item */
  #newer(item) {
    if (item.kind === 'search') return;
    return [...this.items.values()].find((o) => o !== item && o.url === item.url && o.kind === item.kind);
  }

  /**
   * Makes way for a newer version that came while this one was on its way. Sent later, this one would overwrite it.
   * What was chosen for this one counts for the newer one.
   * @param {Item} item
   * @param {boolean} [arrived] whether the server has this one
   * @returns {boolean} whether there is a newer one
   */
  #yield(item, arrived = false) {
    const newer = !arrived && this.#newer(item);
    if (!newer) return false;
    // It was to go a while after this one. Now it may be the first that the server gets.
    if (!newer.tries) newer.next = 0;
    const waits = this.items.delete(item.id);
    if (waits) inherit(newer, item);
    const updated = this.#update([newer]);
    // What the newer one took over has to be on disk before the older one goes.
    if (waits) void updated.then(() => this.#forget([item.id]));
    return true;
  }

  /** Keeps the queue within bounds. Search history goes first, then the oldest automatic pages, the ones the user asked for last. */
  #trim() {
    let count = this.items.size;
    let stored = 0;
    // What isn't on disk takes its full size in memory.
    const space = (/** @type {Item} */ item) => item.stored || item.size;
    for (const item of this.items.values()) stored += space(item);
    if (count <= this.out.maxCount && stored <= this.out.maxStored) return;
    const gone = [];
    for (const item of [...this.items.values()].sort((a, b) => importance(a) - importance(b) || Number(a.manual) - Number(b.manual) || a.at - b.at)) {
      if (count <= this.out.maxCount && stored <= this.out.maxStored) break;
      if (this.sending.has(item.id) || this.#writing.has(item.id)) continue;
      this.items.delete(item.id);
      gone.push(item.id);
      count--;
      stored -= space(item);
      if (item.kind !== 'search') this.dropped++;
    }
    void this.#forget(gone);
  }

  /** Takes items off the disk, along with what couldn't be removed before. @param {string[]} ids */
  async #forget(ids) {
    for (const id of ids) {
      this.#fresh.delete(id);
      this.gone.add(id);
    }
    const all = [...this.gone];
    if (!all.length) return;
    try {
      await this.out.store.remove(all);
      for (const id of all) this.gone.delete(id);
    } catch (error) {
      this.#diskFailed('Could not remove stored pages', error);
    }
  }

  /**
   * Writes down what changed about items. An entry on disk always describes the content next to it, so those
   * whose content isn't there are left out.
   * @param {Item[]} items
   */
  async #update(items) {
    await Promise.all(items.map((item) => this.#writing.get(item.id)));
    const stored = items.filter((item) => item.stored);
    if (!stored.length) return;
    const attempt = ++this.#attempts;
    try {
      // By now it may have been replaced, or be about to get smaller content.
      await this.out.store.update(stored, (item) => this.items.get(item.id) === item && !!item.stored);
      for (const item of stored) this.#written(item, attempt);
    } catch (error) {
      for (const item of stored) this.#ahead.set(item, attempt);
      this.#diskFailed('Could not update stored pages', error);
    }
  }

  #hasWork() {
    for (const item of this.items.values()) if (!item.failed) return true;
    return false;
  }

  #schedule() {
    const now = this.out.now();
    let at = this.sending.size || this.link.state === 'checking' ? now + SAFETY : Infinity;
    if (this.#failedAt && !this.#catchingUp) at = Math.min(at, this.#failedAt + SAFETY);
    if (this.link.state === 'down') {
      if (this.#hasWork()) at = Math.min(at, this.link.next);
    } else {
      for (const item of this.items.values()) if (!item.failed && item.next > now && !this.sending.has(item.id)) at = Math.min(at, item.next);
    }
    this.out.wakeAt(at === Infinity ? null : Math.max(at, now));
  }

  /** @returns {Omit<Status, 'allowed'>} */
  status() {
    const waiting = [];
    const failed = [];
    let stored = 0;
    for (const item of this.items.values()) {
      if (item.kind === 'search' || this.sending.has(item.id)) continue;
      if (item.failed) failed.push(item);
      else waiting.push(item);
      stored += item.stored;
    }
    const now = this.out.now();
    const update = (/** @type {Item} */ item) => Number(isUpdate(item, now));
    waiting.sort((a, b) => update(a) - update(b) || Number(b.manual) - Number(a.manual) || a.tries - b.tries || b.at - a.at);
    failed.sort((a, b) => b.at - a.at);
    return {
      link: this.link,
      sending: [...this.sending.values()].map(({ progress }) => progress).filter((p) => p.kind !== 'search'),
      waiting: { count: waiting.length, updates: waiting.filter(update).length, stored, items: waiting.slice(0, LISTED) },
      failed: { count: failed.length, items: failed.slice(0, LISTED) },
      dropped: this.dropped,
      unsaved: this.#unread || this.#missing().some((item) => !item.stored),
    };
  }
}
