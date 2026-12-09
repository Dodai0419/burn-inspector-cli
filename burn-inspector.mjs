#!/usr/bin/env node
// burn-inspector-cli: Burn Inspector's horizontal chroma-stripe ("generation burn") detector and cleanser
// as a command line tool. No browser, no Electron, no dependencies. The math is upstream's CPU path
// (yzrkbys/burn-inspector, public/compute-core.mjs, MIT), split across worker threads by rows,
// with every float computed in the same order, so the output is byte-identical to upstream.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

// ------------------------------------------------------------------ PNG (8/16-bit, non-interlaced)

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function decodePNG(buf) {
  if (buf.length < 8 || !SIG.equals(buf.subarray(0, 8))) throw new Error('not a PNG file');
  let pos = 8, hdr = null, plte = null, trns = null;
  const idat = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') hdr = { w: body.readUInt32BE(0), h: body.readUInt32BE(4), depth: body[8], ct: body[9], interlace: body[12] };
    else if (type === 'PLTE') plte = body;
    else if (type === 'tRNS') trns = body;
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!hdr || !idat.length) throw new Error('PNG has no image data');
  const { w, h, depth, ct, interlace } = hdr, ch = CHANNELS[ct];
  if (!ch || (depth !== 8 && depth !== 16) || interlace) throw new Error(`unsupported PNG (colour type ${ct}, ${depth}-bit${interlace ? ', interlaced' : ''}); re-save it as 8-bit RGB/RGBA`);
  if (ct === 3 && depth !== 8) throw new Error('unsupported PNG (palette with 16-bit depth)');
  const bpp = ch * (depth / 8), stride = w * bpp;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = y * (stride + 1) + 1, o = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i], a = i >= bpp ? px[o + i - bpp] : 0, b = y ? px[o - stride + i] : 0, c = y && i >= bpp ? px[o - stride + i - bpp] : 0;
      let v = x;
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[o + i] = v;
    }
  }
  const out = new Uint8ClampedArray(w * h * 4), step = depth / 8;
  for (let i = 0; i < w * h; i++) {
    const s = i * bpp, o = i * 4, g = (k) => px[s + k * step];
    if (ct === 3) { const k = px[s]; out[o] = plte[k * 3]; out[o + 1] = plte[k * 3 + 1]; out[o + 2] = plte[k * 3 + 2]; out[o + 3] = trns && k < trns.length ? trns[k] : 255; }
    else if (ct === 0 || ct === 4) { out[o] = out[o + 1] = out[o + 2] = g(0); out[o + 3] = ct === 4 ? g(1) : 255; }
    else { out[o] = g(0); out[o + 1] = g(1); out[o + 2] = g(2); out[o + 3] = ct === 6 ? g(3) : 255; }
  }
  return { width: w, height: h, data: out };
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, body) {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0); out.write(type, 4, 'latin1'); body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}
export function encodePNG({ width, height, data }) {
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1); // filter 0
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ------------------------------------------------------------------ upstream math (compute-core.mjs)

function samplePatchMedianRgb(srcRgba, width, height, cx, cy, halfBox = 12) {
  const x1 = Math.max(0, Math.round(cx) - halfBox), y1 = Math.max(0, Math.round(cy) - halfBox);
  const x2 = Math.min(width - 1, Math.round(cx) + halfBox), y2 = Math.min(height - 1, Math.round(cy) + halfBox);
  const rs = [], gs = [], bs = [];
  const cIdx = (Math.min(height - 1, Math.max(0, Math.round(cy))) * width + Math.min(width - 1, Math.max(0, Math.round(cx)))) * 4;
  const cr = srcRgba[cIdx], cg = srcRgba[cIdx + 1], cb = srcRgba[cIdx + 2];
  for (let y = y1; y <= y2; y++) {
    for (let x = x1; x <= x2; x++) {
      const o = (y * width + x) * 4;
      if (Math.abs(srcRgba[o] - cr) < 18 && Math.abs(srcRgba[o + 1] - cg) < 18 && Math.abs(srcRgba[o + 2] - cb) < 18) {
        rs.push(srcRgba[o]); gs.push(srcRgba[o + 1]); bs.push(srcRgba[o + 2]);
      }
    }
  }
  if (rs.length === 0) return [cr, cg, cb];
  rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
  const mid = rs.length >> 1;
  return [rs[mid], gs[mid], bs[mid]];
}

