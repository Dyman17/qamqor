import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseMapNext, fallbackStyle, STYLE_URL } from './baseMap.ts';

test('loading -> ready; failure or timeout -> unavailable; retry -> loading', () => {
  assert.equal(baseMapNext('loading', 'loaded'), 'ready');
  assert.equal(baseMapNext('loading', 'failed'), 'unavailable');
  assert.equal(baseMapNext('loading', 'timeout'), 'unavailable');
  assert.equal(baseMapNext('unavailable', 'retry'), 'loading');
});
test('a late style load recovers; a late failure does not downgrade a ready map', () => {
  assert.equal(baseMapNext('unavailable', 'loaded'), 'ready');
  assert.equal(baseMapNext('ready', 'failed'), 'ready');
  assert.equal(baseMapNext('ready', 'timeout'), 'ready');
});
test('nothing about the farm is in the style URL or the fallback style', () => {
  assert.equal(STYLE_URL, 'https://tiles.openfreemap.org/styles/positron');
  assert.ok(!/[?#]/.test(STYLE_URL));
  assert.ok(!JSON.stringify(fallbackStyle('#fff')).match(/token|farm|animal|user/i));
  assert.equal(fallbackStyle('#fff').layers[0].type, 'background');
});
