// Expo SDK 56 dropped the top-level `splash` key from app.json (splash is now owned by the
// `expo-splash-screen` plugin, which this project does not depend on), and the bare template
// then ships a white splash with a placeholder logo. This local plugin keeps the splash a plain
// solid colour, as before: it sets `splashscreen_background` and points the splash theme at it.
const { withAndroidColors, withAndroidStyles } = require('expo/config-plugins');

const DEFAULT_COLOR = '#FFFFFF'; // design v5: a white splash (app.json passes the same value)

module.exports = function withSplashBackground(config, props = {}) {
  const color = props.backgroundColor || DEFAULT_COLOR;

  config = withAndroidColors(config, (cfg) => {
    const list = (cfg.modResults.resources.color ||= []);
    const item = list.find((c) => c.$.name === 'splashscreen_background');
    if (item) item._ = color;
    else list.push({ $: { name: 'splashscreen_background' }, _: color });
    return cfg;
  });

  config = withAndroidStyles(config, (cfg) => {
    const style = (cfg.modResults.resources.style || []).find((s) => s.$.name === 'Theme.App.SplashScreen');
    if (!style) throw new Error('withSplashBackground: Theme.App.SplashScreen not found in styles.xml');
    const items = (style.item ||= []);
    const bg = items.find((i) => i.$.name === 'android:windowBackground');
    if (bg) bg._ = '@color/splashscreen_background';
    else items.push({ $: { name: 'android:windowBackground' }, _: '@color/splashscreen_background' });
    return cfg;
  });

  return config;
};
