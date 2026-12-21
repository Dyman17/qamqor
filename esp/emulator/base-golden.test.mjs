// JS side of the base parity check: the JS BaseRadio (lora-link.mjs) must answer every op of the transcripts in
// test-vectors/golden-base.json exactly as the REAL C++ qc::BaseRadio did when the file was generated (frame bytes, decisions,
// outcomes, events, counters). The only allowed differences are listed in `jsDiff` (intended: fail-closed replay record, plan 4.1 B12).
// The C++ side replays the same transcripts in esp/core/tests/test_base_golden.cpp. Regenerate: node esp/emulator/tools/gen-golden.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JsRunner } from './tools/base-scenarios.mjs';

const golden = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'test-vectors', 'golden-base.json'), 'utf8'));

test('golden-base.json is a real corpus (scenarios, ops, frame types, rejections)', () => {
  assert.ok(golden.scenarios.length >= 15);
  const ops = golden.scenarios.reduce((n, s) => n + s.ops.length, 0);
  assert.ok(ops >= 1500, `${ops} ops`);
  const text = golden.scenarios.flatMap((s) => s.expect).join('\n');
  for (const downType of [' 16 ', ' 17 ', ' 18 ', ' 21 ', ' 32 ']) assert.ok(text.includes(downType) || text.includes(downType.trim()), `no downlink of type ${downType}`);
  for (const r of ['DUPLICATE', 'TOO_OLD', 'BOOT_ROLLBACK', 'BAD_MIC', 'BAD_HEADER', 'UNKNOWN_SENDER', 'WRONG_DIRECTION', 'BAD_PAYLOAD', 'BASE_DOWN', 'STORE_FAULT', 'RADIO_OFF']) assert.ok(text.includes(r), `no ${r}`);
  assert.ok(text.includes('budget-deferred') && text.includes('transfer-rejected') && text.includes('transfer-retry'));
});

for (const sc of golden.scenarios) {
  test(`JS base == C++ base: ${sc.name} (${sc.ops.length} ops)`, async () => {
    const js = new JsRunner();
    let diffs = 0;
    for (let i = 0; i < sc.ops.length; i++) {
      const got = await js.exec(sc.ops[i]);
      const want = sc.jsDiff?.[i] ?? sc.expect[i];
      assert.equal(got, want, `op ${i}: ${sc.ops[i].slice(0, 120)}`);
      if (sc.jsDiff?.[i] !== undefined) diffs++;
    }
    if (sc.intendedDivergence) assert.ok(diffs > 0, 'an intended divergence that no longer diverges must be removed from the corpus');
    else assert.equal(diffs, 0);
  });
}

test('the intended divergence is exactly the damaged replay record (C++ fails closed, JS takes an empty window)', () => {
  const sc = golden.scenarios.filter((s) => s.intendedDivergence);
  assert.equal(sc.length, 1);
  const s = sc[0];
  for (const [i, js] of Object.entries(s.jsDiff)) {
    const cpp = s.expect[i];
    if (s.ops[i].startsWith('UL ')) { assert.equal(cpp, 'UL REPLAY_STATE_BAD'); assert.ok(js.startsWith('UL ok'), 'JS accepted the replay of an old frame'); }
    else assert.ok(s.ops[i] === 'DUMP' && /REPLAY_STATE_BAD=/.test(cpp), `unexpected difference at op ${i}`);
  }
});
