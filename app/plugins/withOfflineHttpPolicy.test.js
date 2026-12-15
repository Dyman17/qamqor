// node --test plugins/withOfflineHttpPolicy.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { patchMainApplication, KOTLIN } = require('./withOfflineHttpPolicy.js');

const SRC = `class MainApplication : Application(), ReactApplication {
  override fun onCreate() {
    super.onCreate()
    loadReactNative(this)
  }
}`;
test('the call goes right after super.onCreate(), with the same indent', () => {
  const r = patchMainApplication(SRC);
  assert.match(r, /super\.onCreate\(\)\n    OfflineHttpPolicy\.install\(this\)\n    loadReactNative/);
});
test('idempotent', () => {
  const once = patchMainApplication(SRC);
  assert.equal(patchMainApplication(once), once);
});
test('the package is registered in the package list when the template has it, and not twice', () => {
  const src = 'class A {\n  val x =\n        PackageList(this).packages.apply {\n          // add(MyPackage())\n        }\n  override fun onCreate() {\n    super.onCreate()\n  }\n}';
  const r = patchMainApplication(src);
  assert.match(r, /packages\.apply \{\n {10}add\(OfflineHttpPolicyPackage\(\)\)/);
  assert.equal(patchMainApplication(r), r);
});
test('without the package-list anchor only the install call is added (the module is absent, the button stays hidden)', () => {
  const r = patchMainApplication(SRC);
  assert.ok(!r.includes('OfflineHttpPolicyPackage'));
});
test('the Kotlin logs install, tile requests, in-flight max and failure, and exposes the status', () => {
  const k = KOTLIN('kz.qamqor.app');
  assert.match(k, /Log\.i\(TAG, "installed ua=\$userAgent maxPerHost=\$MAX_PARALLEL max=\$MAX_PARALLEL"\)/);
  assert.match(k, /"req ua=\$\{request\.header\("User-Agent"\)\} host=\$host"/);
  assert.match(k, /inFlight\.incrementAndGet\(\)[\s\S]*finally \{\s*inFlight\.decrementAndGet\(\)/);
  assert.match(k, /"inflight max=\$\{maxInFlight\.get\(\)\}"/);
  assert.match(k, /Log\.e\(TAG, "failed: /);
  assert.match(k, /installed = true\n\s*Log\.i/);
  assert.match(k, /getName\(\) = "QamqorHttp"/);
});
test('MapLibre is initialised BEFORE HttpRequestUtil is touched (a failed class initialiser poisons the class for the process)', () => {
  const k = KOTLIN('kz.qamqor.app');
  const init = k.indexOf('Class.forName("org.maplibre.android.MapLibre")');
  const call = k.indexOf('init.invoke(null, app)');
  const util = k.indexOf('Class.forName("org.maplibre.android.module.http.HttpRequestUtil")');
  assert.ok(init > 0 && call > init && util > call, 'getInstance first, HttpRequestUtil after');
  assert.match(k, /it\.name == "getInstance" && it\.parameterTypes\.size == 1 && it\.parameterTypes\[0\]\.isAssignableFrom\(app\.javaClass\)/);
  assert.match(k, /catch \(e: Throwable\)/);
});
test('a template without super.onCreate() fails loudly', () => {
  assert.throws(() => patchMainApplication('class A {}'), /super\.onCreate/);
});
test('the Kotlin sets 4 parallel requests per host and overall, and replaces the User-Agent', () => {
  const k = KOTLIN('kz.qamqor.app');
  assert.match(k, /^package kz\.qamqor\.app/);
  assert.match(k, /MAX_PARALLEL = 4/);
  assert.match(k, /maxRequests = MAX_PARALLEL/);
  assert.match(k, /maxRequestsPerHost = MAX_PARALLEL/);
  assert.match(k, /header\("User-Agent", userAgent\)/);
  assert.match(k, /Qamqor\/\$version/);
  assert.match(k, /util\.methods\.firstOrNull \{ it\.name == "setOkHttpClient" && it\.parameterTypes\.size == 1 && it\.parameterTypes\[0\]\.isAssignableFrom\(OkHttpClient::class\.java\) \}/);
  assert.ok(!k.includes('getMethod("setOkHttpClient"'), 'no exact-type lookup');
  assert.match(k, /Log\.i\(TAG, "using " \+ setter\.toGenericString\(\)\)/);
});
