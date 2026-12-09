// Records upstream's CPU path (yzrkbys/burn-inspector@c969338 public/compute-core.mjs) on every case into
// tests/upstream_cases.jsonl. Needs an upstream checkout OUTSIDE this repo:
//   git clone https://github.com/yzrkbys/burn-inspector <dir> && git -C <dir> checkout c9693386c0b2
//   BURN_INSPECTOR_UPSTREAM=<dir> node tests/record_upstream.mjs
// Run once; never edit the output by hand.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CASES, picture, summarize } from './cases.mjs';

const dir = process.env.BURN_INSPECTOR_UPSTREAM;
if (!dir) { console.error('set BURN_INSPECTOR_UPSTREAM to an upstream checkout'); process.exit(2); }
const up = await import(pathToFileURL(path.join(dir, 'public', 'compute-core.mjs')).href);

const lines = [];
for (const [name, kind, width, height, options] of CASES) {
  const src = picture(kind, width, height);
  const output = summarize(up.runBilateralCpu(src, width, height, options));
  output.inspect = up.computeBurnMetrics(src, width, height);
  lines.push(JSON.stringify({ input: { name, kind, width, height, options }, output, exit: 0 }));
}
fs.writeFileSync(new URL('./upstream_cases.jsonl', import.meta.url), lines.join('\n') + '\n');
console.log(`recorded ${lines.length} cases`);
