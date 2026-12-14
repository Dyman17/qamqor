// Android 15+ (API 35) clips and mis-wraps text. Cause, from the sources:
//  - React Native 0.85.3 draws Text in `ReactTextView` (an AppCompatTextView; `enablePreparedTextLayout` is false in the Java and C++
//    defaults, so PreparedLayoutTextView is not used) and MEASURES it with advance widths (TextLayoutManager.kt, the pre-Android-15
//    branch: Layout.getDesiredWidth);
//  - on API 35+ a TextView lays its own text out by the glyph BOUNDS when its `useBoundsForWidth` is on: AOSP TextView.java reads the
//    XML attribute `android:useBoundsForWidth` (default false) and, when the attribute is absent, falls back to the compat change
//    USE_BOUNDS_FOR_WIDTH, enabled since targetSdk 35. The box is the advance width, the TextView wants the bounds width: clipping.
// React Native's own switch for this (feature flag fixTextClippingAndroid15useBoundsForWidth) builds an unconstrained StaticLayout
// of width Int.MAX_VALUE/2; with centred text getLineLeft/getLineRight are floats near 5e8 where the step is 32, so the measured
// width becomes a multiple of 32 and centred one-word labels break letter by letter. That flag stays OFF (it is the default).
//
// This plugin makes the TextView use advances, as React Native measures: the theme's `android:textViewStyle` (the default style of
// every TextView, read by AppCompatTextView(context) through ThemedReactContext, which wraps the Activity and so its AppTheme) points to
// Qamqor.TextView. In values/ that style is empty (parent = the platform default of Theme.Material); in values-v35/ it adds
// android:useBoundsForWidth=false, so older API levels never see the attribute.
const fs = require('node:fs');
const path = require('node:path');
const { withAndroidStyles, withDangerousMod } = require('expo/config-plugins');

const STYLE = 'Qamqor.TextView';
const PARENT = 'android:Widget.Material.TextView';

/** adds the (empty) base style and points AppTheme's android:textViewStyle at it; idempotent */
function patchStyles(resources) {
  const styles = (resources.style ||= []);
  if (!styles.some((s) => s.$.name === STYLE)) styles.push({ $: { name: STYLE, parent: PARENT } });
  const app = styles.find((s) => s.$.name === 'AppTheme');
  if (!app) throw new Error('withTextAdvanceWidth: AppTheme not found in styles.xml (template changed?)');
  const items = (app.item ||= []);
  const existing = items.find((i) => i.$.name === 'android:textViewStyle');
  if (existing && existing._ !== `@style/${STYLE}`) throw new Error(`withTextAdvanceWidth: AppTheme already sets android:textViewStyle to ${existing._}`);
  if (!existing) items.push({ $: { name: 'android:textViewStyle' }, _: `@style/${STYLE}` });
  return resources;
}

const V35_XML = `<?xml version="1.0" encoding="utf-8"?>
<resources>
  <!-- API 35+: lay text out by advance widths, like React Native measures it (plugins/withTextAdvanceWidth.js) -->
  <style name="${STYLE}" parent="${PARENT}">
    <item name="android:useBoundsForWidth">false</item>
  </style>
</resources>
`;

module.exports = function withTextAdvanceWidth(config) {
  config = withAndroidStyles(config, (cfg) => {
    cfg.modResults.resources = patchStyles(cfg.modResults.resources);
    return cfg;
  });
  return withDangerousMod(config, [
    'android',
    (cfg) => {
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'values-v35');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'styles.xml'), V35_XML);
      return cfg;
    },
  ]);
};
module.exports.patchStyles = patchStyles;
module.exports.V35_XML = V35_XML;