/** Flood-fills border-connected flat background within tolerance of the corner median colour. */
export function flattenConnectedBackground(rgba, width, height, tolerance = 16) {
  const out = new Uint8ClampedArray(rgba);
  const corners = [
    samplePatchMedianRgb(rgba, width, height, 8, 8, 6),
    samplePatchMedianRgb(rgba, width, height, width - 9, 8, 6),
    samplePatchMedianRgb(rgba, width, height, width - 9, height - 9, 6),
  ];
  const med = (k) => corners.map((c) => c[k]).sort((a, b) => a - b)[1];
  const bgR = med(0), bgG = med(1), bgB = med(2);
  const n = width * height, visited = new Uint8Array(n), queue = new Int32Array(n);
  let head = 0, tail = 0;
  const tryPush = (idx) => {
    if (visited[idx]) return;
    const o = idx * 4;
    if (Math.abs(rgba[o] - bgR) <= tolerance && Math.abs(rgba[o + 1] - bgG) <= tolerance && Math.abs(rgba[o + 2] - bgB) <= tolerance) {
      visited[idx] = 1; queue[tail++] = idx;
    }
  };
  for (let x = 0; x < width; x++) { tryPush(x); tryPush((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { tryPush(y * width); tryPush(y * width + (width - 1)); }
  while (head < tail) {
    const idx = queue[head++], x = idx % width, y = (idx / width) | 0;
    if (x > 0) tryPush(idx - 1);
    if (x + 1 < width) tryPush(idx + 1);
    if (y > 0) tryPush(idx - width);
    if (y + 1 < height) tryPush(idx + width);
  }
  // keep a 1px feather next to non-background pixels (anti-aliasing on hair and clothes)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!visited[idx]) continue;
      const edge = (x > 0 && !visited[idx - 1]) || (x + 1 < width && !visited[idx + 1]) ||
        (y > 0 && !visited[idx - width]) || (y + 1 < height && !visited[idx + width]);
      if (!edge) { const o = idx * 4; out[o] = bgR; out[o + 1] = bgG; out[o + 2] = bgB; }
    }
  }
  return out;
}

function hash01(x, y, c) {
  let h = (x * 374761393 + y * 668265263 + c * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Flat-area chroma noise and horizontal stripe oscillation, over flat 24x24 tiles. */
export function computeBurnMetrics(rgba, width, height) {
  let chromaSum = 0, stripeSum = 0, tiles = 0;
  const tile = 24, rowRg = new Float32Array(tile);
  for (let ty = 0; ty + tile < height; ty += tile) {
    for (let tx = 0; tx + tile < width; tx += tile) {
      let minY = 255, maxY = 0, rgSum = 0, rgSum2 = 0, bgSum = 0, bgSum2 = 0;
      for (let dy = 0; dy < tile; dy++) {
        let rRow = 0;
        for (let dx = 0; dx < tile; dx++) {
          const o = ((ty + dy) * width + (tx + dx)) * 4;
          const lum = 0.299 * rgba[o] + 0.587 * rgba[o + 1] + 0.114 * rgba[o + 2];
          if (lum < minY) minY = lum;
          if (lum > maxY) maxY = lum;
          const rg = rgba[o] - rgba[o + 1], bg = rgba[o + 2] - rgba[o + 1];
          rgSum += rg; rgSum2 += rg * rg; bgSum += bg; bgSum2 += bg * bg; rRow += rg;
        }
        rowRg[dy] = rRow / tile;
      }
      if (maxY - minY < 9) {
        const n = tile * tile;
        const varRg = Math.max(0, rgSum2 / n - (rgSum / n) ** 2), varBg = Math.max(0, bgSum2 / n - (bgSum / n) ** 2);
        chromaSum += Math.sqrt(varRg + varBg);
        let osc = 0;
        for (let dy = 0; dy < tile - 8; dy++) { const d = rowRg[dy + 8] - rowRg[dy]; osc += d * d; }
        stripeSum += Math.sqrt(osc / (tile - 8));
        tiles++;
      }
    }
  }
  return {
    chromaStd: Number((tiles > 0 ? chromaSum / tiles : 0).toFixed(3)),
    stripeScore: Number((tiles > 0 ? stripeSum / tiles : 0).toFixed(3)),
  };
}

const DEFAULTS = { radius: 32, stride: 4, lumaSigma: 5.5, chromaSigma: 5.5, lumaBoost: 14.0, chromaBoost: 24.0, dither: true, flattenBg: false, bgTolerance: 16, passes: 1, cleanOnly: false };

/**
 * Rows y0..y1-1 of one bilateral pass, written into the given outputs. Every pixel depends only on the input,
 * so rows can be computed by different threads. The arithmetic is upstream's, in upstream's order; the only
 * changes are mirrored-index tables built once instead of per sample, and the work split.
 */
function passRows(inRgba, width, height, o, applyDither, buildMaps, y0, y1, cleaned, naturalBoost, isolatedMap) {
  const { radius, stride, lumaSigma, chromaSigma, lumaBoost, chromaBoost } = o;
  const n = width * height;
  const Y = new Float32Array(n), Cb = new Float32Array(n), Cr = new Float32Array(n);
  // Y/Cb/Cr only for the rows this call can read (its rows +- radius)
  const r0 = Math.max(0, y0 - radius - 1), r1 = Math.min(height, y1 + radius + 1);
  for (let i = r0 * width; i < r1 * width; i++) {
    const p = i * 4, r = inRgba[p], g = inRgba[p + 1], b = inRgba[p + 2];
    Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    Cb[i] = -0.168736 * r - 0.331264 * g + 0.5 * b + 128.0;
    Cr[i] = 0.5 * r - 0.418688 * g - 0.081312 * b + 128.0;
  }
  const inv2L2 = 1.0 / (2.0 * lumaSigma * lumaSigma), inv2C2 = 1.0 / (2.0 * chromaSigma * chromaSigma);
  const spatialSigma = radius * 0.7, inv2S2 = 1.0 / (2.0 * spatialSigma * spatialSigma);
  const offsets = [];
  for (let d = -radius; d <= radius; d += stride) offsets.push(d);
  const nOff = offsets.length, spatialWeights = new Float32Array(nOff * nOff);
  for (let iy = 0; iy < nOff; iy++) for (let ix = 0; ix < nOff; ix++) {
    const dy = offsets[iy], dx = offsets[ix];
    spatialWeights[iy * nOff + ix] = Math.exp(-(dx * dx + dy * dy) * inv2S2);
  }
  const mirror = (v, size) => { let m = v < 0 ? -v : v >= size ? 2 * size - 2 - v : v; return Math.max(0, Math.min(size - 1, m)); };
  const colOf = new Int32Array(width * nOff);
  for (let x = 0; x < width; x++) for (let ix = 0; ix < nOff; ix++) colOf[x * nOff + ix] = mirror(x + offsets[ix], width);
  const rowBase = new Int32Array(nOff);

  for (let y = y0; y < y1; y++) {
    const ym1 = Math.max(0, y - 1), yp1 = Math.min(height - 1, y + 1);
    for (let iy = 0; iy < nOff; iy++) rowBase[iy] = mirror(y + offsets[iy], height) * width;
    for (let x = 0; x < width; x++) {
      const idx = y * width + x, cY = Y[idx], cCb = Cb[idx], cCr = Cr[idx];
      let yMin = 255.0, yMax = 0.0;
      const xm1 = Math.max(0, x - 1), xp1 = Math.min(width - 1, x + 1);
      for (let yy = ym1; yy <= yp1; yy++) {
        const rowOff = yy * width;
        for (let xx = xm1; xx <= xp1; xx++) { const v = Y[rowOff + xx]; if (v < yMin) yMin = v; if (v > yMax) yMax = v; }
      }
      const edgeProtect = Math.min(1.0, Math.max(0.0, (yMax - yMin - 8.0) / 10.0));
      let accY = 0.0, accCb = 0.0, accCr = 0.0, wSum = 0.0;
      const cols = x * nOff;
      for (let iy = 0; iy < nOff; iy++) {
        const rb = rowBase[iy], sw = iy * nOff;
        for (let ix = 0; ix < nOff; ix++) {
          const nIdx = rb + colOf[cols + ix];
          const dY = Y[nIdx] - cY, dCb = Cb[nIdx] - cCb, dCr = Cr[nIdx] - cCr;
          const exponent = -(dY * dY) * inv2L2 - (dCb * dCb + dCr * dCr) * inv2C2;
          if (exponent > -14.0) {
            const w = spatialWeights[sw + ix] * Math.exp(exponent);
            accY += Y[nIdx] * w; accCb += Cb[nIdx] * w; accCr += Cr[nIdx] * w; wSum += w;
          }
        }
      }
      const invW = wSum > 1e-8 ? 1.0 / wSum : 1.0;
      const baseY = wSum > 1e-8 ? accY * invW : cY, baseCb = wSum > 1e-8 ? accCb * invW : cCb, baseCr = wSum > 1e-8 ? accCr * invW : cCr;
      const finY = baseY * (1.0 - edgeProtect) + cY * edgeProtect;
      const finCb = baseCb * (1.0 - edgeProtect) + cCb * edgeProtect;
      const finCr = baseCr * (1.0 - edgeProtect) + cCr * edgeProtect;
      let cleanR = finY + 1.402 * (finCr - 128.0);
      let cleanG = finY - 0.344136 * (finCb - 128.0) - 0.714136 * (finCr - 128.0);
      let cleanB = finY + 1.772 * (finCb - 128.0);
      if (applyDither && edgeProtect < 0.5) {
        cleanR += (hash01(x, y, 0) - hash01(x, y, 3)) * 0.45;
        cleanG += (hash01(x, y, 1) - hash01(x, y, 4)) * 0.45;
        cleanB += (hash01(x, y, 2) - hash01(x, y, 5)) * 0.45;
      }
      const p = idx * 4, alpha = inRgba[p + 3];
      cleaned[p] = Math.round(cleanR); cleaned[p + 1] = Math.round(cleanG); cleaned[p + 2] = Math.round(cleanB); cleaned[p + 3] = alpha;
      if (buildMaps) {
        // 3x3 smoothed Y/Cb/Cr at this pixel (upstream builds the whole map; same sums, same order)
        const xm = Math.max(0, x - 1), xp = Math.min(width - 1, x + 1);
        const i00 = ym1 * width + xm, i01 = ym1 * width + x, i02 = ym1 * width + xp;
        const i10 = y * width + xm, i11 = idx, i12 = y * width + xp;
        const i20 = yp1 * width + xm, i21 = yp1 * width + x, i22 = yp1 * width + xp;
        const sm = (A) => Math.fround((A[i00] + 2 * A[i01] + A[i02] + 2 * A[i10] + 4 * A[i11] + 2 * A[i12] + A[i20] + 2 * A[i21] + A[i22]) * 0.0625);
        const resY = sm(Y) - baseY, resCb = sm(Cb) - baseCb, resCr = sm(Cr) - baseCr;
        const bstY = baseY + resY * lumaBoost, bstCb = baseCb + resCb * chromaBoost, bstCr = baseCr + resCr * chromaBoost;
        naturalBoost[p] = bstY + 1.402 * (bstCr - 128.0);
        naturalBoost[p + 1] = bstY - 0.344136 * (bstCb - 128.0) - 0.714136 * (bstCr - 128.0);
        naturalBoost[p + 2] = bstY + 1.772 * (bstCb - 128.0);
        naturalBoost[p + 3] = alpha;
        const ctxY = 128.0 + (cY - 128.0) * 0.18 + resY * (lumaBoost * 1.15);
        const mapCb = 128.0 + resCb * (chromaBoost * 1.15), mapCr = 128.0 + resCr * (chromaBoost * 1.15);
        isolatedMap[p] = ctxY + 1.402 * (mapCr - 128.0);
        isolatedMap[p + 1] = ctxY - 0.344136 * (mapCb - 128.0) - 0.714136 * (mapCr - 128.0);
        isolatedMap[p + 2] = ctxY + 1.772 * (mapCb - 128.0);
        isolatedMap[p + 3] = alpha;
      }
    }
  }
}

const SAB = (bytes) => new Uint8ClampedArray(new SharedArrayBuffer(bytes));

/** One pass over the whole image, split into row bands across `threads` workers (1 = this thread). */
async function runPass(inRgba, width, height, o, applyDither, buildMaps, threads) {
  const n = width * height * 4;
  const input = SAB(n); input.set(inRgba);
  const cleaned = SAB(n), naturalBoost = buildMaps ? SAB(n) : null, isolatedMap = buildMaps ? SAB(n) : null;
  const bands = Math.max(1, Math.min(threads, height));
  if (bands === 1) {
    passRows(input, width, height, o, applyDither, buildMaps, 0, height, cleaned, naturalBoost, isolatedMap);
  } else {
    await Promise.all(Array.from({ length: bands }, (_, b) => new Promise((resolve, reject) => {
      const y0 = Math.floor((b * height) / bands), y1 = Math.floor(((b + 1) * height) / bands);
      const wk = new Worker(fileURLToPath(import.meta.url), { workerData: { input, width, height, o, applyDither, buildMaps, y0, y1, cleaned, naturalBoost, isolatedMap } });
      wk.once('message', resolve); wk.once('error', reject);
    })));
  }
  return { cleaned, naturalBoost, isolatedMap };
}

/** Same options and result as upstream runBilateralCpu, plus `threads`. */
export async function runBilateral(srcRgba, width, height, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const threads = options.threads ?? os.availableParallelism();
  const totalPasses = Math.max(1, Math.min(3, Math.round(o.passes)));
  const first = await runPass(srcRgba, width, height, o, o.dither && totalPasses === 1, !o.cleanOnly, threads);
  let cleanedRgba = first.cleaned;
  for (let p = 2; p <= totalPasses; p++) cleanedRgba = (await runPass(cleanedRgba, width, height, o, o.dither && p === totalPasses, false, threads)).cleaned;
  if (o.flattenBg) cleanedRgba = flattenConnectedBackground(cleanedRgba, width, height, o.bgTolerance);
  if (o.cleanOnly) return { cleanedRgba };
  return {
    cleanedRgba, naturalBoostRgba: first.naturalBoost, isolatedMapRgba: first.isolatedMap,
    beforeMetrics: computeBurnMetrics(srcRgba, width, height), afterMetrics: computeBurnMetrics(cleanedRgba, width, height),
  };
}

if (!isMainThread) {
  const d = workerData;
  passRows(d.input, d.width, d.height, d.o, d.applyDither, d.buildMaps, d.y0, d.y1, d.cleaned, d.naturalBoost, d.isolatedMap);
  parentPort.postMessage('done');
}

// ------------------------------------------------------------------ CLI

const HELP = `burn-inspector — find and remove faint horizontal colour stripes ("generation burn") in AI images

  node burn-inspector.mjs inspect <img.png> [--json]
      Stripe score and flat-area chroma noise (higher = more burn), measured on flat 24x24 tiles.

  node burn-inspector.mjs clean <in.png> <out.png> [options]
      Edge-preserving bilateral cleanse in YCbCr: line art and text are protected, flat fills are evened out.
      --passes 1-3        repeat for stubborn stripes (default 1)
      --radius 32         smoothing radius in px (raise to 48 for wide waves on 2K+ images)
      --chroma-sigma 5.5  colour difference absorbed (8-11 for colour blotches on large fills)
      --luma-sigma 5.5    brightness difference absorbed
      --no-dither         skip the tiny dither that stops 8-bit banding coming back
      --flatten-bg        flatten a flat background connected to the border
      --maps <prefix>     also write <prefix>-boost.png (stripes amplified in natural colour)
                          and <prefix>-map.png (stripes alone on grey)
      --threads N         worker threads (default: all cores)
      --json              print the result as JSON

  node burn-inspector.mjs demo     makes a striped test picture in demo-out/ and cleans it

PNG in, PNG out. Exit codes: 0 ok, 2 bad arguments or unreadable input.`;

function fail(msg) { console.error(`burn-inspector: ${msg}`); process.exit(2); }

function parseArgs(argv) {
  const pos = [], opt = {};
  const BOOL = new Set(['json', 'no-dither', 'flatten-bg', 'help']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const key = a.slice(2);
    if (BOOL.has(key)) opt[key] = true;
    else if (['passes', 'radius', 'chroma-sigma', 'luma-sigma', 'maps', 'threads'].includes(key)) {
      if (i + 1 >= argv.length) fail(`option --${key} needs a value`);
      opt[key] = argv[++i];
    } else fail(`unknown option ${a} (see --help)`);
  }
  return { pos, opt };
}

function number(v, name, lo, hi, def) {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < lo || n > hi) fail(`--${name} must be a number from ${lo} to ${hi}, got "${v}"`);
  return n;
}

function load(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch { fail(`cannot read ${file}`); }
  try { return decodePNG(buf); } catch (e) { fail(`${file}: ${e.message}`); }
}

function save(file, width, height, data) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, encodePNG({ width, height, data }));
}

