import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const TELEMETRY_PATH = '/api/v1/device/telemetry';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]']);
const MAX_TIMER_MS = 2_147_483_647;

async function sleepFor(ms) {
  // Node would turn an oversized timer into a 1 ms delay.
  for (let remaining = ms; remaining > 0; remaining -= MAX_TIMER_MS) {
    await delay(Math.min(remaining, MAX_TIMER_MS));
  }
}

export class CollarEmulator {
  #endpoint;
  #code;
  #fetch;
  #now;
  #sleep;
  #lastReply = null;
  #nextSleepSec = null;

  constructor({ baseUrl, code, fetchImpl = globalThis.fetch, now = Date.now, sleep = sleepFor }) {
    const endpoint = new URL(TELEMETRY_PATH, baseUrl);
    if (!['http:', 'https:'].includes(endpoint.protocol) || !LOOPBACK_HOSTS.has(endpoint.hostname)) {
      throw new Error('Use an HTTP(S) loopback URL with 127.0.0.1 or [::1]');
    }
    if (typeof code !== 'string' || !/^[0-9]{8}$/.test(code)) {
      throw new Error('Device code must be a string of exactly eight digits');
    }
    this.#endpoint = endpoint.href;
    this.#code = code;
    this.#fetch = fetchImpl;
    this.#now = now;
    this.#sleep = sleep;
  }

  get lastReply() {
    return this.#lastReply;
  }

  get nextSleepSec() {
    return this.#nextSleepSec;
  }

  async ping(sample = {}) {
    const response = await this.#fetch(this.#endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-code': this.#code },
      body: JSON.stringify({ ...sample, code: this.#code, timestamp: sample.timestamp ?? new Date(this.#now()).toISOString() }),
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Telemetry request returned HTTP ${response.status}`);
    }
    const reply = await response.json();
    if (reply?.code !== this.#code || reply.success !== true) return null;
    if (!Number.isInteger(reply.nextInterval) || reply.nextInterval <= 0 || !Number.isSafeInteger(reply.nextInterval * 1000)) {
      throw new Error('Telemetry reply has an invalid nextInterval');
    }
    this.#lastReply = reply;
    this.#nextSleepSec = reply.nextInterval;
    return reply;
  }

  async waitForNextPing() {
    if (this.#nextSleepSec !== null) await this.#sleep(this.#nextSleepSec * 1000);
  }
}

async function main([baseUrl, code, countArg = '1', ...extra]) {
  const count = Number(countArg);
  if (!baseUrl || !code || !Number.isSafeInteger(count) || count < 1 || extra.length) {
    throw new Error('Usage: node collar-emulator.mjs <loopback-url> <8-digit-code> [ping-count]');
  }
  const collar = new CollarEmulator({ baseUrl, code });
  const syntheticFix = { latitude: 1.25, longitude: 2.5, accuracy: 5, signal: -70 };
  for (let i = 0; i < count; i++) {
    const reply = await collar.ping(syntheticFix);
    if (reply === null) throw new Error('Telemetry reply discarded');
    console.log(JSON.stringify(reply));
    if (i + 1 < count) await collar.waitForNextPing();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
