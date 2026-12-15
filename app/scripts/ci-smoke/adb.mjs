// Thin adb wrapper (child_process only). Every call has a timeout; nothing here touches the network except adb itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function run(cmd, args, { timeout = 60000, binary = false, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile(cmd, args, { timeout, maxBuffer: 256 * 1024 * 1024, encoding: binary ? 'buffer' : 'utf8' }, (err, stdout, stderr) => {
      if (err) { err.stdout = stdout; err.stderr = stderr; return reject(err); }
      resolve(stdout);
    });
    if (input) p.stdin.end(input);
  });
}

/** only these two infrastructure failures are ever retried; an error from the app or from a command is never masked */
export const OFFLINE_RE = /device offline|no devices\/emulators found|no devices found/i;
export const isOffline = (e) => OFFLINE_RE.test(`${e?.message ?? ''} ${e?.stderr ?? ''}`);
/** a tap / key / swipe / text could not be delivered because the device was offline: the device is back, the STEP must be run again */
export class DeviceOffline extends Error {}

export class Adb {
  constructor(serial) { this.serial = serial; }
  base() { return this.serial ? ['-s', this.serial] : []; }
  /** waits until the device answers and has booted (a restart of adbd on the emulator takes a few seconds) */
  async waitForDevice(timeout = 120000) {
    await run('adb', [...this.base(), 'wait-for-device'], { timeout });
    const end = Date.now() + 60000;
    while (Date.now() < end) {
      try { if ((await run('adb', [...this.base(), 'shell', 'getprop sys.boot_completed'], { timeout: 10000 })).trim() === '1') return; } catch { /* still coming back */ }
      await sleep(1000);
    }
  }
  /** read-only commands and screenshots: on "device offline" wait for the device and run the command once more. `action` (taps and keys):
   *  wait for the device, then throw DeviceOffline so the caller re-runs the whole step once (a tap may or may not have been delivered). */
  async adb(args, o, action = false) {
    try {
      return await run('adb', [...this.base(), ...args], o);
    } catch (e) {
      if (!isOffline(e)) throw e;
      await this.waitForDevice();
      if (action) { const d = new DeviceOffline(`adb ${args.join(' ').slice(0, 60)}: ${String(e.message).split('\n')[0]}`); d.cause = e; throw d; }
      return run('adb', [...this.base(), ...args], o);
    }
  }
  shell(cmd, o, action = false) { return this.adb(['shell', cmd], o, action); }
  async screenshot(file) {
    const buf = await this.adb(['exec-out', 'screencap', '-p'], { binary: true, timeout: 30000 });
    if (!buf.length || buf[0] !== 0x89) throw new Error('screencap returned no PNG');
    fs.writeFileSync(file, buf);
  }
  tap(x, y) { return this.shell(`input tap ${x} ${y}`, undefined, true); }
  key(code) { return this.shell(`input keyevent ${code}`, undefined, true); }
  swipe(x1, y1, x2, y2, ms = 300) { return this.shell(`input swipe ${x1} ${y1} ${x2} ${y2} ${ms}`, undefined, true); }
  /** ASCII only (adb input text cannot type other scripts). Spaces become %s. */
  text(s) {
    if (/[^\x20-\x7e]/.test(s)) throw new Error('adb input text is ASCII only');
    return this.shell(`input text '${s.replace(/ /g, '%s').replace(/'/g, "'\\''")}'`, undefined, true);
  }
  /** XML of the current window, retried: uiautomator fails while the UI is not idle. */
  async dump(tries = 4) {
    let last;
    for (let i = 0; i < tries; i++) {
      try {
        await this.shell('rm -f /sdcard/qa-ui.xml; uiautomator dump /sdcard/qa-ui.xml', { timeout: 30000 });
        const xml = await this.adb(['exec-out', 'cat', '/sdcard/qa-ui.xml'], { timeout: 15000 });
        if (xml.includes('<hierarchy')) return xml;
        last = new Error('empty hierarchy');
      } catch (e) { last = e; }
      await sleep(1000);
    }
    throw last;
  }
}
