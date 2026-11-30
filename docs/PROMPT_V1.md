# Prompt Version v1.0 — Harmonic Mean Geometric Explanation

- **Version:** `v1.0`
- **Status:** Active (Default)
- **Target Formula:** $H(a, b) = \frac{2ab}{a + b}$ for $a, b > 0$

## Prompt Text

> Create an animated geometric explanation of the harmonic mean $H(a, b) = \frac{2ab}{a+b}$ for two positive numbers $a$ and $b$.
> Use clear geometric constructions (such as crossed ladders, similar triangles, trapezoid harmonic segment, or semicircle construction), explicit variable labels, smooth step-by-step motion, and visual derivation that helps the viewer understand *why* the formula holds rather than merely displaying equations.

## Output Specification

- **Canvas:** 1920 × 1080 (16:9)
- **Frame Rate:** 30 fps
- **Duration:** ~15 seconds (acceptable range: 12–18 seconds)
- **Container / Codec:** MP4, H.264, no audio
- **Renderer:** HyperFrames CLI in an isolated environment

## Mathematical Verification Checklist

1. $a$ and $b$ are clearly defined as positive lengths.
2. The geometric construction is mathematically valid (not merely decorative).
3. The resulting segment or quantity visibly equals $\frac{2ab}{a+b}$ (or $\frac{ab}{a+b}$ if explicitly doubled).
4. Labels and algebraic steps match the visual motion without contradictions.
