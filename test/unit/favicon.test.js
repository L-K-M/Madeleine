import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { localRaster, applyTabChange } from '../../src/lib/favicon.js';

describe('localRaster favicon validation', () => {
  test('accepts small raster data URIs', () => {
    assert.equal(localRaster('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(localRaster('data:image/jpeg;base64,/9j/4AAQ'), true);
    assert.equal(localRaster('data:image/gif;base64,R0lGOD'), true);
    assert.equal(localRaster('data:image/webp;base64,UklGR'), true);
  });

  test('rejects external URLs', () => {
    assert.equal(localRaster('https://example.com/favicon.ico'), false);
    assert.equal(localRaster('http://example.com/icon.png'), false);
    assert.equal(localRaster('//example.com/icon.png'), false);
    assert.equal(localRaster('moz-extension://abc/icons/madeleine.svg'), false);
  });

  test('rejects SVG data URIs', () => {
    assert.equal(localRaster('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(localRaster('data:image/svg+xml,<svg></svg>'), false);
  });

  test('rejects non-image data URIs', () => {
    assert.equal(localRaster('data:text/html;base64,PGI+'), false);
    assert.equal(localRaster('data:application/json;base64,e30='), false);
  });

  test('rejects oversized data URIs', () => {
    const big = `data:image/png;base64,${'A'.repeat(100_001)}`;
    assert.equal(localRaster(big), false);
    const justRight = `data:image/png;base64,${'A'.repeat(100_000 - 'data:image/png;base64,'.length)}`;
    assert.equal(localRaster(justRight), true);
  });

  test('rejects non-string and empty values', () => {
    assert.equal(localRaster(''), false);
    assert.equal(localRaster(null), false);
    assert.equal(localRaster(undefined), false);
    assert.equal(localRaster(123), false);
  });
});

describe('applyTabChange favicon state', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const OTHER = 'data:image/png;base64,TUlOREFOWQ==';

  test('keeps a safe favicon when nothing relevant changes', () => {
    assert.equal(applyTabChange(PNG, { title: 'New title' }), PNG);
  });

  test('clears the old icon when the tab navigates', () => {
    assert.equal(applyTabChange(PNG, { url: 'https://example.com/next' }), '');
  });

  test('clears the old icon when the tab reports an empty favIconUrl', () => {
    assert.equal(applyTabChange(PNG, { favIconUrl: '' }), '');
  });

  test('replaces the icon when a new safe one arrives', () => {
    assert.equal(applyTabChange(PNG, { favIconUrl: OTHER }), OTHER);
  });

  test('drops an external URL instead of assigning it', () => {
    assert.equal(applyTabChange(PNG, { favIconUrl: 'https://evil.example.com/icon.png' }), '');
  });

  test('drops an SVG data URI', () => {
    assert.equal(applyTabChange(PNG, { favIconUrl: 'data:image/svg+xml;base64,PHN2Zz4=' }), '');
  });

  test('navigation clears even when a new favIconUrl arrives in the same change', () => {
    assert.equal(applyTabChange(PNG, { url: 'https://example.com/next', favIconUrl: OTHER }), OTHER);
  });

  test('an empty change keeps the current icon', () => {
    assert.equal(applyTabChange(PNG, {}), PNG);
  });
});
