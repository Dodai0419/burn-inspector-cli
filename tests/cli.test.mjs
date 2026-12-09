// README commands run as documented; bad input exits 2 with one line; PNG round trip; NOTICE names every permissive source.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decodePNG, encodePNG, runBilateral } from '../burn-inspector.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bic-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const node = (args, cwd = tmp) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
const tool = path.join(ROOT, 'burn-inspector.mjs');

test('README commands exit as documented', () => {
  // node lines of ```bash blocks, run in a temp folder after `demo` made the pictures; "# exit N" sets the code
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const lines = [...readme.matchAll(/```bash\n([\s\S]*?)```/g)].flatMap((m) => m[1].split('\n'))
    .map((l) => l.trim()).filter((l) => l.startsWith('node ') && !l.includes('bench.mjs') && !l.includes('--test'));
  assert.ok(lines.length >= 3);
  for (const line of lines) {
    const code = Number((/#\s*exit (\d+)/.exec(line) || [0, 0])[1]);
    const args = line.split('#')[0].trim().split(/\s+/).slice(1).map((a) => (a === 'burn-inspector.mjs' ? tool : a));
    const r = node(args);
    assert.equal(r.status, code, `${line}\n${r.stdout}${r.stderr}`);
  }
});

test('bad input exits 2 with one line and no traceback', () => {
  fs.writeFileSync(path.join(tmp, 'not.png'), 'hello');
  for (const args of [['inspect', 'missing.png'], ['inspect', 'not.png'], ['clean', 'a.png'], ['clean', 'demo-out/striped.png', 'x.jpg'],
    ['clean', 'demo-out/striped.png', 'o.png', '--passes', '7'], ['clean', 'demo-out/striped.png', 'o.png', '--bogus'], ['frobnicate']]) {
    const r = node([tool, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stderr.trim().split('\n').length, 1, r.stderr);
    assert.ok(!/at .*\.mjs|Error:/.test(r.stderr), r.stderr);
  }
});

test('clean on a PNG writes exactly what the core computes', async () => {
  const src = path.join(tmp, 'demo-out', 'striped.png');
  if (!fs.existsSync(src)) node([tool, 'demo']);
  const r = node([tool, 'clean', src, 'rt.png', '--passes', '2', '--threads', '3', '--json']);
  assert.equal(r.status, 0, r.stderr);
  const img = decodePNG(fs.readFileSync(src));
  const want = await runBilateral(img.data, img.width, img.height, { passes: 2, threads: 1 });
  assert.deepEqual(decodePNG(fs.readFileSync(path.join(tmp, 'rt.png'))).data, want.cleanedRgba.slice());
  assert.ok(JSON.parse(r.stdout).after.stripeScore < JSON.parse(r.stdout).before.stripeScore);
});

test('PNG decoder reads gray, gray+alpha, palette (with tRNS) and 16-bit files', () => {
  const chunk = (t, b) => { const o = Buffer.alloc(12 + b.length); o.writeUInt32BE(b.length); o.write(t, 4, 'latin1'); b.copy(o, 8); o.writeUInt32BE(zlib.crc32(o.subarray(4, 8 + b.length)), 8 + b.length); return o; };
  const png = (w, h, ct, depth, rows, extra = []) => {
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = ct;
    const raw = Buffer.concat(rows.map((r) => Buffer.from([0, ...r])));
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...extra, chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  const px = (b) => [...decodePNG(b).data];
  assert.deepEqual(px(png(2, 1, 0, 8, [[10, 200]])), [10, 10, 10, 255, 200, 200, 200, 255]);
  assert.deepEqual(px(png(1, 1, 4, 8, [[90, 7]])), [90, 90, 90, 7]);
  assert.deepEqual(px(png(2, 1, 3, 8, [[1, 0]], [chunk('PLTE', Buffer.from([1, 2, 3, 4, 5, 6])), chunk('tRNS', Buffer.from([50]))])), [4, 5, 6, 255, 1, 2, 3, 50]);
  assert.deepEqual(px(png(1, 1, 2, 16, [[0x12, 0x34, 0xab, 0xcd, 0xff, 0x00]])), [0x12, 0xab, 0xff, 255]);
  const d = new Uint8ClampedArray([1, 2, 3, 255, 250, 128, 7, 9]);
  assert.deepEqual(decodePNG(encodePNG({ width: 2, height: 1, data: d })).data, d);
  assert.throws(() => decodePNG(Buffer.from('nope')), /not a PNG/);
  assert.throws(() => decodePNG(png(1, 1, 0, 4, [[0]])), /unsupported PNG/);
});

test('demo cuts the stripe score', () => {
  const r = node([tool, 'demo']);
  assert.equal(r.status, 0, r.stderr);
  const [before, after] = [...r.stdout.matchAll(/stripe score ([\d.]+)/g)].map((m) => Number(m[1]));
  assert.ok(after < before / 10, r.stdout);
});

test('NOTICE names every permissive source', () => {
  // META.json is factory-only and not published; fall back to the shipped source list.
  const metaPath = path.join(ROOT, 'META.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { sources: [{ repo: 'yzrkbys/burn-inspector', license: 'MIT' }] };
  const notice = fs.readFileSync(path.join(ROOT, 'NOTICE'), 'utf8');
  for (const s of meta.sources) if (['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC'].includes(s.license)) assert.ok(notice.includes(s.repo), s.repo);
});
