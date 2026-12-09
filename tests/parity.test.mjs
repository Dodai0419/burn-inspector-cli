// Replays every upstream recording against burn-inspector.mjs: N/N must be identical (pixel sha256 and metrics).
// Each case runs with a different thread count (1-4), so the row split is checked too. No field is normalized.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { computeBurnMetrics, runBilateral } from '../burn-inspector.mjs';
import { picture, summarize } from './cases.mjs';

const cases = fs.readFileSync(new URL('./upstream_cases.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('same output as upstream on every recorded case', async () => {
  assert.ok(cases.length >= 20);
  const bad = [];
  for (const [i, c] of cases.entries()) {
    const { kind, width, height, options } = c.input;
    const src = picture(kind, width, height);
    const got = summarize(await runBilateral(src, width, height, { ...options, threads: (i % 4) + 1 }));
    got.inspect = computeBurnMetrics(src, width, height);
    try { assert.deepEqual(got, c.output); } catch { bad.push(c.input.name); }
  }
  console.log(`same output as upstream: ${cases.length - bad.length}/${cases.length} recorded cases`);
  assert.deepEqual(bad, []);
});
