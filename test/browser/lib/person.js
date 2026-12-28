// What a person does with the popup and the settings page: read, type and press.

import { EXTENSION, until } from './setup.js';

export const TAB = '\uE004';
export const ENTER = '\uE007';

/** @param {() => Awaited<ReturnType<typeof import('./setup.js').open>>} browser asked each time, because it starts later than this is called */
export function person(browser) {
  /** Waits until the page in front says something. @param {RegExp} what @param {number} [ms] */
  const says = async (what, ms = 8000) => {
    let text = '';
    return until(`the page to say ${what}`, async () => {
      text = await browser().text().catch(() => '');
      return what.test(text) && text;
    }, ms).catch((error) => { throw new Error(`${error.message}, but it says:\n${text}`); });
  };
  return {
    says,
    /** @param {string} label */
    press: (label) => browser().firefox.click('xpath', `//button[normalize-space()=${JSON.stringify(label)} and not(@hidden)]`),
    /** @param {string} text */
    type: async (text) => { for (const key of text) await browser().firefox.keys(key); },
    focused: () => browser().firefox.run(() => document.activeElement?.id),
    /** Opens the settings page. @param {string} [part] */
    settings: async (part = '') => {
      const tab = await browser().visit(`${EXTENSION}src/options/options.html${part}`);
      await says(/Shortcut for saving a page/);
      return tab;
    },
    /** Opens the popup for the tab with this address. @param {string} url */
    popup: async (url) => {
      const tab = await browser().popup(await browser().idOf(url));
      await says(/\S/);
      return tab;
    },
  };
}
