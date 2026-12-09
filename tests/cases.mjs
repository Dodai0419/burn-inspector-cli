// Inputs (>=20) shared by record_upstream.mjs and parity.test.mjs. Pictures are generated, so they are exact.
import crypto from 'node:crypto';

export function picture(kind, width, height) {
  const d = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      const wave = Math.sin((2 * Math.PI * y) / 18) * 2.0;
      let c;
      if (kind === 'striped') c = x >= (width >> 1) && x <= (width >> 1) + 1 ? [10, 10, 10, 255] : [239 + wave, 189 - wave, 166, 255];
      else if (kind === 'bg-figure') c = (x - width / 2) ** 2 + (y - height / 2) ** 2 < (width / 4) ** 2 ? [200 + wave, 120 - wave, 90, 255] : [245, 245, 240 + (x > width - 20 ? 6 : 0), 255];
      else if (kind === 'noise') { const v = Math.imul(x * 73856093 ^ y * 19349663, 2654435761) >>> 0; c = [v & 255, (v >> 8) & 255, (v >> 16) & 255, 255]; }
      else if (kind === 'gradient') c = [x * 255 / Math.max(1, width - 1), y * 255 / Math.max(1, height - 1), 128 + 3 * Math.sin(y / 3), 255];
      else if (kind === 'alpha') c = [120 + wave * 2, 150, 200 - wave, (x * 7 + y * 3) & 255];
      else if (kind === 'black') c = [0, 0, 0, 255];
      else if (kind === 'white') c = [255, 255, 255, 255];
      else if (kind === 'cel') c = (x >> 4) % 2 ? [90 + wave, 140, 220 - wave, 255] : (y % 31 === 0 ? [0, 0, 0, 255] : [250 - wave, 230, 180 + wave, 255]);
      else throw new Error(kind);
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = c[3];
    }
  }
  return d;
}

// [name, kind, width, height, options]
export const CASES = [
  ['upstream-test-96', 'striped', 96, 96, {}],
  ['demo-240x160', 'striped', 240, 160, {}],
  ['passes-2', 'striped', 120, 90, { passes: 2 }],
  ['passes-3', 'cel', 120, 90, { passes: 3 }],
  ['no-dither', 'striped', 100, 80, { dither: false }],
  ['flatten-bg', 'bg-figure', 128, 96, { flattenBg: true }],
  ['flatten-bg-tol-30', 'bg-figure', 96, 96, { flattenBg: true, bgTolerance: 30, passes: 2 }],
  ['deep-preset', 'cel', 140, 100, { radius: 48, lumaSigma: 7.5, chromaSigma: 11.5, passes: 3 }],
  ['radius-12', 'striped', 90, 70, { radius: 12 }],
  ['chroma-sigma-8', 'cel', 110, 80, { chromaSigma: 8, lumaSigma: 4.5 }],
  ['clean-only', 'striped', 100, 70, { cleanOnly: true }],
  ['one-pixel', 'striped', 1, 1, {}],
  ['tiny-5x3', 'gradient', 5, 3, {}],
  ['narrow-tall', 'striped', 10, 200, {}],
  ['wide-short', 'cel', 300, 8, { passes: 2 }],
  ['alpha', 'alpha', 80, 60, {}],
  ['noise', 'noise', 90, 70, {}],
  ['gradient', 'gradient', 120, 100, { passes: 2 }],
  ['black', 'black', 40, 30, {}],
  ['white-flatten', 'white', 40, 30, { flattenBg: true }],
  ['custom-boost', 'striped', 96, 64, { chromaBoost: 30, lumaBoost: 18 }],
  ['passes-rounding-1.6', 'striped', 64, 64, { passes: 1.6 }],
  ['passes-clamp-9', 'cel', 64, 48, { passes: 9 }],
  ['passes-clamp-0', 'striped', 64, 48, { passes: 0 }],
  ['stride-3-radius-10', 'cel', 100, 80, { stride: 3, radius: 10 }],
  ['larger-320x200', 'cel', 320, 200, {}],
];

const sha = (a) => (a ? crypto.createHash('sha256').update(a).digest('hex') : null);

/** Everything runBilateralCpu returns, with pixel buffers as sha256. */
export function summarize(r) {
  return {
    cleaned: sha(r.cleanedRgba), naturalBoost: sha(r.naturalBoostRgba), isolatedMap: sha(r.isolatedMapRgba),
    before: r.beforeMetrics ?? null, after: r.afterMetrics ?? null,
  };
}
