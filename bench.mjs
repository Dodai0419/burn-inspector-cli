// Benchmark: upstream runBilateralCpu (bench/upstream-compute-core.mjs, an unmodified copy of
// yzrkbys/burn-inspector@c969338 public/compute-core.mjs) vs burn-inspector-cli on the same picture.
// Standard library only, offline.
import fs from 'node:fs';
import os from 'node:os';
import { runBilateralCpu } from './bench/upstream-compute-core.mjs';
import { runBilateral } from './burn-inspector.mjs';
import { picture } from './tests/cases.mjs';

const RUNS = 5, W = 480, H = 300, CORES = os.availableParallelism();
const src = picture('cel', W, H);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
async function time(fn) {
  await fn(); // warm-up (JIT), not counted
  const t = [];
  for (let i = 0; i < RUNS; i++) { const s = performance.now(); await fn(); t.push(performance.now() - s); }
  return [Math.min(...t), median(t)];
}
const ms = ([a, b]) => `${a.toFixed(0)}-${b.toFixed(0)} ms`;

const one = () => runBilateral(src, W, H, { threads: 1 });
const a1 = await time(one), a2 = await time(one);
const spread = Math.abs(a1[0] - a2[0]) / Math.min(a1[0], a2[0]);
console.log(`A/A spread (burn-inspector-cli 1 thread vs itself, min of ${RUNS}): ${(spread * 100).toFixed(1)}%`);
if (spread > 0.15) { console.log('NOISY MACHINE: re-run later'); process.exit(3); }

const up = await time(async () => runBilateralCpu(src, W, H, {}));
const all = await time(() => runBilateral(src, W, H, { threads: CORES }));
console.log(`clean ${W}x${H} cel picture, defaults (radius 32, 1 pass, maps + metrics), warm, min-median of ${RUNS}:`);
console.log(`  upstream runBilateralCpu        : ${ms(up)}`);
console.log(`  burn-inspector-cli, 1 thread    : ${ms(a2)}  (${(up[0] / a2[0]).toFixed(1)}x faster, min vs min)`);
console.log(`  burn-inspector-cli, ${CORES} threads   : ${ms(all)}  (${(up[0] / all[0]).toFixed(1)}x faster, min vs min)`);
const loc = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8').split('\n').filter((l) => l.trim()).length;
console.log(`lines of code (non-blank): burn-inspector-cli ${loc('./burn-inspector.mjs')} (whole tool incl. PNG codec and CLI); ` +
  `upstream app ${'not comparable'}: compute-core.mjs ${loc('./bench/upstream-compute-core.mjs')} + browser UI, workers, server, Electron`);
console.log(`dependencies: upstream app 2 npm devDependencies (electron, @electron/packager) + a browser; burn-inspector-cli 0`);
