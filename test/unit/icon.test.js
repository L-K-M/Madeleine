import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { headerView, iconAfter, iconDataOf } from '../../src/lib/icon.js';

// Synthetic fixtures only: no real sites, no network, no stored data.
const png = (body = 'iVBORw0KGgoAAAANSUhEUg==') => `data:image/png;base64,${body}`;
const gif = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const key = 'https://example.org/article';

describe('which favicon the popup accepts', () => {
  test('a small raster data image, and nothing else', () => {
    assert.equal(iconDataOf(png()), png());
    for (const type of ['image/png', 'image/apng', 'image/gif', 'image/jpeg', 'image/webp', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon']) {
      const uri = `data:${type};base64,AAAA`;
      assert.equal(iconDataOf(uri), uri, type);
    }
    // No external loads (a referrer policy does not stop the request), no SVG, no other types.
    for (const bad of [
      'https://example.org/favicon.ico', 'http://example.org/x.png', '//example.org/x.png',
      'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/svg+xml,<svg/>',
      'data:text/html,<b>x</b>', 'data:,x', '', undefined,
    ]) assert.equal(iconDataOf(bad), '', String(bad));
    // At the limit counts, beyond it does not.
    const prefix = 'data:image/png;base64,';
    const atLimit = prefix + 'A'.repeat(100_000 - prefix.length);
    assert.equal(atLimit.length, 100_000);
    assert.equal(iconDataOf(atLimit), atLimit);
    assert.equal(iconDataOf(atLimit + 'A'), '');
  });
});

describe('what the popup header shows', () => {
  test('first open with a valid data image: shown, with the stored address on hover', () => {
    assert.deepEqual(headerView({ icon: png(), key }), { src: png(), hidden: false, title: key });
  });
  test('remote and SVG icons are rejected', () => {
    assert.deepEqual(headerView({ icon: 'https://example.org/favicon.ico', key }), { src: '', hidden: true, title: key });
    assert.deepEqual(headerView({ icon: 'data:image/svg+xml;base64,PHN2Zz4=', key }), { src: '', hidden: true, title: key });
  });
  test('cleared or missing icon, and missing stored address, hide it and clear the src', () => {
    assert.deepEqual(headerView({ icon: '', key }), { src: '', hidden: true, title: key });
    assert.deepEqual(headerView({ icon: png() }), { src: '', hidden: true, title: '' });
    assert.deepEqual(headerView({}), { src: '', hidden: true, title: '' });
  });
  test('an icon that failed to decode is not tried again, another one still is', () => {
    assert.deepEqual(headerView({ icon: png(), failed: png(), key }), { src: '', hidden: true, title: key });
    assert.deepEqual(headerView({ icon: gif, failed: png(), key }), { src: gif, hidden: false, title: key });
  });
  test('navigation without a fresh icon drops the previous site’s, and shows none', () => {
    assert.equal(iconAfter({ url: 'https://example.org/next' }, png()), '');
    assert.equal(iconAfter({ url: 'https://example.org/next', favIconUrl: gif }, png()), gif);
    assert.equal(iconAfter({ favIconUrl: '' }, png()), '', 'a cleared icon stays cleared');
    assert.equal(iconAfter({ title: 'x' }, png()), png(), 'no navigation, no change');
    const next = 'https://example.org/next';
    assert.deepEqual(headerView({ icon: iconAfter({ url: next }, png()), key: next }), { src: '', hidden: true, title: next });
    assert.deepEqual(headerView({ icon: iconAfter({ url: next, favIconUrl: gif }, png()), key: next }), { src: gif, hidden: false, title: next });
  });
});
