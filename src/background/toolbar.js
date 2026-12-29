// The button in the toolbar. It stays quiet while everything works. A number means that pages are waiting
// for longer than usual, and an exclamation mark that nothing goes on without the user. A tick or a cross
// answers when a page was asked for by hand.

import { explainServer } from '../lib/errors.js';
import { count } from '../lib/format.js';
import { NEEDS_USER } from '../lib/needs-user.js';

const SIZE = 32;
/** An upload shows its progress on the button only once it takes this long. */
const NOTICEABLE = 1000;
const MARKED_FOR = 2500;

/** @type {Promise<HTMLImageElement> | undefined} */
let picture;

/** The icon, loaded once. A failure isn't kept: the next draw tries again. */
function loadPicture() {
  return picture ??= new Promise((resolve, reject) => {
    const image = new Image(SIZE, SIZE);
    image.onload = () => resolve(image);
    image.onerror = () => {
      picture = undefined;
      reject(new Error('The toolbar icon could not be read'));
    };
    image.src = '/icons/madeleine.svg';
  });
}
/** What the button shows, or will in a moment. @type {{ badge?: string, title?: string }} */
const shown = {};
/** The icon Firefox last accepted. An identical later call doesn't draw again. */
let applied = '';
/** The icon a call is drawing right now, so an identical one doesn't start a second draw. */
let pending = '';
/** Goes up with every icon attempt, so a late completion can't invalidate a newer one. */
let generation = 0;

/**
 * Firefox is not waited for in between. A refusal must not escape show(), which main.js
 * calls without awaiting it.
 * @param {Promise<unknown>} done
 */
const noted = (done) => done.catch((error) => console.error('The toolbar button could not be updated', error));
/** @type {'done' | 'failed'} */
let mark = 'done';
let markedUntil = 0;
/** @type {ReturnType<typeof setTimeout> | undefined} */
let again;

/** Shows on the button for a moment how it went with a page that was asked for by hand. @param {boolean} saved */
export function answer(saved) {
  mark = saved ? 'done' : 'failed';
  markedUntil = Date.now() + MARKED_FOR;
}

/**
 * @param {Status} status
 * @param {Settings} settings
 * @param {boolean} mac
 */
export async function show(status, settings, mac) {
  const { link, sending, waiting, failed, allowed } = status;
  const now = Date.now();
  const stuck = !settings.addresses.length ? 'no-server' : !allowed ? 'permission' : link.state !== 'ok' ? link.code : undefined;
  const held = waiting.items.some((item) => item.tries > 0) || stuck ? waiting.count - waiting.updates : 0;
  const number = held + failed.count;

  const badge = stuck && NEEDS_USER.has(stuck) ? '!' : number ? (number > 999 ? '999+' : String(number)) : '';
  const lines = [];
  if (stuck) lines.push(explainServer(stuck, { address: link.base, detail: link.detail, token: !!settings.token, several: settings.addresses.length > 1, mac }).title);
  if (held) lines.push(`${count(held, 'page')} waiting`);
  if (failed.count) lines.push(`${count(failed.count, 'page')} not saved`);
  if (!settings.auto && settings.addresses.length) lines.push('Pages are saved only when you ask');
  const title = ['Madeleine', ...lines].join('\n');

  const slow = sending.find((s) => now - s.since > NOTICEABLE);
  const marked = now < markedUntil;
  // The number of steps keeps the icon from being drawn for every byte.
  const step = marked ? mark : slow ? slow.stage === 'answer' ? 20 : Math.round((slow.sent / (slow.total || 1)) * 20) : '';
  const dim = !settings.auto || !settings.addresses.length;

  clearTimeout(again);
  if (marked) again = setTimeout(() => show(status, settings, mac), markedUntil - now + 20);
  else if (sending.length && !slow) again = setTimeout(() => show(status, settings, mac), NOTICEABLE);

  // Nobody waits for Firefox in between. When it's busy, something newer could be overtaken otherwise.
  if (badge !== shown.badge) {
    shown.badge = badge;
    noted(browser.action.setBadgeText({ text: badge }));
    noted(browser.action.setBadgeBackgroundColor({ color: badge === '!' ? '#c4320a' : '#5b5b66' }));
    noted(browser.action.setBadgeTextColor({ color: '#ffffff' }));
  }
  if (title !== shown.title) {
    shown.title = title;
    noted(browser.action.setTitle({ title }));
  }
  const icon = `${step} ${dim}`;
  // Applied already, or being drawn right now.
  if (icon === applied || icon === pending) return;
  const mine = ++generation;
  pending = icon;
  // Only drawing takes a moment.
  const drawn = step === '' && !dim ? null : await draw(step, dim);
  const look = drawn ? { imageData: { [SIZE]: drawn } } : { path: '/icons/madeleine.svg' };
  // A newer request has taken over meanwhile: it sees to the icon.
  if (mine !== generation) return;
  try {
    await browser.action.setIcon(look);
    if (mine === generation) {
      applied = icon;
      pending = '';
    }
  } catch (error) {
    // It didn't take. Only this request is invalidated, never a newer one: the same icon
    // may be drawn again by the next call. The failure must not escape show(), which
    // main.js calls without awaiting it.
    console.error('Could not set the toolbar icon', error);
    if (mine === generation) pending = '';
  }
}

/**
 * Draws the button. Without the icon the progress bar and the marks are still drawn, on an
 * empty background.
 * @param {number | string} step @param {boolean} dim
 * @returns {Promise<ImageData | null>} null when there is nothing to draw at all
 */
async function draw(step, dim) {
  const image = await loadPicture().catch(() => null);
  if (!image && step === '') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const c = /** @type {CanvasRenderingContext2D} */ (canvas.getContext('2d'));
  if (image) {
    c.globalAlpha = dim && step === '' ? 0.45 : 1;
    c.drawImage(image, 0, 0, SIZE, SIZE);
    c.globalAlpha = 1;
  }
  if (typeof step === 'string' && step) {
    c.fillStyle = step === 'done' ? '#17803d' : '#c4320a';
    c.beginPath();
    c.arc(22, 22, 10, 0, 2 * Math.PI);
    c.fill();
    c.strokeStyle = '#fff';
    c.lineWidth = 3;
    c.lineCap = c.lineJoin = 'round';
    c.stroke(new Path2D(step === 'done' ? 'M17.5 22.5L20.8 25.8L26.5 18.8' : 'M18.3 18.3L25.7 25.7M25.7 18.3L18.3 25.7'));
  } else if (typeof step === 'number') {
    // A dark frame keeps the bar visible on any toolbar.
    c.fillStyle = '#1c1b22';
    c.beginPath();
    c.roundRect(0, 23, 32, 9, 4.5);
    c.fill();
    c.fillStyle = '#ffffff';
    c.beginPath();
    c.roundRect(2, 25, Math.max(5, (28 * step) / 20), 5, 2.5);
    c.fill();
  }
  return c.getImageData(0, 0, SIZE, SIZE);
}
