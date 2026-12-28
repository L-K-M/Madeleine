// When the next version of a page may go to Nogon.
//
// Nogon counts every version it gets as a visit, and it reads the whole page again each time. So a page that
// changes all the time isn't sent every time. Its latest version waits on disk and goes a while after the last
// one, so nothing is lost by that.

/** The same content isn't sent again within this time. Later it counts as another visit. */
const SAME_VISIT = 60 * 60_000;
/** From one version to the next, and if hardly anything changed, as with a clock or a counter. */
const PAUSE = 60_000;
const LONG_PAUSE = 10 * 60_000;
const SMALL = { characters: 200, share: 0.1 };
/** When a page has grown by this much, there was hardly anything before. */
const GROWN = 1.5;

/**
 * @param {{ hash: string, length: number, at: number } | undefined} last what Nogon has or is getting
 * @param {{ hash: string, length: number }} next
 * @param {number} now
 * @returns {number | null} the time from which it may be sent, 0 for right away, or null if there's nothing new
 */
export function dueAt(last, { hash, length }, now) {
  if (!last) return 0;
  const age = Math.max(0, now - last.at);
  if (last.hash === hash) return age < SAME_VISIT ? null : 0;
  if (length > last.length * GROWN) return 0;
  const difference = Math.abs(length - last.length);
  const pause = difference < SMALL.characters && difference <= last.length * SMALL.share ? LONG_PAUSE : PAUSE;
  return age < pause ? now - age + pause : 0;
}

/** Whether an item is a later version of something Nogon has, and only waits for its time. @param {Item} item @param {number} now */
export const isUpdate = (item, now) => !item.tries && item.next > now;
