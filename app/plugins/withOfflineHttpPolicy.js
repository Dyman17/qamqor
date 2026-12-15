// The map provider (OpenFreeMap, https://openfreemap.org/tos/, read 2026-11-24) lets an app offer offline areas only if the app
//  (c) makes at most 4 parallel requests and (d) sends its own User-Agent. MapLibre Native Android sends its own User-Agent and lets its
// core run up to 20 requests per host (MLRNTransformRequestModule.kt: dispatcher.maxRequestsPerHost = 20, a core limit). Both are set in the
// OkHttp client that MapLibre uses for EVERY request (HttpRequestUtil.setOkHttpClient):
//   - an interceptor replaces the User-Agent header with "Qamqor/<version> (qamqor.app; Android)";
//   - an OkHttp Dispatcher with maxRequests = maxRequestsPerHost = 4: whatever the core asks for, at most 4 calls are on the wire, the rest wait.
// The app never calls MapLibre's JS TransformRequestManager (which would replace this client with its own, 20 per host): grep src for it.
// This plugin writes one small Kotlin file into the app package and calls it from MainApplication.onCreate. The download button is offered
// only when the native module QamqorHttp.status() says the client was really installed (src/offline/policy.ts).
// The Kotlin also logs (tag QamqorHttp: installed / first 3 tile requests with the User-Agent / max requests in flight) and tells the JS side
// (native module QamqorHttp.status()) whether the install worked; the emulator smoke checks both.
// HttpRequestUtil is reached by reflection: the MapLibre SDK is an `implementation` dependency of the library, not visible to the app module.
// The setter is looked up by name and by what its parameter accepts (the first try, getMethod("setOkHttpClient", OkHttpClient), threw NoSuchMethodException
// on the emulator: the parameter type is a supertype), and the signature actually used is logged.
const fs = require('node:fs');
const path = require('node:path');
const { withMainApplication, withDangerousMod } = require('expo/config-plugins');

const CALL = 'OfflineHttpPolicy.install(this)';
const ADD = 'add(OfflineHttpPolicyPackage())';

