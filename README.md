<div align="center">

# burn-inspector-cli

**Find and remove the faint horizontal colour stripes ("generation burn") in AI images from the command line: one file, zero dependencies, same pixels as Burn Inspector.**

[Burn Inspector](https://github.com/yzrkbys/burn-inspector) is a browser/Electron app that finds the almost invisible chroma stripes AI image and video models leave in flat areas, and cleans them without blurring line art. This is its detector and cleanser as a CLI you can script, batch and hand to a coding agent, proven to give byte-identical output on 26 recorded cases.

Works with **Claude Code** and **Codex**.

[![CI](https://github.com/Dodai0419/burn-inspector-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/Dodai0419/burn-inspector-cli/actions/workflows/ci.yml) ![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg) ![Status: prototype](https://img.shields.io/badge/status-prototype-orange.svg) ![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

</div>

| Input (stripes are ±2 levels: invisible) | Stripes amplified, before | Same view after `clean` |
|---|---|---|
| ![input](docs/striped.png) | ![before](docs/striped-boost.png) | ![after](docs/clean-boost.png) |

The middle and right pictures are the tool's own `--maps` output (residual boosted 24x in natural colour) for the input and for the cleaned result. The black line art is untouched.

## Quick start

```bash
git clone https://github.com/Dodai0419/burn-inspector-cli && cd burn-inspector-cli
node burn-inspector.mjs demo
```

```text
wrote demo-out/striped.png (240x160 skin tone with a hidden +-2 level stripe every 18 px)
demo-out/striped.png 240x160, 1 pass(es), radius 32, 8 thread(s), 545 ms
  before: stripe score 5.811, chroma noise 3.259
  after:  stripe score 0.086, chroma noise 0.167
  wrote demo-out/clean.png
  wrote demo-out/striped-boost.png
  wrote demo-out/striped-map.png
```

On your own pictures:

```bash
node burn-inspector.mjs inspect demo-out/striped.png
node burn-inspector.mjs clean demo-out/striped.png demo-out/fixed.png --passes 2 --maps demo-out/check
node burn-inspector.mjs inspect demo-out/fixed.png --json
node burn-inspector.mjs clean demo-out/striped.png demo-out/striped.png  # exit 2
```

Node 18+ and nothing else. PNG in, PNG out.

## The problem

- AI image and video models leave faint horizontal colour stripes in flat fills (skin, sky, cel shading). At ±2 levels you cannot see them, but the next image-to-image or image-to-video step amplifies them into visible banding.
- Burn Inspector finds and removes them well, but only inside a browser page or an Electron app: one picture at a time, by hand, and not from a script, a CI job or a coding agent.
- Re-implementing the filter "roughly" is easy and wrong: a cleanser that shifts colours or softens line art is worse than none.

## The solution

| Idea | Fixes |
|------|-------|
| **Upstream's CPU math, unchanged** (YCbCr bilateral with edge protection, dither, background flatten, stripe metrics) | Same result as the app: 26/26 recorded cases byte-identical, including the two inspection maps |
| **One `.mjs` file with its own PNG codec** | No browser, no Electron, no `npm install`; runs anywhere Node runs |
| **Rows split across worker threads** | Each pixel depends only on the input, so bands of rows run in parallel with identical output |
| **`inspect` prints a number** | A stripe score you can gate on in a script (`after < before`) |
| **`--maps` writes the evidence views** | The "stripes amplified" and "stripes alone" pictures, to check by eye what was removed |

## Proof: same output as upstream

`tests/record_upstream.mjs` ran upstream's `runBilateralCpu` and `computeBurnMetrics` (`public/compute-core.mjs` at yzrkbys/burn-inspector@c969338, the code the app's CPU worker and its own tests use) on 26 generated pictures and saved the sha256 of every output buffer (cleaned picture, boosted view, isolated map) plus the before/after metrics in `tests/upstream_cases.jsonl`. `tests/parity.test.mjs` runs this tool on the same pictures, each with a different thread count from 1 to 4, and requires every hash and number to match.

```bash
node --test "tests/*.test.mjs"
```

```text
same output as upstream: 26/26 recorded cases
```

The cases: upstream's own test picture, the demo, 1-3 passes and the rounding/clamping of `passes` (0, 1.6, 9), no dither, background flatten with two tolerances, the app's deep preset (radius 48, sigma 7.5/11.5, 3 passes), radius 12, stride 3, custom boosts, clean-only mode, a 1x1 picture, 5x3, 10x200, 300x8, varying alpha, noise, gradients, pure black and white, and a 320x200 cel picture.

## Use with Claude Code

```bash
/plugin marketplace add Dodai0419/burn-inspector-cli
/plugin install burn-inspector-cli@burn-inspector-cli
```

Then ask: "check these renders for generation burn and clean the ones that have it".

## Use with Codex (ChatGPT)

Plugin route: the repo ships `.codex-plugin/plugin.json` and `.agents/plugins/marketplace.json`, so Codex can load it as a local plugin from the cloned folder.

Skill route:

```bash
git clone https://github.com/Dodai0419/burn-inspector-cli && cp -r burn-inspector-cli/skills/* ~/.codex/skills/
```

Or copy `AGENTS.md` into your project root.

## Options

| Option | Default | What it does |
|--------|---------|--------------|
| `--passes 1-3` | 1 | repeat the cleanse for stubborn stripes |
| `--radius N` | 32 | smoothing radius in px; 48 for wide waves on 2K+ pictures |
| `--chroma-sigma S` | 5.5 | colour difference absorbed; 8-11 for colour blotches on large fills |
| `--luma-sigma S` | 5.5 | brightness difference absorbed |
| `--no-dither` | off | skip the tiny dither that stops 8-bit banding from coming back |
| `--flatten-bg` | off | flatten a flat background connected to the picture border |
| `--maps PREFIX` | - | also write `PREFIX-boost.png` and `PREFIX-map.png` |
| `--threads N` | all cores | worker threads; the output is the same for any N |
| `--json` | off | machine-readable result |

The tuning advice is upstream's README table, translated.

## Benchmarks

Measured with `node bench.mjs` (shipped, standard library only, offline, about 40 s). It times upstream's `runBilateralCpu` from an unmodified copy (`bench/upstream-compute-core.mjs`) against this tool on the same 480x300 picture with default settings (1 pass, both maps, metrics). Windows 11, Node 26.13, 8 logical cores, **while other programs kept the CPU at about 97% load**. Warm calls, min-median of 5 runs, A/A spread 13.0%.

| | upstream `runBilateralCpu` | burn-inspector-cli |
|-|-|-|
| clean 480x300, 1 thread | 1527-1829 ms | 1570-1743 ms (1.0x: same speed) |
| clean 480x300, 8 threads | - | 862-941 ms (**1.8x faster**) |
| same output as upstream | - | 26/26 recorded cases |
| code you run | browser page + UI (60 KB app.mjs) + worker, or Electron | 408 lines, one file |
| dependencies | a browser, or 2 npm packages (electron, @electron/packager) | 0 |

On one thread it is the same speed: the arithmetic is deliberately upstream's, operation for operation. The gain comes from the threads, and on this loaded machine 8 threads gave 1.8x; on an idle machine expect more, since rows are fully independent, but that was not measured here. Upstream's WebGPU path (about 160 ms for 1672x941 per its README) is faster than any CPU path and is not part of this tool.

## Known differences

- **CPU path only.** Upstream also has a WebGPU shader; its README says it "closely" matches the CPU math. This tool reproduces the CPU path exactly and was not compared with the GPU path.
- **Pictures only.** Video frames, MP4 export, the timeline and the Ollama/molmo3 AI masks of the app are not included. For video, extract frames with ffmpeg, clean them, and re-encode.
- **PNG only, 8/16-bit, non-interlaced.** Other files exit 2 with a one-line message.
- The evidence-panel PNG and the RGB level-stretch view (①) of the app are not included; `--maps` writes views ② and ③.

## Inspired by

- [yzrkbys/burn-inspector](https://github.com/yzrkbys/burn-inspector) — the detector, the metrics and the cleanser math (`public/compute-core.mjs`, MIT), the defaults, the demo picture (from its own unit test) and the tuning advice.

## Roadmap

- [ ] `clean` on a folder of frames with one worker pool
- [ ] `--gate N`: exit 1 when the stripe score is above N, for CI on generated assets
- [ ] Optional WebGPU path through Node's `navigator.gpu` when it is available

## License

MIT. Upstream copyright notice kept in `LICENSE` and `NOTICE`.
