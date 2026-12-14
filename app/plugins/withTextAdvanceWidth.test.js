// node --test plugins/withTextAdvanceWidth.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { patchStyles, V35_XML } = require('./withTextAdvanceWidth.js');

const fresh = () => ({ style: [{ $: { name: 'AppTheme', parent: 'Theme.AppCompat.Light.NoActionBar' }, item: [{ $: { name: 'android:textColor' }, _: '@color/x' }] }] });

test('AppTheme gets android:textViewStyle -> Qamqor.TextView, and the empty base style exists with a platform parent', () => {
  const r = patchStyles(fresh());
  const app = r.style.find((s) => s.$.name === 'AppTheme');
  assert.deepEqual(app.item.find((i) => i.$.name === 'android:textViewStyle'), { $: { name: 'android:textViewStyle' }, _: '@style/Qamqor.TextView' });
  assert.ok(app.item.some((i) => i.$.name === 'android:textColor'), 'other items stay');
  const base = r.style.find((s) => s.$.name === 'Qamqor.TextView');
  assert.equal(base.$.parent, 'android:Widget.Material.TextView');
  assert.equal(base.item, undefined, 'the base style has no API-35-only attribute');
});
test('idempotent: a second run changes nothing', () => {
  const once = patchStyles(fresh());
  const twice = patchStyles(JSON.parse(JSON.stringify(once)));
  assert.deepEqual(twice, once);
});
test('a template without AppTheme, or a theme that already sets another textViewStyle, fails loudly', () => {
  assert.throws(() => patchStyles({ style: [] }), /AppTheme not found/);
  const r = fresh();
  r.style[0].item.push({ $: { name: 'android:textViewStyle' }, _: '@style/Other' });
  assert.throws(() => patchStyles(r), /already sets android:textViewStyle/);
});
test('the values-v35 style repeats the name and parent and switches useBoundsForWidth off', () => {
  assert.match(V35_XML, /<style name="Qamqor\.TextView" parent="android:Widget\.Material\.TextView">/);
  assert.match(V35_XML, /<item name="android:useBoundsForWidth">false<\/item>/);
});