const KOTLIN = (pkg) => `package ${pkg}

import android.app.Application
import android.util.Log
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import java.util.concurrent.atomic.AtomicInteger

// Written by plugins/withOfflineHttpPolicy.js. See the header of that file. Log tag QamqorHttp (the emulator smoke reads it).
object OfflineHttpPolicy {
    const val MAX_PARALLEL = 4
    const val TAG = "QamqorHttp"
    private const val TILE_HOST = "tiles.openfreemap.org"

    /** true only after MapLibre accepted our client; the app reads it through the QamqorHttp module and hides the download button otherwise */
    @Volatile var installed = false

    private val requests = AtomicInteger(0)
    private val loggedTileRequests = AtomicInteger(0)
    private val inFlight = AtomicInteger(0)
    private val maxInFlight = AtomicInteger(0)

    fun install(app: Application) {
        try {
            val version = try { app.packageManager.getPackageInfo(app.packageName, 0).versionName } catch (e: Exception) { null } ?: "0"
            val userAgent = "Qamqor/$version (qamqor.app; Android)"
            val dispatcher = Dispatcher()
            dispatcher.maxRequests = MAX_PARALLEL
            dispatcher.maxRequestsPerHost = MAX_PARALLEL
            val client = OkHttpClient.Builder()
                .dispatcher(dispatcher)
                .addInterceptor { chain ->
                    val request = chain.request().newBuilder().header("User-Agent", userAgent).build()
                    val host = request.url.host
                    val n = requests.incrementAndGet()
                    if (host == TILE_HOST && loggedTileRequests.incrementAndGet() <= 3) {
                        Log.i(TAG, "req ua=\${request.header("User-Agent")} host=$host")
                    }
                    val now = inFlight.incrementAndGet()
                    maxInFlight.accumulateAndGet(now) { a, b -> if (a > b) a else b }
                    try {
                        chain.proceed(request)
                    } finally {
                        inFlight.decrementAndGet()
                        if (n % 20 == 0) Log.i(TAG, "inflight max=\${maxInFlight.get()}")
                    }
                }
                .build()
            // 1. MapLibre must be initialised FIRST, as MLRN does (MLRNMapViewModule: MapLibre.getInstance(applicationContext)). HttpRequestUtil's static
            //    initialiser needs MapLibre's application context: without it the class initialiser throws, and a class whose initialiser failed stays dead
            //    for the whole process (NoClassDefFoundError on every later map request: the map never loads). So nothing touches HttpRequestUtil until
            //    MapLibre.getInstance returned an instance. getInstance(Context) is idempotent and is the documented call for Application.onCreate.
            val maplibre = Class.forName("org.maplibre.android.MapLibre")
            val init = maplibre.methods.firstOrNull { it.name == "getInstance" && it.parameterTypes.size == 1 && it.parameterTypes[0].isAssignableFrom(app.javaClass) }
                ?: throw NoSuchMethodException("MapLibre.getInstance(Context) among " + maplibre.methods.filter { it.name == "getInstance" }.joinToString { it.toGenericString() })
            if (init.invoke(null, app) == null) throw IllegalStateException("MapLibre.getInstance returned null")
            Log.i(TAG, "maplibre initialised via " + init.toGenericString())
            // 2. only now the HTTP client. The parameter is not necessarily an OkHttpClient (it may be okhttp3.Call.Factory): take the one-argument
            //    setOkHttpClient our client fits.
            val util = Class.forName("org.maplibre.android.module.http.HttpRequestUtil")
            val setter = util.methods.firstOrNull { it.name == "setOkHttpClient" && it.parameterTypes.size == 1 && it.parameterTypes[0].isAssignableFrom(OkHttpClient::class.java) }
                ?: throw NoSuchMethodException("HttpRequestUtil.setOkHttpClient(<type our OkHttpClient fits>) among " + util.methods.filter { it.name == "setOkHttpClient" }.joinToString { it.toGenericString() })
            setter.invoke(null, client)
            Log.i(TAG, "using " + setter.toGenericString())
            installed = true
            Log.i(TAG, "installed ua=$userAgent maxPerHost=$MAX_PARALLEL max=$MAX_PARALLEL")
        } catch (e: Throwable) {
            installed = false
            Log.e(TAG, "failed: \${e}", e)
        }
    }
}

class OfflineHttpPolicyModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "QamqorHttp"

    @ReactMethod
    fun status(promise: Promise) {
        promise.resolve(OfflineHttpPolicy.installed)
    }
}

class OfflineHttpPolicyPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(OfflineHttpPolicyModule(reactContext))
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}
`;

/** inserts the call after the first super.onCreate() of MainApplication; idempotent; throws when the template has no such line.
 *  The module that tells the JS side whether the policy is installed is registered best-effort: without the anchor the module is simply absent
 *  and the app keeps the download button hidden. */
function patchMainApplication(src) {
  let out = src;
  if (!out.includes(CALL)) {
    const m = out.match(/^([ \t]*)super\.onCreate\(\)[ \t]*$/m);
    if (!m) throw new Error('withOfflineHttpPolicy: super.onCreate() not found in MainApplication (template changed?)');
    out = out.replace(m[0], `${m[0]}\n${m[1]}${CALL}`);
  }
  if (!out.includes(ADD)) {
    const p = out.match(/^([ \t]*)PackageList\(this\)\.packages\.apply \{[ \t]*$/m);
    if (p) out = out.replace(p[0], `${p[0]}\n${p[1]}  ${ADD}`);
  }
  return out;
}

module.exports = function withOfflineHttpPolicy(config) {
  config = withMainApplication(config, (cfg) => {
    if (cfg.modResults.language !== 'kt') throw new Error('withOfflineHttpPolicy: MainApplication is not Kotlin');
    cfg.modResults.contents = patchMainApplication(cfg.modResults.contents);
    return cfg;
  });
  config = withDangerousMod(config, [
    'android',
    (cfg) => {
      const pkg = cfg.android?.package;
      if (!pkg) throw new Error('withOfflineHttpPolicy: android.package missing');
      const dir = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main', 'java', ...pkg.split('.'));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'OfflineHttpPolicy.kt'), KOTLIN(pkg));
      return cfg;
    },
  ]);
  return config;
};
module.exports.patchMainApplication = patchMainApplication;
module.exports.KOTLIN = KOTLIN;
