---
name: burn-inspector-cli
description: Detect and remove faint horizontal colour stripes ("generation burn", chroma banding) in AI-generated images or video frames, without blurring line art or text. Use when someone says AI images look banded or striped, before feeding a reference image into another image/video model, or to check generated assets in a script.
---

# burn-inspector-cli

Burn Inspector's stripe detector and cleanser (same math, same pixels) as a command line tool. PNG in, PNG out, Node only.

## Commands

From the repository folder:

```bash
node burn-inspector.mjs inspect picture.png            # stripe score + chroma noise; higher = more burn
node burn-inspector.mjs clean picture.png fixed.png    # cleanse; prints before/after scores
node burn-inspector.mjs clean picture.png fixed.png --passes 2 --maps check   # stubborn stripes + evidence views
node burn-inspector.mjs demo                           # self-test on a generated striped picture
```

## Tuning (upstream's advice)

- Colour blotches left on large fills: `--chroma-sigma 9` (keep `--luma-sigma` 4.5-5.5).
- Wide waves left on 2K+ pictures: `--radius 48`.
- Stubborn stripes: `--passes 2` or `3`.
- Flat background with a visible seam: `--flatten-bg`.

## Reading the result

- Compare `stripe score` before and after; a working clean cuts it by a large factor.
- `--maps PREFIX` writes `PREFIX-boost.png` (stripes amplified in natural colour) and `PREFIX-map.png` (stripes alone on grey). Look at them before telling the user the stripes are gone.
- Only PNG works. Convert other formats first (`ffmpeg -i in.jpg in.png`). Exit code 2 = bad arguments or unreadable file.
