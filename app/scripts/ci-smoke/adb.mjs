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

export class Adb {
  constructor(serial) { this.serial = serial; }
  base() { return this.serial ? ['-s', this.serial] : []; }
  adb(args, o) { return run('adb', [...this.base(), ...args], o); }
  shell(cmd, o) { return this.adb(['shell', cmd], o); }
  async screenshot(file) {
    const buf = await this.adb(['exec-out', 'screencap', '-p'], { binary: true, timeout: 30000 });
    if (!buf.length || buf[0] !== 0x89) throw new Error('screencap returned no PNG');
    fs.writeFileSync(file, buf);
  }
  tap(x, y) { return this.shell(`input tap ${x} ${y}`); }
  key(code) { return this.shell(`input keyevent ${code}`); }
  swipe(x1, y1, x2, y2, ms = 300) { return this.shell(`input swipe ${x1} ${y1} ${x2} ${y2} ${ms}`); }
  /** ASCII only (adb input text cannot type other scripts). Spaces become %s. */
  text(s) {
    if (/[^\x20-\x7e]/.test(s)) throw new Error('adb input text is ASCII only');
    return this.shell(`input text '${s.replace(/ /g, '%s').replace(/'/g, "'\\''")}'`);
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
