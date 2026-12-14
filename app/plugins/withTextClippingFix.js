// Android 15+ (API 35) clips text: TextView there lays text out by the VISUAL bounds of the glyphs, while React Native measures the
// box by their advances, so the last glyph (or a last word) is cut off ("Стадс", "Добавить" without "ошейник"). React Native ships the
// fix behind the feature flag `fixTextClippingAndroid15useBoundsForWidth` (TextLayoutManager.kt: setUseBoundsForWidth + a second pass),
// but the stable release level leaves it OFF (ReactNativeFeatureFlagsDefaults.kt / .h) and only the "experimental" level turns it ON,
// together with other experimental flags. This plugin switches on ONLY that flag, in the generated MainApplication.kt, right after
// loadReactNative(): dangerouslyForceOverride swaps in a provider with the same defaults as the stable level plus this one flag.
const { withMainApplication } = require('expo/config-plugins');

const IMPORTS = [
  'import com.facebook.react.internal.featureflags.ReactNativeFeatureFlags',
  'import com.facebook.react.internal.featureflags.ReactNativeNewArchitectureFeatureFlagsDefaults',
];
const CALL = `    // Android 15 text clipping (plugins/withTextClippingFix.js): only this one flag, everything else as in the stable level
    ReactNativeFeatureFlags.dangerouslyForceOverride(
      object : ReactNativeNewArchitectureFeatureFlagsDefaults() {
        override fun useFabricInterop(): Boolean = true
        override fun fixTextClippingAndroid15useBoundsForWidth(): Boolean = true
      }
    )`;

function patchMainApplication(src) {
  if (src.includes('fixTextClippingAndroid15useBoundsForWidth')) return src; // already patched
  let out = src.replace(/\r\n/g, '\n');
  const anchor = 'loadReactNative(this)';
  if (!out.includes(anchor)) throw new Error('withTextClippingFix: loadReactNative(this) not found in MainApplication.kt (template changed?)');
  const missing = IMPORTS.filter((i) => !out.includes(i));
  out = out.replace(/(import com\.facebook\.react\.ReactHost\n)/, `$1${missing.join('\n')}${missing.length ? '\n' : ''}`);
  if (missing.length && !out.includes(missing[0])) throw new Error('withTextClippingFix: import anchor not found');
  out = out.replace(anchor, `${anchor}\n${CALL}`);
  return out;
}

module.exports = function withTextClippingFix(config) {
  return withMainApplication(config, (cfg) => {
    cfg.modResults.contents = patchMainApplication(cfg.modResults.contents);
    return cfg;
  });
};
module.exports.patchMainApplication = patchMainApplication;
