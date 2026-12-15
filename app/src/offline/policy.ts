// The download of an area is offered ONLY when the native side really limits the requests to 4 in parallel and sends its own User-Agent.
// plugins/withOfflineHttpPolicy.js adds that code and the native module QamqorHttp; the module answers true only after MapLibre accepted our
// HTTP client at start. No module (a build without the plugin, a template the plugin could not patch) or an install that failed: false.
import { NativeModules, Platform } from 'react-native';

export async function downloadAllowed(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;
  try {
    const m = NativeModules.QamqorHttp as { status?: () => Promise<boolean> } | undefined;
    return !!m?.status && (await m.status()) === true;
  } catch {
    return false;
  }
}