const fmt = (m) => `stripe score ${m.stripeScore.toFixed(3)}, chroma noise ${m.chromaStd.toFixed(3)}`;

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') return console.log(HELP);
  const { pos, opt } = parseArgs(rest);
  if (cmd === 'inspect') {
    if (pos.length !== 1) fail('usage: burn-inspector inspect <img.png> [--json]');
    const img = load(pos[0]);
    const m = computeBurnMetrics(img.data, img.width, img.height);
    return console.log(opt.json ? JSON.stringify({ file: pos[0], width: img.width, height: img.height, ...m }, null, 2) : `${pos[0]} ${img.width}x${img.height}: ${fmt(m)}`);
  }
  if (cmd === 'demo') return demo();
  if (cmd !== 'clean') fail(`unknown command "${cmd}" (inspect, clean, demo; see --help)`);
  if (pos.length !== 2) fail('usage: burn-inspector clean <in.png> <out.png> [options]');
  if (path.resolve(pos[0]) === path.resolve(pos[1])) fail('output is the input; refusing to overwrite it');
  if (!/\.png$/i.test(pos[1])) fail(`output ${pos[1]} must be a .png file`);
  const options = {
    passes: number(opt.passes, 'passes', 1, 3, 1), radius: number(opt.radius, 'radius', 4, 96, 32),
    chromaSigma: number(opt['chroma-sigma'], 'chroma-sigma', 0.5, 50, 5.5), lumaSigma: number(opt['luma-sigma'], 'luma-sigma', 0.5, 50, 5.5),
    dither: !opt['no-dither'], flattenBg: !!opt['flatten-bg'], threads: number(opt.threads, 'threads', 1, 256, os.availableParallelism()),
  };
  const img = load(pos[0]);
  const t = performance.now();
  const r = await runBilateral(img.data, img.width, img.height, options);
  const ms = Math.round(performance.now() - t);
  save(pos[1], img.width, img.height, r.cleanedRgba);
  const written = [pos[1]];
  if (opt.maps) {
    save(`${opt.maps}-boost.png`, img.width, img.height, r.naturalBoostRgba);
    save(`${opt.maps}-map.png`, img.width, img.height, r.isolatedMapRgba);
    written.push(`${opt.maps}-boost.png`, `${opt.maps}-map.png`);
  }
  if (opt.json) return console.log(JSON.stringify({ input: pos[0], width: img.width, height: img.height, before: r.beforeMetrics, after: r.afterMetrics, written }, null, 2));
  console.log(`${pos[0]} ${img.width}x${img.height}, ${options.passes} pass(es), radius ${options.radius}, ${options.threads} thread(s), ${ms} ms`);
  console.log(`  before: ${fmt(r.beforeMetrics)}`);
  console.log(`  after:  ${fmt(r.afterMetrics)}`);
  for (const f of written) console.log(`  wrote ${f}`);
}

/** Skin-tone fill with a +-2 level R/G stripe every 18 px and a black line (the case upstream's own test uses). */
export function stripedPicture(width = 240, height = 160) {
  const d = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const wave = Math.sin((2 * Math.PI * y) / 18) * 2.0;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, line = x >= 118 && x <= 121;
      d[o] = line ? 15 : 239 + wave; d[o + 1] = line ? 15 : 189 - wave; d[o + 2] = line ? 15 : 166; d[o + 3] = 255;
    }
  }
  return d;
}

async function demo() {
  save('demo-out/striped.png', 240, 160, stripedPicture());
  console.log('wrote demo-out/striped.png (240x160 skin tone with a hidden +-2 level stripe every 18 px)');
  await main(['clean', 'demo-out/striped.png', 'demo-out/clean.png', '--maps', 'demo-out/striped']);
}

if (isMainThread && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => fail(e.message));
}
