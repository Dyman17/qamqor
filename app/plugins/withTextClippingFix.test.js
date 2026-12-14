// node --test app/plugins/
const test = require('node:test');
const assert = require('node:assert/strict');
const { patchMainApplication } = require('./withTextClippingFix.js');

const SRC = 'package x\n\nimport com.facebook.react.ReactHost\nimport com.facebook.react.common.ReleaseLevel\n\nclass A {\n  override fun onCreate() {\n    super.onCreate()\n    loadReactNative(this)\n    ApplicationLifecycleDispatcher.onApplicationCreate(this)\n  }\n}\n';

test('the flag override is inserted once, right after loadReactNative, with its imports', () => {
  const out = patchMainApplication(SRC);
  assert.match(out, /import com\.facebook\.react\.internal\.featureflags\.ReactNativeFeatureFlags\n/);
  assert.ok(out.indexOf('loadReactNative(this)') < out.indexOf('fixTextClippingAndroid15useBoundsForWidth'));
  assert.ok(out.indexOf('fixTextClippingAndroid15useBoundsForWidth') < out.indexOf('onApplicationCreate'));
  assert.equal(patchMainApplication(out), out); // idempotent
});
test('a changed template fails loudly instead of silently skipping the fix', () => {
  assert.throws(() => patchMainApplication('class A {}'), /loadReactNative/);
});
